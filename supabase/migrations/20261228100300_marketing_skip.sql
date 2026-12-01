-- Round 4 of review 4a (1 Dec 2026): when a product's marketing pass was last skipped because
-- billed AI was at $0. The planner orders marketing by the later of this and last_deep_night, so
-- a product whose pass keeps being refused doesn't stay first forever; it never counts as a real
-- run (last_deep_night is unchanged).
--
-- Idempotent. products already has RLS on, anon/authenticated revoked and service_role grants;
-- a new column inherits them. Nothing here touches markos_restore_backfills, so both restore paths
-- (restore-data.sh and native-db.mjs, which rebuild the schema from these migrations) get it.

alter table products add column if not exists last_marketing_skip timestamptz;
