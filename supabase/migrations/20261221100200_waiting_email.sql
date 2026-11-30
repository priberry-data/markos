-- Slice 3b-6: the 24-hour waiting email (D10).
--
-- Not a second email: the morning email (lib/company/brief-email.ts sendMorningEmail, still the
-- only sender) gains a "Waiting over a day" section listing at most 3 decisions that have been
-- open for 24 hours or more. After a successful send, each listed decision gets one row here, so
-- no item is listed twice. A failed send writes nothing, so its items are listed the next night.
--
-- A backup from before this step has no rows here: restored, an item still waiting may be listed
-- once more. Rows go with their decision or night.

create table if not exists brief_email_waiting (
  decision_id uuid primary key references decisions(id) on delete cascade,
  night_id uuid references nights(id) on delete cascade,
  at timestamptz not null
);

-- Service role only, like every table (20261126000000_service_role_only.sql).
alter table brief_email_waiting enable row level security;
revoke all on brief_email_waiting from anon, authenticated;
grant all on brief_email_waiting to service_role;
