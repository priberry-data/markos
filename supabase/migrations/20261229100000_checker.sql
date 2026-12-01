-- Slice 5a-2: the Checker, and (5a-3) where a brief decision came from.
--
-- 1. The Checker is a seat of its own, `gate` ("Checker · checks drafts before you see them"). It
--    runs as `director` (the AI key the marketing director's review always used), so it is the
--    first seat whose key differs from its runs_as: its model is copied from
--    agent_models ->> 'director', not ->> 'gate'. It owns no words and takes no tasks.
--    markos_ensure_seats() is rebuilt from its latest body (20261221100070_retire_ea.sql), with
--    its retirements, plus the Checker. markos_after_restore reaches it through
--    markos_restore_backfills, so an older backup gets the Checker back.
-- 2. Every draft carries the check it got, bound to the words it checked (Restore rule 18):
--    content_items, outreach_targets and pipeline get `checked jsonb`; customers `draft_checked`.
--    Null reads "Not checked yet": out of batch approval, one at a time with the banner. Drafts in
--    Review can be snoozed (`snoozed_until`, 5a-4). No CHECK on the JSON: code validates it on read.
-- 3. decisions.source (5a-3): which input a brief decision follows from, or null.
-- Every statement is idempotent. No seeded rows in any new table; nothing widens a status CHECK.

alter table content_items add column if not exists checked jsonb;
alter table content_items add column if not exists snoozed_until timestamptz;
alter table outreach_targets add column if not exists checked jsonb;
alter table outreach_targets add column if not exists snoozed_until timestamptz;
alter table pipeline add column if not exists checked jsonb;
alter table customers add column if not exists draft_checked jsonb;
alter table decisions add column if not exists source jsonb;

create or replace function markos_ensure_seats() returns int
language plpgsql set search_path = public as $$
declare
  added int;
  gate int;
begin
  with seed(key, name, title, reports_to, owns, capabilities) as (values
    ('chief_of_staff', 'Myra · Chief of Staff', 'passes your asks on and writes the morning brief', 'founder',
      array['what we spent', 'what ran last night', 'what is waiting on me', 'our own records'], array['records']),
    ('ea', 'Myra (calendar, retired)', 'Executive assistant', 'founder',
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
  -- The Checker (5a-2): runs as `director`, so its AI comes from the director's pick. L1: it
  -- checks and flags; it owns no words and can use nothing.
  with g as (
    insert into seats (key, name, title, runs_as, model, reports_to, owns, capabilities, level, status, origin, created_at)
    values ('gate', 'Checker', 'checks drafts before you see them', 'director',
      (select p.agent_models ->> 'director' from profiles p where p.id = 1),
      'founder', array[]::text[], array[]::text[], 'L1', 'active', 'seed', timestamptz '2026-12-29 00:00:00+00')
    on conflict (key) do nothing
    returning 1
  )
  select count(*) into gate from g;
  perform markos_retire_seats();
  return added + gate;
end $$;
revoke execute on function markos_ensure_seats() from public;
grant execute on function markos_ensure_seats() to service_role;

select markos_ensure_seats();
