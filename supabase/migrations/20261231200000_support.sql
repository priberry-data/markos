-- Slice 6b-1 (D72–D75, D79): Support, a seed seat that reads customer messages and drafts replies.
--
-- 1. markos_ensure_seats() is rebuilt from its latest body (20261229100000_checker.sql), with
--    `support`: it runs as `cx`, reports to `cx`, owns no words and can use nothing, and arrives
--    OFF with waiting_for = 'connection'. Only two founder clicks turn it on: Connect inbox and
--    Paste an email (lib/company/seats.ts connectSupport). A restore never turns it on (rule 23):
--    markos_after_restore reaches this function through markos_restore_backfills, so a backup from
--    before 6b gets Support back off, and markos_keep_seat_controls (below) keeps it off and waiting
--    when the live install had it off.
-- 2. support_messages: one customer message each, always marked (tainted, a CHECK), with its
--    triage (code-validated enums) and the reply draft code cleaned. support_bodies holds the
--    message text apart, so both backups leave it out (rule 24: scripts/backup-data.sh and
--    scripts/native-db.mjs deny it). support_inbox_state keeps the inbox's place (6b-2).
-- 3. issues.evidence_message_id: a bug filed from a message keeps it as quoted evidence.
-- Every statement is idempotent. No seeded rows in any new table; only decisions.kind widened in
-- Slice 6 (rule 26), and nothing widens here.

-- 1. The seed, with Support.
create or replace function markos_ensure_seats() returns int
language plpgsql set search_path = public as $$
declare
  added int;
  gate int;
  support int;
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
  -- Support (6b-1): runs as `cx` with its own model (none until you pick one), owns no words (it
  -- takes no routed asks) and can use nothing. Off, waiting for Connect or Paste. L1: it drafts.
  with sp as (
    insert into seats (key, name, title, runs_as, model, reports_to, owns, capabilities, level, status, origin, created_at, waiting_for)
    values ('support', 'Support', 'reads customer messages and drafts replies', 'cx', null,
      'cx', array[]::text[], array[]::text[], 'L1', 'off', 'seed', timestamptz '2026-12-31 00:00:00+00', 'connection')
    on conflict (key) do nothing
    returning 1
  )
  select count(*) into support from sp;
  perform markos_retire_seats();
  return added + gate + support;
end $$;
revoke execute on function markos_ensure_seats() from public;
grant execute on function markos_ensure_seats() to service_role;

select markos_ensure_seats();

-- 2. The messages.
create table if not exists support_messages (
  id uuid primary key default uuid_generate_v4(),
  product_id uuid not null references products(id) on delete cascade,
  source text not null check (source in ('imap', 'paste')),
  -- The message's own Message-ID (dedupe) and its thread (References or In-Reply-To, else itself).
  message_id text,
  thread_key text,
  from_address text not null,
  subject text not null default '',
  received_at timestamptz not null,
  state text not null default 'new' check (state in ('new', 'waiting', 'triaged', 'handled', 'set_aside', 'erased')),
  -- Why it was set aside or is waiting, in code's words ('newsletter or automatic', 'daily cap').
  state_reason text,
  -- Triage, as code validated it.
  category text check (category is null or category in ('question', 'bug', 'refund', 'account', 'feedback', 'privacy', 'other')),
  urgency text check (urgency is null or urgency in ('low', 'normal', 'high')),
  suspected_injection boolean not null default false,
  privacy_request boolean not null default false,
  deadline_at timestamptz,
  draft_subject text,
  draft_body text,
  -- What code found in the draft (flags, links removed, the AI line), as code wrote it.
  checked jsonb,
  -- How it was handled: 'sent' (you said you sent it from your mail app) or 'self' (I'll handle it).
  handled_how text check (handled_how is null or handled_how in ('sent', 'self')),
  -- When you pressed Send from my mail app (the card then asks "Did you send it?").
  opened_mail_at timestamptz,
  -- The triage's seat run (agent_runs, run_type 'seat:support'): Erase removes it with its calls and events.
  run_id uuid references agent_runs(id) on delete set null,
  -- Attachment names only: attachments are never opened (D75).
  attachments text[] not null default '{}',
  -- Every support message is a stranger's words, however it arrived.
  tainted boolean not null default true check (tainted),
  -- Review 6b: failed triage attempts (set aside after 3, with why), the claim one triage holds
  -- while it runs (so the night step, the 15-minute read and a paste never triage it twice), and
  -- every seat run made for it, failed ones included (Erase removes them all).
  triage_attempts int not null default 0,
  claimed_until timestamptz,
  run_ids uuid[] not null default '{}',
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create unique index if not exists idx_support_messages_mid on support_messages(product_id, message_id) where message_id is not null;
create index if not exists idx_support_messages_state on support_messages(product_id, state, received_at);
create index if not exists idx_support_messages_from on support_messages(product_id, lower(from_address));

alter table support_messages enable row level security;
revoke all on support_messages from anon, authenticated;
grant all on support_messages to service_role;

-- The text, apart, so it never enters a backup (rule 24).
create table if not exists support_bodies (
  message_id uuid primary key references support_messages(id) on delete cascade,
  text text not null
);
alter table support_bodies enable row level security;
revoke all on support_bodies from anon, authenticated;
grant all on support_bodies to service_role;

-- The inbox's place (6b-2): UIDVALIDITY and the last UID read, and the poll's health.
create table if not exists support_inbox_state (
  product_id uuid primary key references products(id) on delete cascade,
  uidvalidity text,
  last_uid bigint,
  last_ok_at timestamptz,
  failing_since timestamptz,
  failures int not null default 0,
  -- Code's words only (lib/company/support/imap.ts), never the server's.
  last_error text,
  -- When you pressed Connect (review 6b): mail the server received before it is "from before you
  -- connected", kept but never triaged or counted by the waiting alarm.
  connected_at timestamptz
);
alter table support_inbox_state enable row level security;
revoke all on support_inbox_state from anon, authenticated;
grant all on support_inbox_state to service_role;

-- 3. A bug filed from a message keeps it as quoted evidence; Erase unlinks it.
alter table issues add column if not exists evidence_message_id uuid references support_messages(id) on delete set null;

-- 4. Restore rule 23: Support restored on only if the live install has it on too. When the live
-- install had it off, the restored row is off, and waits for Connect or Paste again only when the
-- live row was waiting (both restore scripts put waiting_for in the live JSON). Rebuilt from
-- 20261231100000_hire.sql's body, with that one rule added.
create or replace function markos_keep_seat_controls(p jsonb) returns int
language plpgsql set search_path = public as $$
declare
  n int := 0;
  m int := 0;
  k int := 0;
  r int := 0;
  w int := 0;
  key_ text;
begin
  if p is null or jsonb_typeof(p) <> 'array' then return 0; end if;
  update seats s set status = 'off'
    from jsonb_array_elements(p) e
   where s.key = e ->> 'key' and e ->> 'status' = 'off' and s.status = 'active';
  get diagnostics n = row_count;
  update seats s set tripped_at = (e ->> 'tripped_at')::timestamptz, tripped_reason = e ->> 'tripped_reason'
    from jsonb_array_elements(p) e
   where s.key = e ->> 'key' and e ->> 'tripped_at' is not null and s.tripped_at is null;
  get diagnostics m = row_count;
  update seats s set night_calls = (e ->> 'night_calls')::smallint
    from jsonb_array_elements(p) e
   where s.key = e ->> 'key' and jsonb_typeof(e -> 'night_calls') = 'number'
     and (e ->> 'night_calls')::numeric between 1 and 40
     and (s.night_calls is null or s.night_calls > (e ->> 'night_calls')::smallint);
  get diagnostics k = row_count;
  for key_ in select s.key from seats s join jsonb_array_elements(p) e on s.key = e ->> 'key'
               where e ->> 'status' = 'retired' and s.origin = 'founder' and s.status <> 'retired' loop
    update seats set status = 'retired' where key = key_;
    perform markos_return_seat_words(key_);
    r := r + 1;
  end loop;
  -- Support off on the live side: off in the restored world too (the first update), and waiting
  -- for Connect or Paste only when the live row was waiting (review 6b). The live JSON carries
  -- waiting_for, so your own Turn off is never turned into "waiting", which a later paste would
  -- turn back on.
  update seats s set waiting_for = case when e ->> 'waiting_for' = 'connection' then 'connection' end
    from jsonb_array_elements(p) e
   where s.key = 'support' and e ->> 'key' = 'support' and e ->> 'status' = 'off'
     and s.waiting_for is distinct from (case when e ->> 'waiting_for' = 'connection' then 'connection' end);
  get diagnostics w = row_count;
  return n + m + k + r + w;
end $$;
revoke execute on function markos_keep_seat_controls(jsonb) from public;
grant execute on function markos_keep_seat_controls(jsonb) to service_role;

-- 5. The gap question names Support too (lib/company/gaps.ts SEAT_OFF_NAMES).
create or replace function markos_gap_question(p_capability text) returns text
language sql immutable set search_path = public as $$
  select case
    when p_capability like 'seat_off:%' then case substr(p_capability, 10)
        when 'gate' then 'Checker' when 'cmo' then 'Marketing' when 'sales' then 'Sales'
        when 'cfo' then 'Money' when 'data' then 'Analytics' when 'cpo' then 'Product'
        when 'cto' then 'Engineering' when 'qa' then 'Quality checks' when 'platform' then 'Platform'
        when 'cx' then 'Customers' when 'support' then 'Support' when 'designer' then 'Designer' when 'community' then 'Community Manager'
        when 'recruiter' then 'Recruiter' when 'legal' then 'Legal & Compliance' when 'security' then 'Security'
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
