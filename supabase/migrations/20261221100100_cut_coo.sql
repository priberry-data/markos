-- Slice 3b-5: cut the COO.
--
-- The COO seat is retired. Its record questions ("what is stuck or overdue", "what is waiting on
-- the founder", "deadlines") move to the Chief of Staff, who answers them from MarkOS's own
-- records; its other phrases ("operations", "schedules", "coordination across products",
-- "testers and programmes") stay with the retired seat, so the router sends them to a gap card
-- until a role exists. The Customer team reports to the Chief of Staff. Open COO work ends
-- Couldn't do it ("This seat was retired"). Old rows keyed `coo` stay readable and read
-- "Operations (retired)".
--
-- All of it lives in markos_retire_seats() (3b-4), which markos_ensure_seats() runs after its
-- seed: at boot, after both restores (markos_restore_backfills), and here. Every statement is
-- idempotent, and a restore that brings back older `owns` arrays is moved again.

create or replace function markos_retire_seats() returns void
language plpgsql set search_path = public as $$
declare
  moved text[] := array['what is stuck or overdue', 'what is waiting on the founder', 'deadlines'];
begin
  -- 3b-4: Myra's calendar seat.
  update seats set status = 'retired', name = 'Myra (calendar, retired)'
   where key = 'ea' and (status <> 'retired' or name <> 'Myra (calendar, retired)');
  update seats set name = 'Myra · Chief of Staff'
   where key = 'chief_of_staff' and name = 'Chief of Staff';

  -- 3b-5: the COO.
  update seats set status = 'retired', name = 'Operations (retired)'
   where key = 'coo' and (status <> 'retired' or name <> 'Operations (retired)');
  -- Its record phrases leave it (in their order) ...
  update seats set owns = array(select o from unnest(owns) with ordinality u(o, i) where o <> all(moved) order by i)
   where key = 'coo' and owns && moved;
  -- ... and join the Chief of Staff's, once each, in the order above.
  update seats set owns = owns || array(select m from unnest(moved) with ordinality u(m, i) where m <> all(owns) order by i)
   where key = 'chief_of_staff' and not (owns @> moved);
  update seats set reports_to = 'chief_of_staff' where key = 'cx' and reports_to = 'coo';

  -- Open work for a retired seat can never run: it ends Couldn't do it, with the reason.
  update tasks set status = 'cannot_do', cannot_do_reason = 'other',
         error_message = 'This seat was retired', finished_at = coalesce(finished_at, now())
   where status in ('queued', 'running', 'waiting', 'in_review')
     and exec in (select key from seats where status = 'retired');
end $$;
revoke execute on function markos_retire_seats() from public;

select markos_ensure_seats();
