-- Slice 7c-4 (D109): what the team remembers, and "Apply (n) changes".
--
-- 1. memory_findings: up to 3 short findings a seat's finished, unmarked task or report adds,
--    each kept with its source (the task or report, by id; code checks it exists). Pending until
--    you apply them; never in a seat's prompt before that. A finding from work that searched the
--    web is `web` and reaches no AI at all before you apply it (the card lists it by code).
-- 2. memory_proposals: the week's changes, ids only (findings to add, remembered lines to
--    remove). Myra picks the ids; she never writes a line. Its own table, not a decision kind
--    (departures-7c 49), so no CHECK widens beyond restore rule 33.
-- 3. seat_memory: the lines a seat remembers, written only by markos_apply_memory (your Apply),
--    each with the finding and the work it came from. Removed by your Remove in the seat's room.
-- 4. Code's rule for a source, in SQL as well as in lib/company/memory.ts: a finished task or a
--    report of the same seat, never marked (a customer's words, text you pasted, work from your
--    notes folder), never one that read your notes, and never from the Customer team, Support,
--    Community, Recruiter or the AI Engineer. A trigger refuses any other finding.
-- 5. markos_apply_memory: your Apply, by version, in one transaction; markos_propose_memory: once
--    a week, replacing a card you didn't answer.
-- 6. markos_restore_backfills is rebuilt from its latest body (20270102100000_engineer.sql) plus
--    rule 34: a finding or a line whose source is marked comes back as nothing.
-- All new tables are unseeded, with RLS on, so both backups pick them up with no script change
-- (SLICE4 rule 12). Every statement is idempotent.

-- Fix round 1 (review S1): a task or report that read the product's repo (Claude Code opening its
-- files, or MarkOS's digest of them) read outside text, as a web search does. Its findings are
-- marked like the web's: they never reach Myra and wait on the card for you.
alter table tasks add column if not exists read_files boolean not null default false;
alter table exec_reports add column if not exists read_files boolean not null default false;

-- The seats that never add a finding and never get what the team remembers.
create or replace function markos_memory_closed_seats() returns text[]
language sql immutable set search_path = public as $$
  select array['cx', 'support', 'community', 'recruiter', 'ai_engineer']::text[]
$$;

-- True when a finding (or a remembered line) for `p_seat` may come from this task or report.
create or replace function markos_memory_source_ok(p_seat text, p_task uuid, p_report uuid) returns boolean
language sql stable set search_path = public as $$
  select case
    when p_task is not null and p_report is null then exists (
      select 1 from tasks t
       where t.id = p_task and t.exec = p_seat and t.status = 'done'
         and not coalesce(t.tainted, false) and t.taint_kind is null and not coalesce(t.used_notes, false)
         and t.exec <> all (markos_memory_closed_seats()))
    when p_report is not null and p_task is null then exists (
      select 1 from exec_reports r
       where r.id = p_report and r.exec = p_seat and not coalesce(r.used_notes, false)
         and r.exec <> all (markos_memory_closed_seats()))
    else false
  end
$$;

create table if not exists memory_findings (
  id uuid primary key default gen_random_uuid(),
  seat text not null check (char_length(seat) between 1 and 60),
  line text not null check (char_length(line) between 1 and 280 and line !~ '[\r\n]'),
  task_id uuid references tasks(id) on delete cascade,
  report_id uuid references exec_reports(id) on delete cascade,
  web boolean not null default false,
  state text not null default 'pending' check (state in ('pending', 'applied', 'dropped')),
  created_at timestamptz not null default now(),
  constraint memory_findings_one_source check ((task_id is null) <> (report_id is null))
);
create unique index if not exists memory_findings_task_line on memory_findings (task_id, line) where task_id is not null;
create unique index if not exists memory_findings_report_line on memory_findings (report_id, line) where report_id is not null;
create index if not exists memory_findings_pending on memory_findings (seat, created_at) where state = 'pending';
alter table memory_findings enable row level security;
revoke all on memory_findings from anon, authenticated;
grant all on memory_findings to service_role;

-- A finding comes only from unmarked work of its own seat; work that searched the web or read the
-- repo marks it web (outside sources).
create or replace function markos_memory_finding_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if not markos_memory_source_ok(new.seat, new.task_id, new.report_id) then
    raise exception 'A finding comes only from finished, unmarked work of its own seat' using errcode = 'check_violation';
  end if;
  if new.task_id is not null and exists (select 1 from tasks where id = new.task_id and (web or read_files)) then
    new.web := true;
  end if;
  if new.report_id is not null and exists (select 1 from exec_reports where id = new.report_id and read_files) then
    new.web := true;
  end if;
  return new;
end $$;
drop trigger if exists memory_findings_guard on memory_findings;
create trigger memory_findings_guard before insert or update of seat, line, task_id, report_id, web on memory_findings
  for each row execute function markos_memory_finding_guard();

create table if not exists memory_proposals (
  id uuid primary key default gen_random_uuid(),
  adds uuid[] not null default '{}',
  removes uuid[] not null default '{}',
  -- 'empty' (fix round 1, review S2): a week whose call to Myra made no card; it still counts as the week's.
  state text not null default 'open' check (state in ('open', 'not_now', 'applied', 'replaced', 'empty')),
  not_now_until timestamptz,
  answered_at timestamptz,
  created_at timestamptz not null default now()
);
-- One card at a time.
create unique index if not exists memory_proposals_one_waiting on memory_proposals ((true)) where state in ('open', 'not_now');
create index if not exists memory_proposals_created on memory_proposals (created_at);
alter table memory_proposals enable row level security;
revoke all on memory_proposals from anon, authenticated;
grant all on memory_proposals to service_role;

create table if not exists seat_memory (
  id uuid primary key default gen_random_uuid(),
  seat text not null check (char_length(seat) between 1 and 60),
  line text not null check (char_length(line) between 1 and 280 and line !~ '[\r\n]'),
  finding_id uuid unique references memory_findings(id) on delete set null,
  task_id uuid references tasks(id) on delete set null,
  report_id uuid references exec_reports(id) on delete set null,
  web boolean not null default false,
  proposal_id uuid references memory_proposals(id) on delete set null,
  -- Fix round 1 (review D3): the product its work was for, set by the guard from the source. Deleting
  -- the product removes the line; deleting only the task or report keeps it (you applied it).
  product_id uuid references products(id) on delete cascade,
  position int not null default 0,
  applied_at timestamptz not null default now()
);
create index if not exists seat_memory_seat on seat_memory (seat, applied_at, position);
alter table seat_memory enable row level security;
revoke all on seat_memory from anon, authenticated;
grant all on seat_memory to service_role;

-- A remembered line is a finding you applied: same seat, same words, an unmarked source, already
-- marked applied by markos_apply_memory and named on the card it applied (fix round 1, review N2).
create or replace function markos_seat_memory_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.finding_id is null or not exists (
    select 1 from memory_findings f where f.id = new.finding_id and f.seat = new.seat and f.line = new.line
      and f.task_id is not distinct from new.task_id and f.report_id is not distinct from new.report_id and f.web = new.web
      and f.state = 'applied')
     or new.proposal_id is null
     or not exists (select 1 from memory_proposals p where p.id = new.proposal_id and new.finding_id = any (p.adds))
     or not markos_memory_source_ok(new.seat, new.task_id, new.report_id) then
    raise exception 'A remembered line is only a finding you applied' using errcode = 'check_violation';
  end if;
  new.product_id := case
    when new.task_id is not null then (select product_id from tasks where id = new.task_id)
    else (select product_id from exec_reports where id = new.report_id) end;
  return new;
end $$;
drop trigger if exists seat_memory_guard on seat_memory;
create trigger seat_memory_guard before insert on seat_memory
  for each row execute function markos_seat_memory_guard();
-- Only a remove (or a source going) changes a line: its words, seat and source never change.
create or replace function markos_seat_memory_frozen() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.seat is distinct from old.seat or new.line is distinct from old.line or new.web is distinct from old.web
     or (new.product_id is not null and new.product_id is distinct from old.product_id)
     or (new.task_id is not null and new.task_id is distinct from old.task_id)
     or (new.report_id is not null and new.report_id is distinct from old.report_id) then
    raise exception 'A remembered line is never rewritten: remove it instead' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists seat_memory_frozen on seat_memory;
create trigger seat_memory_frozen before update on seat_memory
  for each row execute function markos_seat_memory_frozen();

-- The size a seat's lines take in its prompt (lib/company/memory.ts lineSize: "- " + line + "\n").
create or replace function markos_memory_size(p_seat text, p_without uuid[], p_plus uuid[]) returns int
language sql stable set search_path = public as $$
  select coalesce((select sum(char_length(m.line) + 3) from seat_memory m where m.seat = p_seat and m.id <> all (coalesce(p_without, '{}'))), 0)::int
       + coalesce((select sum(char_length(f.line) + 3) from memory_findings f where f.seat = p_seat and f.id = any (coalesce(p_plus, '{}'))), 0)::int
$$;

-- The version of a card: exactly the changes it shows (ids, seats, words, each finding's state)
-- and the current lines of every seat they touch. Anything that changes what Apply would do
-- changes this, so a card from before the change is refused (409).
create or replace function markos_memory_version(p uuid) returns text
language sql stable set search_path = public as $$
  with pr as (select adds, removes from memory_proposals where id = p),
  a as (
    select string_agg(coalesce(f.id::text || '|' || f.seat || '|' || f.state || '|' || f.web::text || '|' || f.line, 'gone:' || x.fid::text), E'\n' order by x.ord) s,
           array_agg(f.seat) filter (where f.seat is not null) seats
      from pr, unnest(pr.adds) with ordinality x(fid, ord) left join memory_findings f on f.id = x.fid),
  r as (
    select string_agg(coalesce(m.id::text || '|' || m.seat || '|' || m.line, 'gone:' || x.mid::text), E'\n' order by x.ord) s,
           array_agg(m.seat) filter (where m.seat is not null) seats
      from pr, unnest(pr.removes) with ordinality x(mid, ord) left join seat_memory m on m.id = x.mid),
  cur as (
    select string_agg(m.id::text || '|' || m.seat || '|' || m.line, E'\n' order by m.seat, m.id) s
      from seat_memory m, a, r
     where m.seat = any (coalesce(a.seats, '{}') || coalesce(r.seats, '{}')))
  select case when exists (select 1 from pr)
    then md5(p::text || E'\n' || coalesce(a.s, '') || E'\n--\n' || coalesce(r.s, '') || E'\n--\n' || coalesce(cur.s, ''))
    else null end
    from a, r, cur
$$;

-- Your Apply: the card's changes as they were shown, all or nothing.
--   'applied' | 'already' (a second click) | 'stale' (the card is out of date: 409) | 'marked' (a
--   finding's work was marked since: it is dropped, 409) | 'gone'
-- A finding that is no longer waiting (its work was deleted) or a line already removed is left out,
-- as the card leaves it out: the version says so, so a card shown before that is stale.
create or replace function markos_apply_memory(p uuid, p_version text, p_now timestamptz) returns text
language plpgsql set search_path = public as $$
declare
  pr memory_proposals;
  adds uuid[];
  s text;
begin
  -- One writer at a time: a Remove in another tab waits, and then this sees it.
  lock table seat_memory in share row exclusive mode;
  select * into pr from memory_proposals where id = p for update;
  if not found then return 'gone'; end if;
  if pr.state = 'applied' then return 'already'; end if;
  if pr.state not in ('open', 'not_now') then return 'gone'; end if;
  if p_version is null or markos_memory_version(p) is distinct from p_version then return 'stale'; end if;
  select coalesce(array_agg(f.id order by x.ord), '{}') into adds
    from unnest(pr.adds) with ordinality x(fid, ord) join memory_findings f on f.id = x.fid
   where f.state = 'pending';
  -- Every finding still comes from unmarked work of its seat. One whose work was marked since is
  -- dropped and nothing is applied ('marked': 409); the card then shows the rest (fix round 1, F3).
  update memory_findings f set state = 'dropped'
   where f.id = any (adds) and not markos_memory_source_ok(f.seat, f.task_id, f.report_id);
  if found then return 'marked'; end if;
  -- The cap (1,500 characters a seat), whole lines: checked before anything is written.
  for s in select distinct f.seat from memory_findings f where f.id = any (adds) loop
    if markos_memory_size(s, pr.removes, adds) > 1500 then return 'stale'; end if;
  end loop;
  delete from seat_memory where id = any (pr.removes);
  -- Applied first, so the guard sees an applied finding (review N2).
  update memory_findings set state = 'applied' where id = any (adds);
  insert into seat_memory (seat, line, finding_id, task_id, report_id, web, proposal_id, position, applied_at)
    select f.seat, f.line, f.id, f.task_id, f.report_id, f.web, p, x.ord::int, p_now
      from unnest(adds) with ordinality x(fid, ord) join memory_findings f on f.id = x.fid
     order by x.ord;
  update memory_proposals set state = 'applied', answered_at = p_now where id = p;
  return 'applied';
end $$;
revoke execute on function markos_apply_memory(uuid, text, timestamptz) from public;
grant execute on function markos_apply_memory(uuid, text, timestamptz) to service_role;

-- The week's card: null when one was made in the last 7 days, or when there is nothing to change.
-- A card you didn't answer (open, or Not now) is replaced by the new one. A week whose call to Myra
-- changed nothing (p_called) is kept as an 'empty' row, so she is asked at most once a week (fix
-- round 1, review S2); it replaces no card.
create or replace function markos_propose_memory(p_adds uuid[], p_removes uuid[], p_now timestamptz, p_called boolean) returns uuid
language plpgsql set search_path = public as $$
declare
  made uuid;
begin
  lock table memory_proposals in share row exclusive mode;
  if exists (select 1 from memory_proposals where created_at > p_now - interval '7 days') then return null; end if;
  if coalesce(cardinality(p_adds), 0) + coalesce(cardinality(p_removes), 0) = 0 then
    if p_called then insert into memory_proposals (state, created_at, answered_at) values ('empty', p_now, p_now); end if;
    return null;
  end if;
  update memory_proposals set state = 'replaced', answered_at = p_now where state in ('open', 'not_now');
  insert into memory_proposals (adds, removes, created_at) values (p_adds, p_removes, p_now) returning id into made;
  return made;
end $$;
revoke execute on function markos_propose_memory(uuid[], uuid[], timestamptz, boolean) from public;
grant execute on function markos_propose_memory(uuid[], uuid[], timestamptz, boolean) to service_role;

-- Before the week's call: a waiting finding whose work was marked since it was kept is dropped, so it
-- never reaches Myra or a card (fix round 1, review F3). Returns how many.
create or replace function markos_memory_drop_unsourced() returns int
language plpgsql set search_path = public as $$
declare
  n int;
begin
  update memory_findings f set state = 'dropped'
   where f.state = 'pending' and not markos_memory_source_ok(f.seat, f.task_id, f.report_id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function markos_memory_drop_unsourced() from public;
grant execute on function markos_memory_drop_unsourced() to service_role;

-- 6. After both restores: the latest body, plus rule 34.
create or replace function markos_restore_backfills() returns void
language plpgsql set search_path = public as $$
begin
  perform markos_ensure_seats();
  -- An older backup's marked tasks were all marked for a customer's words.
  update tasks set taint_kind = 'customer' where tainted and taint_kind is null;
  -- An older backup's asks were all typed or clicked by the founder.
  update directives set origin = 'founder' where origin is null;
  perform markos_backfill_decisions();
  perform markos_backfill_gap_marks();
  update decisions set state = 'open', answered_by = null, answered_at = null, answer = null
   where kind = 'gap' and state = 'answered'
     and key in (select 'gap:' || id from gaps where state = 'drafting');
  update gaps set state = 'open' where state = 'drafting';
  perform markos_reconcile_gap_cards();
  perform markos_ensure_gap_cards();
  -- A restored routine waits until you resume it (F9), like approved posts after a restore.
  update routines set held_reason = 'restored'
   where held_reason is null and paused_at is null and deleted_at is null;
  -- Rule 9 (Slice 4b-1): no lease survives a restore. Work that was running, in its clean-up step
  -- or waiting goes back to the queue with no lease; a night that was running is failed, so no
  -- resumed night ever starts from a restored row.
  update tasks set status = 'queued', lease_token = null, lease_until = null, heartbeat_at = null,
         wait_reason = null, resume_after = null, started_at = null
   where status in ('running', 'in_review', 'waiting');
  update tasks set lease_token = null, lease_until = null where lease_token is not null or lease_until is not null;
  update directives set lease_token = null, lease_until = null where lease_token is not null or lease_until is not null;
  update nights set status = 'failed', error_message = 'Restored from a backup', finished_at = coalesce(finished_at, now()),
         lease_token = null, lease_until = null
   where status = 'running';
  update nights set lease_token = null, lease_until = null where lease_token is not null or lease_until is not null;
  -- Slice 4b-5: every open question gets a real countdown (the loads ran with triggers paused, and
  -- an older backup has no withdraw_at at all). A countdown a backup says was seen must be seen
  -- again on this computer before anything is withdrawn.
  update decisions set countdown_shown_at = null where countdown_shown_at is not null and state in ('open', 'not_now');
  update decisions set withdraw_at = now() + interval '3 days'
   where withdraw_at is not null and withdraw_at < now() + interval '3 days' and state in ('open', 'not_now');
  perform markos_backfill_countdowns();
  -- Rule 29 (Slice 7b): no restored change is ever pushable. Its copy is files on the computer that
  -- made it, never in a backup, so a change that was ready, being opened or running is run again.
  update code_changes set state = 'stale', refused_reason = 'Restored from a backup: run it again', lease_until = null, lease_token = null, updated_at = now()
   where state in ('ready', 'opening', 'running');
  update code_changes set lease_until = null, lease_token = null where lease_until is not null or lease_token is not null;
  -- Rule 32: the AI Engineer runs its preflight again on this computer before its next item. It
  -- comes back off, as "Off · preflight failed: …", so its room shows Try again (a cleared pass with
  -- no state would leave it with no way to run one).
  update seats set preflight_ok_at = null, preflight_state = 'failed', status = 'off', preflight_run = null,
         preflight_reason = 'it was restored from a backup, so it runs the practice repo again on this computer'
   where key = 'ai_engineer' and status <> 'retired';
  update seats set preflight_ok_at = null, preflight_state = null, preflight_reason = null, preflight_run = null
   where (key <> 'ai_engineer' or status = 'retired')
     and (preflight_ok_at is not null or preflight_state is not null or preflight_reason is not null or preflight_run is not null);
  -- Rule 34 (Slice 7c-4): what the team remembers holds no marked text. The loads ran with the
  -- guards paused, so a finding or a remembered line whose source is marked, missing or another
  -- seat's is dropped here. A line whose source was deleted before the backup (both ids empty)
  -- stays: you applied it. Pending findings stay pending; a card stays as it was. A line whose
  -- product is gone goes, as deleting the product takes it (fix round 1, review D3).
  delete from seat_memory m
   where (m.task_id is not null or m.report_id is not null)
     and not markos_memory_source_ok(m.seat, m.task_id, m.report_id);
  delete from seat_memory m
   where m.product_id is not null and not exists (select 1 from products p where p.id = m.product_id);
  delete from memory_findings f where not markos_memory_source_ok(f.seat, f.task_id, f.report_id);
end $$;
revoke execute on function markos_restore_backfills() from public;
grant execute on function markos_restore_backfills() to service_role;
