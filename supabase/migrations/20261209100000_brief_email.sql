-- The morning brief, emailed to your own address (Slice 2 step 5). Off by default.
--
--   brief_email         one row: the address, when it was confirmed, and whether it's on.
--                       Changing the address clears verified_at and enabled.
--   brief_email_tokens  confirm links. Only the sha256 of each token is stored, bound to the
--                       address it was sent to; a token is single-use and expires after 24 hours.
--                       Rows are kept (marked used) so the 3-a-day limit can't be reset.
--   brief_email_sends   at most one email per night: the insert is the claim, made before the
--                       send, so a second call for the same night sends nothing.
--
-- Times always come from the app's clock (lib/utils/clock), never SQL now(), so a test can pin it.
create table if not exists brief_email (
  id int primary key check (id = 1),
  address text,
  verified_at timestamptz,
  enabled boolean not null default false,
  updated_at timestamptz
);

create table if not exists brief_email_tokens (
  id uuid primary key default uuid_generate_v4(),
  token_hash text unique not null,
  address text not null,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  failed_attempts int not null default 0
);
create index if not exists idx_brief_email_tokens_created on brief_email_tokens(created_at desc);

create table if not exists brief_email_sends (
  night_id uuid primary key references nights(id) on delete cascade,
  at timestamptz not null,
  status text not null check (status in ('sending', 'sent', 'failed', 'skipped')),
  error text,
  resend_id text
);

-- Service role only, like every table (20261126000000_service_role_only.sql): the browser
-- never talks to the database, and row security stays on with no policies.
alter table brief_email enable row level security;
alter table brief_email_tokens enable row level security;
alter table brief_email_sends enable row level security;
revoke all on brief_email, brief_email_tokens, brief_email_sends from anon, authenticated;
grant all on brief_email, brief_email_tokens, brief_email_sends to service_role;
