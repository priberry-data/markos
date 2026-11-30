-- Slice 3a review fixes.
--
-- 1. A gap says whether it came from marked work (a customer's words or text the founder
--    pasted), set from its ask or task, so Slice 3b's cards never offer one-click help built
--    from outside text. Older rows (and older backups, through markos_restore_backfills) take
--    the mark from their ask or task.
alter table gaps add column if not exists tainted boolean not null default false;

create or replace function markos_backfill_gap_marks() returns void
language plpgsql set search_path = public as $$
begin
  update gaps g set tainted = true
   where not g.tainted
     and (exists (select 1 from directives d where d.id = g.directive_id and d.tainted)
       or exists (select 1 from tasks t where t.id = g.task_id and t.tainted));
end $$;
revoke execute on function markos_backfill_gap_marks() from public;

select markos_backfill_gap_marks();

create or replace function markos_restore_backfills() returns void
language plpgsql set search_path = public as $$
begin
  perform markos_ensure_seats();
  -- An older backup's marked tasks were all marked for a customer's words.
  update tasks set taint_kind = 'customer' where tainted and taint_kind is null;
  -- An older backup's asks were all typed or clicked by the founder.
  update directives set origin = 'founder' where origin is null;
  perform markos_backfill_decisions();
  perform markos_backfill_gap_marks();
end $$;
revoke execute on function markos_restore_backfills() from public;

-- 2. One night shift at a time, race-safe. startNight read "is one running?" and then inserted,
--    so two starts at once (the schedule and Run now) could both insert, and each night's brief
--    could record its own 3 decisions on the same day. The check and the insert now happen under
--    one transaction-scoped lock. (A unique index on running nights would do the same, but a
--    restore loads its rows with indexes enforced, so an older backup holding two running nights
--    would no longer restore. The lock leaves restore untouched.)
create or replace function markos_start_night(p_trigger text) returns jsonb
language plpgsql set search_path = public as $$
declare
  existing uuid;
  made uuid;
begin
  if p_trigger is null or p_trigger not in ('schedule', 'manual') then
    raise exception 'A night shift starts on the schedule or by hand.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('markos_start_night'));
  select id into existing from nights where status = 'running' order by started_at desc nulls last limit 1;
  if existing is not null then
    return jsonb_build_object('id', existing, 'created', false);
  end if;
  insert into nights (trigger) values (p_trigger) returning id into made;
  return jsonb_build_object('id', made, 'created', true);
end $$;
revoke execute on function markos_start_night(text) from public;
grant execute on function markos_start_night(text) to service_role;
