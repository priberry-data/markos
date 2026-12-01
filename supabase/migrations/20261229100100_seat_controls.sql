-- Slice 5a-5: a restore never loosens a seat (Restore rule 16).
--
-- Turn off (D43) and the seat breaker (4b-4) are written on `seats`. A backup carries its own
-- seats rows, so restoring an older backup would turn a seat you turned off back on, or lift a
-- trip. The restore scripts (scripts/native-db.mjs, scripts/restore-data.sh) read the live seats
-- that are off or tripped before the data is replaced, and pass them here after
-- markos_after_restore: each one stays off, and a trip stays. Nothing here turns a seat on.
-- p: [{"key": "data", "status": "off", "tripped_at": null, "tripped_reason": null}, ...]
create or replace function markos_keep_seat_controls(p jsonb) returns int
language plpgsql set search_path = public as $$
declare
  n int := 0;
  m int := 0;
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
  return n + m;
end $$;
revoke execute on function markos_keep_seat_controls(jsonb) from public;
grant execute on function markos_keep_seat_controls(jsonb) to service_role;
