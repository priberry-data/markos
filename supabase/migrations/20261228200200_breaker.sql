-- Slice 4b-4 (SLICE4-PLAN.md, F8): the seat breaker and the model card.
--
-- A seat whose work came back with nothing usable three nights running is turned off until the
-- founder turns it back on (lib/company/breaker.ts). The trip has its own columns, apart from
-- `status`, so "only a founder's click writes status" still holds: code sets `tripped_at` (only
-- from null), and only the founder's click clears it, after the full-size Test passes.
-- `trip_cleared_at` is when that click last turned it back on: nights before it don't count again,
-- so one more bad night after Turn it back on doesn't trip the seat at once.
--
-- `decisions.kind` adds 'health' (rule 5: the CHECK only widens): one card for a tripped seat
-- (Turn it back on, Use another AI, Not now) and one for a model whose answers weren't usable
-- (Open Your AI, Not now). Neither applies anything by itself.
--
-- Restore and backups: every new column is nullable. An older backup's COPY seats leaves them null
-- (not tripped); a backup with a tripped seat restores it tripped, since the backup holds the same
-- row, so a restore never loosens a trip. markos_ensure_seats() inserts missing seats with
-- `on conflict do nothing`, so it never touches a trip. Every statement is idempotent at boot.

alter table seats add column if not exists tripped_at timestamptz;
alter table seats add column if not exists tripped_reason text;
alter table seats add column if not exists trip_cleared_at timestamptz;

alter table decisions drop constraint if exists decisions_kind_check;
alter table decisions add constraint decisions_kind_check
  check (kind in ('brief', 'clarify', 'question', 'gap', 'health'));
