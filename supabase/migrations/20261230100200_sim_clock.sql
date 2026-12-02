-- Slice 5b-6, part 1: the SQL clock audit (D56). Functions the app calls with its own time use
-- that time, so a test that pins the app's clock (lib/utils/clock.ts) sees one clock, and the
-- 14-day simulation runs the way 14 real days would. Restore-only uses of now() stay: a restore
-- happens in real time. tests/company/sql-clock.test.ts lists every now() left in a function's
-- latest body, each with why. (markos_waiting_decisions keeps the database's clock for its
-- one-hour expiry: its p_before is a day back, not now, and that hour only concerns a morning
-- email cut off mid-send.)

-- The one change: a night's started_at is the app's time (p_now), as its lease and heartbeat
-- already were. Before, it was the column's default (the database's now()), so a night started on
-- a pinned clock looked "started late" to startedLate() whenever the real clock read 07:00-19:59.
create or replace function markos_start_night(p_trigger text, p_now timestamptz, p_resumed_from uuid)
returns jsonb
language plpgsql set search_path = public as $$
declare
  existing uuid;
  made uuid;
  token uuid := uuid_generate_v4();
begin
  if p_trigger is null or p_trigger not in ('schedule', 'manual', 'resume') then
    raise exception 'A night shift starts on the schedule, by hand, or to pick up one that was cut off.' using errcode = '22023';
  end if;
  if p_now is null then p_now := now(); end if;
  perform pg_advisory_xact_lock(hashtext('markos_start_night'));
  update nights set status = 'failed', finished_at = p_now,
         error_message = 'Interrupted — MarkOS stopped during the night shift.',
         lease_token = null, lease_until = null
   where status = 'running' and (lease_until is null or lease_until < p_now);
  select id into existing from nights where status = 'running' order by started_at desc nulls last limit 1;
  if existing is not null then
    return jsonb_build_object('id', existing, 'created', false);
  end if;
  insert into nights (trigger, lease_token, lease_until, heartbeat_at, resumed_from, started_at)
    values (p_trigger, token, p_now + interval '5 minutes', p_now, p_resumed_from, p_now) returning id into made;
  return jsonb_build_object('id', made, 'created', true, 'token', token);
end $$;
revoke execute on function markos_start_night(text, timestamptz, uuid) from public;
grant execute on function markos_start_night(text, timestamptz, uuid) to service_role;
