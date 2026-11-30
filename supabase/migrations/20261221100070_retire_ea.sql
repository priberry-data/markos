-- Slice 3b-4 part 2: Myra merges into the Chief of Staff (D9).
--
-- The calendar seat (`ea`) is retired: AI meetings are gone, so Myra's only job went with them.
-- The Chief of Staff is shown as "Myra · Chief of Staff". The `calendar` capability has no seat
-- now, so a calendar ask becomes a gap card until calendar files arrive (Slice 5). Old rows keyed
-- `ea` (tasks, reports, AI calls) stay as they are and read "Myra (calendar, retired)".
--
-- Every retirement lives in markos_retire_seats(), which markos_ensure_seats() runs after its
-- seed, so the seats migration's callers (this migration, boot, and markos_after_restore through
-- markos_restore_backfills) all re-apply it: a backup taken before this step restores with the
-- seat retired and its open work closed. Later steps `create or replace` markos_retire_seats().

-- 1. The retirements. Idempotent: a second run changes nothing.
create or replace function markos_retire_seats() returns void
language plpgsql set search_path = public as $$
begin
  update seats set status = 'retired', name = 'Myra (calendar, retired)'
   where key = 'ea' and (status <> 'retired' or name <> 'Myra (calendar, retired)');
  update seats set name = 'Myra · Chief of Staff'
   where key = 'chief_of_staff' and name = 'Chief of Staff';
  -- Open work for a retired seat can never run: it ends Couldn't do it, with the reason.
  update tasks set status = 'cannot_do', cannot_do_reason = 'other',
         error_message = 'This seat was retired', finished_at = coalesce(finished_at, now())
   where status in ('queued', 'running', 'waiting', 'in_review')
     and exec in (select key from seats where status = 'retired');
end $$;
revoke execute on function markos_retire_seats() from public;

-- 2. The seed, as 20261214100000_seats.sql wrote it, then the retirements. The Chief of Staff's
--    seed name is the new one, so a fresh install never shows the old name.
create or replace function markos_ensure_seats() returns int
language plpgsql set search_path = public as $$
declare
  added int;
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
  perform markos_retire_seats();
  return added;
end $$;
revoke execute on function markos_ensure_seats() from public;
grant execute on function markos_ensure_seats() to service_role;

select markos_ensure_seats();
