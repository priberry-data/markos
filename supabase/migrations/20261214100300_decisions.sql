-- Slice 3a-4: decisions.
--
-- One table for everything the founder decides in Needs you: the morning brief's decisions,
-- the one question the Chief of Staff asks before routing (clarify), an open question a
-- finished ask left (question) and, from 3b, gap cards. Options are text only, never an
-- effect: a click turns one into an ask, never into a send, post or payment. Only a founder's
-- click sets answered_by (lib/company/decisions.ts answer() is the one writer of state).
--
-- needs_you_marks stays (D19): the app no longer reads or writes it, and the backfill below
-- copies what it holds. It is dropped in Slice 5, once both restore paths can skip it.

create table if not exists decisions (
  id uuid primary key default uuid_generate_v4(),
  -- 'brief:<night>:<i>' | 'clarify:<directive>' | 'question:<directive>' | later 'gap:<id>'
  key text unique not null,
  kind text not null check (kind in ('brief', 'clarify', 'question', 'gap')),
  directive_id uuid references directives(id) on delete cascade,
  night_id uuid references nights(id) on delete cascade,
  -- Who recommends.
  seat text,
  question text not null,
  -- At most 4 strings; text only.
  options jsonb not null default '[]',
  -- Index into options, or null.
  recommendation int,
  -- The model may only tighten this.
  door text not null default 'two_way' check (door in ('two_way', 'one_way')),
  -- Built from a customer's words or pasted text: never answered with one click.
  tainted boolean not null default false,
  state text not null default 'open' check (state in ('open', 'approved', 'edited', 'not_now', 'declined', 'answered', 'withdrawn')),
  answer text,
  answered_by text check (answered_by in ('founder')),
  answer_directive_id uuid references directives(id) on delete set null,
  until timestamptz,
  revisit_at timestamptz,
  created_at timestamptz not null,
  answered_at timestamptz
);
create index if not exists idx_decisions_open on decisions(state, created_at) where state in ('open', 'not_now');
create index if not exists idx_decisions_directive on decisions(directive_id) where directive_id is not null;

alter table decisions enable row level security;
revoke all on decisions from anon, authenticated;
grant all on decisions to service_role;

alter table directives drop constraint if exists directives_decision_fk;
alter table directives add constraint directives_decision_fk foreign key (decision_id) references decisions(id) on delete set null;

-- Not now on the "connect a product database" setup card (it had a needs_you_marks row).
alter table profiles add column if not exists setup_data_until timestamptz;

-- What an older install (or an older backup) holds becomes decision rows. Every insert is
-- `on conflict (key) do nothing`, and an old mark is copied only onto a row this same call
-- inserted, so a re-run after a restore never pushes an old Not now over a newer answer, and a
-- decision can't reopen for a second Approve. Snoozes are copied only where none is set.
create or replace function markos_backfill_decisions() returns int
language plpgsql set search_path = public as $$
declare
  n int := 0;
  nt record;
  d record;
  i int;
  k text;
  inserted uuid;
  opts jsonb;
  night_marked boolean := false;
begin
  -- The latest night's brief decisions (at most 3, as the app keeps). They are marked when a
  -- customer's words or pasted text could have fed that brief: a marked task or issue in the 36
  -- hours before it, or a Customer team report that night (as lib/company/decisions.ts does).
  -- Only where no brief decision was ever recorded (this install, or the backup just restored,
  -- is from before decisions): a newer one's rows are the record, and its 3-a-day cap and
  -- withdrawals stand.
  select id, brief, started_at, finished_at into nt from nights where brief is not null order by started_at desc limit 1;
  if found and jsonb_typeof(nt.brief -> 'top_decisions') = 'array' and not exists (select 1 from decisions where kind = 'brief') then
    night_marked := exists (select 1 from tasks where tainted
        and created_at between nt.started_at - interval '36 hours' and coalesce(nt.finished_at, nt.started_at + interval '12 hours'))
      or exists (select 1 from issues where tainted
        and created_at between nt.started_at - interval '36 hours' and coalesce(nt.finished_at, nt.started_at + interval '12 hours'))
      or exists (select 1 from exec_reports where night_id = nt.id and exec = 'cx');
    for i in 0 .. least(jsonb_array_length(nt.brief -> 'top_decisions'), 3) - 1 loop
      continue when coalesce(btrim(nt.brief -> 'top_decisions' -> i ->> 'question'), '') = '';
      k := 'brief:' || nt.id || ':' || i;
      inserted := null;
      insert into decisions (key, kind, night_id, seat, question, options, recommendation, tainted, created_at)
      values (
        k, 'brief', nt.id, nullif(nt.brief -> 'top_decisions' -> i ->> 'exec', ''),
        btrim(nt.brief -> 'top_decisions' -> i ->> 'question'),
        -- No recommendation: a question only (no options), answered in the founder's own words.
        case when coalesce(btrim(nt.brief -> 'top_decisions' -> i ->> 'recommendation'), '') = '' then '[]'::jsonb
          else jsonb_build_array(btrim(nt.brief -> 'top_decisions' -> i ->> 'recommendation')) end,
        case when coalesce(btrim(nt.brief -> 'top_decisions' -> i ->> 'recommendation'), '') = '' then null else 0 end,
        -- A decision the Customer team recommends is built from customers' words (as Slice 2 marked it).
        night_marked or coalesce(nt.brief -> 'top_decisions' -> i ->> 'exec', '') = 'cx',
        coalesce(nt.started_at, now())
      )
      on conflict (key) do nothing
      returning id into inserted;
      if inserted is not null then
        n := n + 1;
        update decisions dd set
          state = m.state, until = m.until, answer_directive_id = m.directive_id,
          answered_by = case when m.state in ('approved', 'edited', 'declined') then 'founder' end,
          answered_at = case when m.state in ('approved', 'edited', 'declined') then m.at end
        from needs_you_marks m
        where dd.id = inserted and m.key = 'decision:' || nt.id || ':' || i;
      end if;
    end loop;
  end if;

  -- Not now on a founder's to-do.
  update tasks t set snoozed_until = m.until
  from needs_you_marks m
  where m.key = 'todo-' || t.id and m.state = 'not_now' and t.snoozed_until is null;

  -- Every ask still waiting for one answer becomes a clarify decision.
  for d in select id, clarify, routing, tainted, target_exec, created_at from directives where status = 'needs_clarity' loop
    opts := coalesce(d.routing -> 'decided' -> 'clarify' -> 'options', d.routing -> 'clarify' -> 'options');
    if opts is null or jsonb_typeof(opts) <> 'array' or jsonb_array_length(opts) < 2 then
      opts := '["Yes, go ahead", "No"]'::jsonb;
    end if;
    inserted := null;
    insert into decisions (key, kind, directive_id, seat, question, options, tainted, created_at)
    values ('clarify:' || d.id, 'clarify', d.id, d.target_exec,
      coalesce(nullif(d.clarify, ''), 'Your Chief of Staff needs one answer first'), opts, coalesce(d.tainted, false),
      coalesce(d.created_at, now()))
    on conflict (key) do nothing
    returning id into inserted;
    if inserted is not null then
      n := n + 1;
      update decisions dd set state = 'not_now', until = m.until
      from needs_you_marks m
      where dd.id = inserted and m.key = 'clarify-' || d.id and m.state = 'not_now';
    end if;
  end loop;

  -- Not now on the setup card.
  update profiles p set setup_data_until = m.until
  from needs_you_marks m
  where m.key = 'setup-data' and m.state = 'not_now' and p.setup_data_until is null;

  return n;
end $$;
revoke execute on function markos_backfill_decisions() from public;

select markos_backfill_decisions();

create or replace function markos_restore_backfills() returns void
language plpgsql set search_path = public as $$
begin
  perform markos_ensure_seats();
  -- An older backup's marked tasks were all marked for a customer's words.
  update tasks set taint_kind = 'customer' where tainted and taint_kind is null;
  -- An older backup's asks were all typed or clicked by the founder.
  update directives set origin = 'founder' where origin is null;
  perform markos_backfill_decisions();
end $$;
revoke execute on function markos_restore_backfills() from public;
