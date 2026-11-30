-- What the founder did with an item in Needs you (Slice 2): Approve, Edit, Not now or No.
-- One row per item key ('decision:<night id>:<index>' or 'todo-<task id>'). Approve and No
-- hide the item for good; Not now hides it until `until`. Times always come from the app's
-- clock, never SQL now(), so a test can pin it. Throwaway: Slice 3's decisions table replaces it.
create table if not exists needs_you_marks (
  key text primary key,
  state text not null check (state in ('approved', 'edited', 'not_now', 'declined')),
  until timestamptz,
  directive_id uuid references directives(id) on delete set null,
  at timestamptz not null
);

-- Service role only, like every table (20261126000000_service_role_only.sql): the browser
-- never talks to the database, and row security stays on with no policies.
alter table needs_you_marks enable row level security;
revoke all on needs_you_marks from anon, authenticated;
grant all on needs_you_marks to service_role;
