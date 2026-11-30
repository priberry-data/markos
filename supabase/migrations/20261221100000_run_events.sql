-- What happened, step by step (Slice 3b-1): one row per AI call, status change, routing
-- action, founder click and note. Written only by lib/company/events.ts, which removes keys,
-- email addresses and phone numbers it recognises, never stores pasted or customer text (a
-- placeholder instead), and cuts text to 500 characters. Kept 30 days (purgeOldEvents) and
-- left out of both backup paths (scripts/backup-data.sh, scripts/native-db.mjs dump), so
-- "kept 30 days" holds. A new table only: older backups restore unchanged (they have no
-- COPY block for it, and a restore truncates it like every other table).
create table if not exists run_events (
  id bigint generated always as identity primary key,
  at timestamptz not null,
  kind text not null check (kind in ('call', 'action', 'verdict', 'status', 'founder', 'note')),
  seat text,
  task_id uuid,
  directive_id uuid,
  night_id uuid,
  run_id uuid,
  data jsonb not null default '{}',
  tainted boolean not null default false
);
create index if not exists idx_run_events_directive on run_events(directive_id, at);
create index if not exists idx_run_events_night on run_events(night_id, at);
create index if not exists idx_run_events_task on run_events(task_id, at);
create index if not exists idx_run_events_at on run_events(at);
create index if not exists idx_run_events_run on run_events(run_id);

alter table run_events enable row level security;
revoke all on run_events from anon, authenticated;
grant all on run_events to service_role;
