-- The Customer team's own output carries customers' words too (second review of Phase 0).
-- Its tasks were already marked (origin 'cx'); the app now also marks the issues its report files
-- and its "I'm taking this on" moves. Rows written before this, and rows a restore brings back,
-- get the same marks here.
update issues set tainted = true where origin = 'cx' and not tainted;
update team_messages set tainted = true
  where not tainted and speaker = 'cx' and kind in ('report', 'handoff', 'move');

create or replace function markos_after_restore(p_paused_at timestamptz default null) returns json
language plpgsql set search_path = public as $$
declare
  held int;
  restamped int;
begin
  insert into company_controls (id) values (1) on conflict (id) do nothing;
  if p_paused_at is not null then
    update company_controls set paused_at = coalesce(paused_at, p_paused_at) where id = 1;
  end if;
  update tasks set origin = 'room' where origin = 'founder' and directive_id is null;
  get diagnostics restamped = row_count;
  update issues set tainted = true where origin in ('customer', 'cx') and not tainted;
  update tasks set tainted = true where origin = 'cx' and not tainted;
  update team_messages set tainted = true
    where not tainted
      and ((speaker = 'cx' and kind in ('report', 'handoff', 'move'))
        or task_id in (select id from tasks where tainted));
  held := hold_restored();
  return json_build_object(
    'held', held,
    'restamped', restamped,
    'paused', (select paused_at is not null from company_controls where id = 1));
end $$;
revoke execute on function markos_after_restore(timestamptz) from public;
grant execute on function markos_after_restore(timestamptz) to service_role;
