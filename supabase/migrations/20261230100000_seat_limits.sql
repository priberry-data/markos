-- Slice 5b-4: a per-seat nightly limit on AI calls (gap J, D54).
--
-- seats.night_calls: at most this many AI calls a night for the seat's own night work (null: no
-- limit of its own; the night's caps still hold). Written only by setSeatLimit in
-- lib/company/seats.ts, a founder click in the seat room. Your own asks are never limited.
alter table seats add column if not exists night_calls smallint;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'seats_night_calls_range') then
    alter table seats add constraint seats_night_calls_range check (night_calls is null or night_calls between 1 and 40);
  end if;
end $$;

-- Restore rule 16, widened: a restore never loosens a seat. As before, a seat off now stays off
-- and a trip now stays. A limit now is kept too: after the load the seat has the lower of the
-- limit now and the backup's (a limit is never lifted, never raised). The restore scripts read the
-- live seats that are off, tripped or limited, with `night_calls` only when the column exists
-- (A28: to_jsonb(seats) carries it on a 5b schema and leaves it out on an older one).
-- p: [{"key": "data", "status": "off", "tripped_at": null, "tripped_reason": null, "night_calls": 5}, ...]
create or replace function markos_keep_seat_controls(p jsonb) returns int
language plpgsql set search_path = public as $$
declare
  n int := 0;
  m int := 0;
  k int := 0;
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
  update seats s set night_calls = (e ->> 'night_calls')::smallint
    from jsonb_array_elements(p) e
   where s.key = e ->> 'key' and jsonb_typeof(e -> 'night_calls') = 'number'
     and (e ->> 'night_calls')::numeric between 1 and 40
     and (s.night_calls is null or s.night_calls > (e ->> 'night_calls')::smallint);
  get diagnostics k = row_count;
  return n + m + k;
end $$;
revoke execute on function markos_keep_seat_controls(jsonb) from public;
grant execute on function markos_keep_seat_controls(jsonb) to service_role;
