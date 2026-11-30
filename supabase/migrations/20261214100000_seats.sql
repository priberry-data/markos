-- Slice 3a-1: the seats table. One row per seat on the team: who it is, which AI it runs as,
-- who it reports to, the words it owns (the registry the router reads) and what it can use.
-- Keys are today's (tasks.exec, llm_calls.agent and the /team URLs all use them).
--
-- Restores (see "Restore and backups" in the Slice 3 plan): the seed lives in
-- markos_ensure_seats(), which this migration calls, markos_after_restore calls again after a
-- backup loads (a backup from before this migration has no seats rows), and the app calls at
-- boot. It only inserts missing seats, so it is safe to run any number of times.
create table if not exists seats (
  key text primary key,
  name text not null,
  title text not null,
  -- an AgentKey (the closed list in lib/llm/models.ts)
  runs_as text not null,
  -- 'provider:model', or null for the team's default AI
  model text,
  -- 'founder' or a seat key
  reports_to text not null,
  -- the registry words: each one a whole phrase, owned by exactly one active seat
  owns text[] not null default '{}',
  -- what the seat can use. Never write_code, send, post or pay: no seat may hold those.
  capabilities text[] not null default '{}'
    check (capabilities <@ array['web', 'files', 'sql', 'records', 'calendar']::text[]),
  -- no L4 value, ever
  level text not null default 'L2' check (level in ('L0', 'L1', 'L2', 'L3')),
  status text not null default 'active' check (status in ('active', 'off', 'retired')),
  origin text not null check (origin in ('seed', 'founder')),
  -- from the app's clock; the seed uses a fixed literal
  created_at timestamptz not null
);

-- Service role only, like every table (20261126000000_service_role_only.sql).
alter table seats enable row level security;
revoke all on seats from anon, authenticated;
grant all on seats to service_role;

-- The seed. Words come from lib/engine/execs/roster.ts with the six overlaps settled by hand
-- (an overlap is the same whole phrase owned by two seats): bugs -> cto; customers -> cx (Sales
-- keeps design partners and prospects); users -> data, with cx taking user feedback;
-- follow-ups -> sales; deadlines -> coo; errors -> qa (Platform keeps MarkOS failures).
-- Capabilities come from roster.ts web/repo (repo -> files), with sql for data, records for the
-- Chief of Staff and calendar for Myra. A seed seat's model is copied from
-- profiles.agent_models when the seat is first inserted (profiles is read, never written).
create or replace function markos_ensure_seats() returns int
language plpgsql set search_path = public as $$
declare
  added int;
begin
  with seed(key, name, title, reports_to, owns, capabilities) as (values
    ('chief_of_staff', 'Chief of Staff', 'passes your asks on and writes the morning brief', 'founder',
      array['what we spent', 'what ran last night', 'what is waiting on me', 'our own records'], array['records']),
    ('ea', 'Myra · your calendar', 'Executive assistant', 'founder',
      array['scheduling meetings', 'the calendar', 'reminders', 'agendas', 'minutes'], array['calendar']),
    ('cmo', 'Marketing', 'CMO', 'founder',
      array['marketing', 'positioning', 'content', 'social posts', 'SEO and AI-answer visibility', 'communities', 'influencers', 'PR', 'launches', 'ads', 'brand'], array['web']),
    ('sales', 'Sales', 'Sales and partnerships', 'founder',
      array['sales', 'prospects', 'design partners', 'partnerships', 'colleges and universities', 'recruiting fellows or candidates', 'pipeline', 'outreach to organisations', 'pitches', 'follow-ups'], array['web']),
    ('cfo', 'Money', 'CFO', 'founder',
      array['pricing', 'plans', 'revenue', 'costs', 'unit economics', 'runway', 'billing', 'invoices', 'taxes', 'spend', 'fundraising numbers'], array['web', 'files']),
    ('data', 'Analytics', 'Data', 'founder',
      array['data', 'analytics', 'metrics', 'numbers', 'dashboards', 'users', 'sign-ups', 'activity', 'funnels', 'cohorts', 'retention', 'revenue figures from the database', 'data cleaning', 'data quality', 'SQL'], array['sql']),
    ('cpo', 'Product', 'CPO', 'founder',
      array['product', 'features', 'what shipped', 'roadmap', 'user experience', 'onboarding', 'what to build next', 'gaps between what marketing promises and what the product does'], array['files']),
    ('cto', 'Engineering', 'CTO', 'founder',
      array['engineering', 'code health', 'bugs', 'infrastructure', 'deployments', 'migrations', 'security', 'technical debt', 'performance'], array['files']),
    ('qa', 'Quality checks', 'QA', 'cto',
      array['errors', 'broken pages', 'crashes', 'testing', 'quality', 'reliability', 'regressions', 'things not working'], array['web', 'files']),
    ('platform', 'Platform', 'keeps MarkOS itself working', 'cto',
      array['MarkOS failures', 'agent failures', 'slow or wasted AI calls', 'broken hand-offs', 'guardrails that keep tripping', 'improvements to how the team works'], array['files']),
    ('cx', 'Customers', 'Customer team', 'coo',
      array['customers', 'user feedback', 'feedback', 'interviews', 'support', 'check-ins', 'churn', 'talking to customers', 'testimonials'], array[]::text[]),
    ('coo', 'Operations', 'COO', 'founder',
      array['operations', 'schedules', 'deadlines', 'what is stuck or overdue', 'what is waiting on the founder', 'coordination across products', 'testers and programmes'], array[]::text[])
  ), inserted as (
    insert into seats (key, name, title, runs_as, model, reports_to, owns, capabilities, level, status, origin, created_at)
    select s.key, s.name, s.title, s.key,
      (select p.agent_models ->> s.key from profiles p where p.id = 1),
      s.reports_to, s.owns, s.capabilities, 'L2', 'active', 'seed', timestamptz '2026-12-14 00:00:00+00'
    from seed s
    on conflict (key) do nothing
    returning 1
  )
  select count(*) into added from inserted;
  return added;
end $$;
revoke execute on function markos_ensure_seats() from public;
grant execute on function markos_ensure_seats() to service_role;

select markos_ensure_seats();

-- Every backfill a backup from before a Slice 3 step lacks, in one place. markos_after_restore
-- calls it; later Slice 3 migrations `create or replace` it to add theirs.
create or replace function markos_restore_backfills() returns void
language plpgsql set search_path = public as $$
begin
  perform markos_ensure_seats();
end $$;
revoke execute on function markos_restore_backfills() from public;

-- Today's body (20261130100000_cx_marks.sql), plus the Slice 3 backfills.
create or replace function markos_after_restore(p_paused_at timestamptz default null) returns json
language plpgsql set search_path = public as $$
declare
  held int;
  restamped int;
begin
  insert into company_controls (id) values (1) on conflict (id) do nothing;
  if p_paused_at is not null then
    update company_controls set paused_at = coalesce(paused_at, p_paused_at) where id = 1;
  end if;
  update tasks set origin = 'room' where origin = 'founder' and directive_id is null;
  get diagnostics restamped = row_count;
  update issues set tainted = true where origin in ('customer', 'cx') and not tainted;
  update tasks set tainted = true where origin = 'cx' and not tainted;
  update team_messages set tainted = true
    where not tainted
      and ((speaker = 'cx' and kind in ('report', 'handoff', 'move'))
        or task_id in (select id from tasks where tainted));
  perform markos_restore_backfills();
  held := hold_restored();
  return json_build_object(
    'held', held,
    'restamped', restamped,
    'paused', (select paused_at is not null from company_controls where id = 1));
end $$;
revoke execute on function markos_after_restore(timestamptz) from public;
grant execute on function markos_after_restore(timestamptz) to service_role;
