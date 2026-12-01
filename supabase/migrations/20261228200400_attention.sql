-- Slice 4b-6 (SLICE4-PLAN.md): the attention meter.
--
-- One row per minute the founder had MarkOS open and in use: the page was visible and a key or
-- pointer event happened in the minute before (components/shell/attention.tsx). `day` and
-- `minute` are this computer's local date and minute of the day, so a minute counts once however
-- many tabs ping it. Nothing else is stored: no page, no path, no person.
--
-- It is a meter, never a visit: the route writes no founder_events, so a day of minute pings
-- never ends automatic Away and never stamps a countdown (D33). No AI call reads it, and it
-- never leaves this computer (backups stay on this computer or in the founder's own iCloud).
-- Rows older than 90 days are deleted at boot (lib/company/boot.ts).
--
-- Restore and backups (rules 12 and 13): a new table with no seeded rows, so the Docker load needs
-- no new delete. An older backup simply leaves it empty; a newer one restores its minutes. Every
-- statement is idempotent at boot.

create table if not exists attention_minutes (
  day date not null,
  minute smallint not null check (minute between 0 and 1439),
  primary key (day, minute)
);

alter table attention_minutes enable row level security;
revoke all on attention_minutes from anon, authenticated;
grant all on attention_minutes to service_role;
