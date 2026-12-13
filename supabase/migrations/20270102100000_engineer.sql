-- Slice 7b-1 (D88–D90, D113; restore rules 29, 32 and 33): the AI Engineer as a role you add.
--
-- 1. seats.capabilities may hold `code`, and only the `ai_engineer` row may hold it: a second CHECK
--    ties the two both ways (rule 33). Nothing else widens.
-- 2. seats gains the preflight's columns (D90), all nullable: `preflight_ok_at` (rule 32: cleared on
--    restore, so the preflight runs again before its next item), and `preflight_state` /
--    `preflight_reason` for "Trial · preflight running" and "Off · preflight failed: <reason>".
-- 3. markos_hire_template gains `ai_engineer` (runs as `cto`, `code`, D88's three words). The
--    template list in lib/company/templates.ts names the same six (tests/company/hire-sql.test.ts).
-- 4. markos_hire_seat is rebuilt from its latest body (20261231100000_hire.sql): the AI Engineer
--    reports to Engineering (D88), every other hired seat to you as before, and a hire (or a re-hire
--    of a retired row) always starts with no preflight.
-- 5. code_changes (D113): the Engineer's state, outside `tasks`, with RLS on as every table. The
--    change's text is never a column (D102). Unseeded, so both backups pick it up unchanged.
-- 6. markos_restore_backfills is rebuilt from its latest body (20261228200300_countdowns.sql): a
--    restored change that was ready, opening or running comes back stale (rule 29), and every
--    preflight is cleared (rule 32). markos_after_restore reaches it, as before.
-- 7. markos_gap_question names the AI Engineer when it is off.
-- 8. Review 7b-2 (S4, S8, S13): markos_claim_change claims a change in one statement, under a lock,
--    so WIP 1 and the 3-a-day cap hold however many clicks and nights race; one live change per
--    source (a gap, an issue, an ask, Engineering's hand-off); and directives.own_words, the words
--    of an ask that are the founder's own when code wrote the rest (an answer to Myra's question).
-- 9. Slice 7b-3: the outbox kind `pull_request`, and profiles.engineer_says_ai (D98).
-- 10. Review 7b-3: code_changes.checked_tree, the tree code's checks ran on (B1: the local commit
--     is that tree, and Open pull request refuses any other), and code_changes.repo, the GitHub repo
--     the change is for (S5: opening and the status read refuse another one).
-- Every statement is idempotent.

-- 1. The capability, and who may hold it.
alter table seats drop constraint if exists seats_capabilities_check;
alter table seats add constraint seats_capabilities_check
  check (capabilities <@ array['web', 'files', 'sql', 'records', 'calendar', 'code']::text[]);
alter table seats drop constraint if exists seats_code_is_the_engineers;
alter table seats add constraint seats_code_is_the_engineers
  check (('code' = any(capabilities)) = (key = 'ai_engineer'));

-- 2. The preflight (D90).
alter table seats add column if not exists preflight_ok_at timestamptz;
alter table seats add column if not exists preflight_state text;
alter table seats drop constraint if exists seats_preflight_state_check;
alter table seats add constraint seats_preflight_state_check
  check (preflight_state is null or preflight_state in ('running', 'failed'));
alter table seats add column if not exists preflight_reason text;
-- The run a 'running' preflight belongs to: its verdict is written only with this token (fix round 1).
alter table seats add column if not exists preflight_run text;

-- 3. The templates, as SQL: the allowlist.
create or replace function markos_hire_template(p_key text)
returns table (name text, title text, runs_as text, capabilities text[], words text[])
language sql immutable set search_path = public as $$
  select t.name, t.title, t.runs_as, t.capabilities, t.words from (values
    ('designer', 'Designer', 'keeps the look of your posts and pages consistent', 'creative', array['files'], array['brand', 'visual design']),
    ('community', 'Community Manager', 'finds where your users talk and drafts replies', 'distribution', array['web'], array['communities', 'influencers', 'forums and groups']),
    ('recruiter', 'Recruiter', 'drafts job posts and keeps a list of candidates you name', 'ea', array[]::text[], array['recruiting fellows or candidates', 'job posts', 'hiring plans']),
    ('legal', 'Legal & Compliance', 'drafts terms, privacy pages and checklists for a lawyer to read', 'review', array[]::text[], array['legal papers', 'contracts', 'terms and privacy pages', 'compliance']),
    ('security', 'Security', 'reads your code for risky patterns and writes fixes for you to apply', 'platform', array['files'], array['security', 'secrets in code', 'dependency risks']),
    ('ai_engineer', 'AI Engineer', 'prepares code changes in its own copy of one repo you pick', 'cto', array['code'], array['code changes', 'pull requests', 'make the code change'])
  ) t(key, name, title, runs_as, capabilities, words)
  where t.key = p_key
$$;
revoke execute on function markos_hire_template(text) from public;
grant execute on function markos_hire_template(text) to service_role;

-- 4. The one seat insert (D64), from its latest body, plus the two Engineer lines.
create or replace function markos_hire_seat(p_decision uuid, p_now timestamptz) returns text
language plpgsql set search_path = public as $$
declare
  d decisions%rowtype;
  t record;
  k text;
  old seats%rowtype;
  w text;
  owner text;
  moved jsonb := '{}'::jsonb;
  clash text;
  had boolean := false;
  boss text;
begin
  perform pg_advisory_xact_lock(hashtext('markos_hire_seat'));
  select * into d from decisions where id = p_decision for update;
  if not found or d.kind <> 'hire' or d.state <> 'approved' or d.answered_by is distinct from 'founder' then
    raise exception 'HIRE_REFUSED: not a hire you approved';
  end if;
  if d.used_at is not null then raise exception 'HIRE_USED: this hire was already made'; end if;
  k := split_part(d.key, ':', 2);
  select * into t from markos_hire_template(k);
  if not found then raise exception 'HIRE_REFUSED: % is not a role you can add', k; end if;
  -- The AI Engineer reports to Engineering (D88); every other role you add reports to you.
  boss := case when k = 'ai_engineer' then 'cto' else 'founder' end;
  select * into old from seats where key = k for update;
  had := found;
  if had and old.status <> 'retired' then raise exception 'HIRE_ON_TEAM: % is already on the team', t.name; end if;
  if had and old.origin <> 'founder' then raise exception 'HIRE_REFUSED: % is not a hired seat', k; end if;
  if (select count(*) from seats where origin = 'founder' and status <> 'retired'
        and trial_started_at is not null and trial_kept_at is null) >= 2 then
    raise exception 'TRIAL_FULL: two roles are already on trial';
  end if;
  if (select count(*) from seats where status <> 'retired') >= 20 then
    raise exception 'TEAM_FULL: the team has 20 seats';
  end if;
  -- The words: each moves from the seat that owns it now, or is new.
  foreach w in array t.words loop
    select o.key into owner from seats o
     where o.status <> 'retired' and o.key <> k
       and lower(btrim(w)) = any (array(select lower(btrim(x)) from unnest(o.owns) x))
     limit 1;
    if owner is not null then
      update seats set owns = array(select x from unnest(owns) with ordinality u(x, i) where lower(btrim(x)) <> lower(btrim(w)) order by i)
       where key = owner;
      moved := moved || jsonb_build_object(w, owner);
    end if;
    owner := null;
  end loop;
  if had then
    -- A re-hire starts with no preflight: the AI Engineer runs it again before any item (D90).
    update seats set name = t.name, title = t.title, runs_as = t.runs_as, reports_to = boss, owns = t.words,
      capabilities = t.capabilities, status = 'active', tripped_at = null, tripped_reason = null, trip_cleared_at = null,
      night_calls = 6, trial_started_at = p_now, trial_nights = '{}', trial_extended = false, trial_kept_at = null,
      words_from = moved, waiting_for = null, preflight_ok_at = null, preflight_state = null, preflight_reason = null, preflight_run = null
     where key = k;
  else
    insert into seats (key, name, title, runs_as, model, reports_to, owns, capabilities, level, status, origin, created_at,
                       night_calls, trial_started_at, trial_nights, trial_extended, words_from)
    values (k, t.name, t.title, t.runs_as, null, boss, t.words, t.capabilities, 'L2', 'active', 'founder', p_now,
            6, p_now, '{}', false, moved);
  end if;
  -- Two seats never own one phrase (lib/company/registry.ts overlaps, the whole-phrase rule).
  select p into clash from (
    select lower(btrim(x)) p from seats s, unnest(s.owns) x where s.status <> 'retired' and btrim(x) <> ''
  ) q group by p having count(*) > 1 limit 1;
  if clash is not null then raise exception 'HIRE_CLASH: another seat already owns %', clash; end if;
  update decisions set used_at = p_now where id = p_decision;
  return k;
end $$;
revoke execute on function markos_hire_seat(uuid, timestamptz) from public;
grant execute on function markos_hire_seat(uuid, timestamptz) to service_role;

-- 5. The AI Engineer's changes (D113). Written only through lib/engineer (7b-2's changes.ts).
create table if not exists code_changes (
  id uuid primary key default gen_random_uuid(),
  product_id uuid references products(id) on delete cascade,
  task_id uuid references tasks(id) on delete set null,
  source text not null check (source in ('ask', 'gap', 'issue', 'suggestion', 'preflight')),
  state text not null default 'waiting'
    check (state in ('waiting', 'queued', 'running', 'ready', 'refused', 'failed', 'opening', 'opened', 'merged', 'closed', 'declined', 'stale')),
  founder_words text not null default '',
  evidence jsonb,
  copy_path text,
  base_sha text,
  branch text,
  commit_sha text,
  files jsonb,
  tests jsonb,
  review jsonb,
  flags jsonb,
  note text,
  refused_reason text,
  rounds int not null default 0,
  runs int not null default 0,
  lease_until timestamptz,
  -- 7b-2: the fencing token a run's every write carries, so a requeued run's late write changes nothing.
  lease_token text,
  -- 7b-2: what it came from (the ask, gap, issue or Engineering's run), by id; never text.
  source_ref text,
  -- 7b-2: when each run of it started (the 3-a-day cap counts these; No never removes them).
  run_starts jsonb not null default '[]'::jsonb,
  open_click_at timestamptz,
  pr_number int,
  pr_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table code_changes add column if not exists lease_token text;
alter table code_changes add column if not exists source_ref text;
alter table code_changes add column if not exists run_starts jsonb not null default '[]'::jsonb;
create index if not exists code_changes_state_idx on code_changes (state, created_at);
alter table code_changes enable row level security;

-- 6. After both restores: the latest body, plus rules 29 and 32.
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
end $$;
revoke execute on function markos_restore_backfills() from public;
grant execute on function markos_restore_backfills() to service_role;

-- 7. The gap question (lib/company/gaps.ts SEAT_OFF_NAMES says the same).
create or replace function markos_gap_question(p_capability text) returns text
language sql immutable set search_path = public as $$
  select case
    when p_capability like 'seat_off:%' then case substr(p_capability, 10)
        when 'gate' then 'Checker' when 'cmo' then 'Marketing' when 'sales' then 'Sales'
        when 'cfo' then 'Money' when 'data' then 'Analytics' when 'cpo' then 'Product'
        when 'cto' then 'Engineering'
        when 'cx' then 'Customers' when 'support' then 'Support' when 'designer' then 'Designer' when 'community' then 'Community Manager'
        when 'recruiter' then 'Recruiter' when 'legal' then 'Legal & Compliance' when 'security' then 'Security'
        when 'ai_engineer' then 'AI Engineer'
        else substr(p_capability, 10)
      end || ' is off. Turn it back on in its room on Team, or have Myra draft it.'
    else 'No one on the team can ' || case p_capability
      when 'write_code' then 'write and run code'
      when 'legal_filing' then 'file legal papers'
      when 'payments' then 'make payments'
      when 'other_access' then 'get the access this needs'
      when 'calendar' then 'book meetings'
      else replace(p_capability, '_', ' ')
    end || ' yet.'
  end
$$;
revoke execute on function markos_gap_question(text) from public;
grant execute on function markos_gap_question(text) to service_role;

-- 8. Review 7b-2.
-- S4: the one claim, under a transaction lock: a run whose lease ran out goes back to the queue
-- first (so a crash never blocks every claim), then nothing is claimed while another change runs
-- (WIP 1) or once 3 runs started since your local midnight (p_since, from the app's clock).
create or replace function markos_claim_change(p_id uuid, p_token text, p_now timestamptz, p_since timestamptz, p_lease_until timestamptz, p_max int)
returns setof code_changes
language plpgsql set search_path = public as $$
declare
  target uuid;
  started int;
begin
  perform pg_advisory_xact_lock(hashtext('markos_claim_change'));
  update code_changes set state = 'queued', lease_token = null, lease_until = null, updated_at = p_now
   where state = 'running' and (lease_until is null or lease_until < p_now);
  if exists (select 1 from code_changes where state = 'running') then return; end if;
  select count(*) into started from code_changes c, jsonb_array_elements_text(c.run_starts) s(at)
   where s.at::timestamptz >= p_since;
  if started >= p_max then return; end if;
  select id into target from code_changes
   where state = 'queued' and (p_id is null or id = p_id) order by created_at limit 1;
  if target is null then return; end if;
  return query update code_changes
     set state = 'running', lease_token = p_token, lease_until = p_lease_until, runs = runs + 1,
         run_starts = run_starts || jsonb_build_array(to_char(p_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
         updated_at = p_now
   where id = target and state = 'queued' returning *;
end $$;
revoke execute on function markos_claim_change(uuid, text, timestamptz, timestamptz, timestamptz, int) from public;
grant execute on function markos_claim_change(uuid, text, timestamptz, timestamptz, timestamptz, int) to service_role;

-- S13: one live change per source (a second Start on the same gap or issue is refused); No, a
-- merge or a close frees it.
create unique index if not exists code_changes_one_live_per_source on code_changes (source, source_ref)
  where source_ref is not null and state not in ('declined', 'merged', 'closed');

-- S8: the words of an ask that are yours alone, when code wrote the rest (lib/engine/execs/chief-of-staff.ts answerAsk).
alter table directives add column if not exists own_words text;

-- 9. Slice 7b-3 (D97, D98): the pull request on your click.
-- The outbox's kinds gain `pull_request` (departures-7b: a third CHECK widens, beside rule 33's
-- two): opening a pull request is an outside effect, and its claim must land, or a dropped answer
-- couldn't be told from one never sent. Nothing else in the outbox changes.
alter table outbox drop constraint if exists outbox_kind_check;
alter table outbox add constraint outbox_kind_check
  check (kind in ('post', 'email_outreach', 'email_customer', 'email_pipeline', 'email_brief', 'email_confirm', 'pull_request'));
-- Settings → AI Engineer: "Say in each pull request that an AI prepared it" (D98), off unless you
-- tick it. An older backup has no column and restores it off (tighter wins).
alter table profiles add column if not exists engineer_says_ai boolean not null default false;

-- 10. Review 7b-3 (B1, S5).
alter table code_changes add column if not exists checked_tree text;
alter table code_changes add column if not exists repo text;
