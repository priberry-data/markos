-- Review 4a (1 Dec 2026): two database rules the code relies on.
--
-- 1. profiles.night_billed_usd is null ($5) or a number from 0 to 500. 'NaN' (which Postgres
--    counts as above every number) and anything out of range are refused, so a restored or
--    hand-edited value can't make the billed cap and its reservations never trip. Out-of-range
--    values already there are put back to null ($5) first. A restore loads rows into this schema,
--    so a backup with such a value is refused whole, with nothing loaded.
-- 2. At most 10 active repeats, and one repeat per ask, even on a double click: a unique index on
--    the ask a repeat was made from (deleted repeats aside), and one function each for making and
--    resuming a repeat that lock, count and write in one transaction. lib/company/routines.ts is
--    their only caller. Only 4a test builds made repeats; if one holds two repeats of one ask,
--    the newer is marked deleted (the oldest is kept) before the index is made.
--
-- Idempotent. Service role only. Nothing here touches markos_restore_backfills, so both restore
-- paths (restore-data.sh and native-db.mjs, which rebuild the schema from these migrations) get it.

update profiles set night_billed_usd = null
 where night_billed_usd is not null and not (night_billed_usd between 0 and 500);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_night_billed_usd_range') then
    alter table profiles add constraint profiles_night_billed_usd_range
      check (night_billed_usd is null or night_billed_usd between 0 and 500);
  end if;
end $$;

update routines r set deleted_at = now()
 where r.deleted_at is null and r.source_directive_id is not null
   and exists (
     select 1 from routines o
      where o.source_directive_id = r.source_directive_id and o.deleted_at is null and o.id <> r.id
        and (o.created_at, o.id) < (r.created_at, r.id)
   );

drop index if exists idx_routines_source;
create unique index if not exists routines_source_active on routines(source_directive_id)
  where deleted_at is null and source_directive_id is not null;

alter table routines enable row level security;
revoke all on routines from anon, authenticated;
grant all on routines to service_role;

-- Makes one repeat: refused with MARKOS_TOO_MANY_ROUTINES when 10 are active (not paused, not
-- deleted; held ones count). The advisory lock makes two at once take turns.
create or replace function markos_insert_routine(r jsonb) returns uuid
language plpgsql set search_path = public as $$
declare
  n int;
  new_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('markos_routines_cap'));
  select count(*) into n from routines where deleted_at is null and paused_at is null;
  if n >= 10 then raise exception 'MARKOS_TOO_MANY_ROUTINES'; end if;
  insert into routines (name, ask, seat, product_id, cadence, weekday, monthday, thread_id, source_directive_id, created_at)
  values (
    r->>'name', r->>'ask', r->>'seat', nullif(r->>'product_id', '')::uuid, r->>'cadence',
    nullif(r->>'weekday', '')::smallint, nullif(r->>'monthday', '')::smallint,
    nullif(r->>'thread_id', '')::uuid, nullif(r->>'source_directive_id', '')::uuid,
    coalesce(nullif(r->>'created_at', '')::timestamptz, now())
  ) returning id into new_id;
  return new_id;
end $$;
revoke execute on function markos_insert_routine(jsonb) from public, anon, authenticated;
grant execute on function markos_insert_routine(jsonb) to service_role;

-- Resumes one repeat (clears a pause and a restore's hold). Resuming a paused one is refused with
-- MARKOS_TOO_MANY_ROUTINES when 10 are already active. False: no such repeat (or it was deleted).
create or replace function markos_resume_routine(p_id uuid) returns boolean
language plpgsql set search_path = public as $$
declare
  was_paused boolean;
  n int;
begin
  perform pg_advisory_xact_lock(hashtext('markos_routines_cap'));
  select paused_at is not null into was_paused from routines where id = p_id and deleted_at is null;
  if not found then return false; end if;
  if was_paused then
    select count(*) into n from routines where deleted_at is null and paused_at is null;
    if n >= 10 then raise exception 'MARKOS_TOO_MANY_ROUTINES'; end if;
  end if;
  update routines set paused_at = null, held_reason = null where id = p_id and deleted_at is null;
  return true;
end $$;
revoke execute on function markos_resume_routine(uuid) from public, anon, authenticated;
grant execute on function markos_resume_routine(uuid) to service_role;
