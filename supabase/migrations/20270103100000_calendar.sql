-- Slice 7c-1 (D106): calendar files.
--
-- 1. calendar_events: the events you type on a calendar gap card ("Make a calendar file"). Every
--    word is yours: the title, the date and time, the length. Code turns them into calendar files
--    (lib/company/ics.ts); no AI call reads or writes this table. The gap a row came from is kept
--    by id only, never its words, and is cleared if the gap goes.
--    Unseeded, with RLS on as every table, so both backups pick it up with no script change
--    (SLICE4 rule 12). Privacy deadlines and trial dates are not stored here: code reads them from
--    support_messages and seats each time the file is written.
-- Every statement is idempotent.

create table if not exists calendar_events (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  starts_at timestamptz not null,
  minutes int not null check (minutes between 5 and 1440),
  gap_id uuid references gaps(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists calendar_events_starts_idx on calendar_events (starts_at);
alter table calendar_events enable row level security;
revoke all on calendar_events from anon, authenticated;
grant all on calendar_events to service_role;
