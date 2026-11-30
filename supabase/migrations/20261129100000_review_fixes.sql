-- Fixes from the Phase 0 review.

-- 1. Founder authority is a trigger, not a CHECK constraint.
--    A CHECK (even NOT VALID) is enforced on every COPY and every UPDATE, so a backup holding a
--    finished room task from before Phase 0 (origin 'founder', no directive) could not be
--    restored, and Retry or Reroute on such a task failed with a raw constraint error.
--    Every such row, open or finished, is the room's, not the founder's. A trigger keeps the
--    rule for new writes; restores load with triggers paused and are re-stamped after the load
--    (markos_after_restore below).
update tasks set origin = 'room' where origin = 'founder' and directive_id is null;
alter table tasks drop constraint if exists tasks_founder_needs_directive;

create or replace function tasks_founder_needs_directive() returns trigger
language plpgsql as $$
begin
  if new.origin = 'founder' and new.directive_id is null then
    raise exception 'new row for relation "tasks" violates check constraint "tasks_founder_needs_directive"'
      using errcode = 'check_violation', hint = 'A task is the founder''s only when it comes from a directive the founder typed.';
  end if;
  return new;
end $$;
revoke execute on function tasks_founder_needs_directive() from public;

drop trigger if exists tasks_founder_needs_directive on tasks;
create trigger tasks_founder_needs_directive before insert or update of origin, directive_id on tasks
  for each row execute function tasks_founder_needs_directive();

-- 2. Room messages carrying a pasted customer conversation are marked too: the customer team's
--    report and hand-offs, and every message about a marked task (done, failed, hand-offs).
update team_messages set tainted = true
  where not tainted
    and ((speaker = 'cx' and kind in ('report', 'handoff'))
      or task_id in (select id from tasks where tainted));

-- 3. A claim hands back the row it claimed, so what goes out is exactly the claimed row's words
--    and platform, never a copy read before the claim.
--    p_due = true: the publisher's rules (due now, at most 12 hours late).
--    p_due = false: the founder's Post now (any send time), with every other rule the same:
--    approved, not posted, not held, approved less than 7 days ago, and no Pause or Away.
create or replace function post_now_allowed(c content_items, p_now timestamptz) returns boolean
language sql stable as $$
  select c.status = 'approved'
    and c.published_at is null
    and c.held_reason is null
    and c.approved_at is not null
    and c.approved_at > p_now - interval '7 days'
$$;
revoke execute on function post_now_allowed(content_items, timestamptz) from public;

create or replace function claim_post(p_id uuid, p_now timestamptz, p_due boolean default true)
returns setof content_items
language plpgsql as $$
begin
  if company_hold(p_now) is not null then return; end if;
  return query
    update content_items c set status = 'posting', updated_at = p_now
      where c.id = p_id
        and (case when p_due then post_is_claimable(c, p_now) else post_now_allowed(c, p_now) end)
      returning c.*;
end $$;
revoke execute on function claim_post(uuid, timestamptz, boolean) from public;
grant execute on function claim_post(uuid, timestamptz, boolean) to service_role;

-- Kept for anything that only needs a yes or no.
create or replace function claim_due_post(p_id uuid, p_now timestamptz) returns boolean
language plpgsql as $$
begin
  perform 1 from claim_post(p_id, p_now, true);
  return found;
end $$;
revoke execute on function claim_due_post(uuid, timestamptz) from public;
grant execute on function claim_due_post(uuid, timestamptz) to service_role;

-- 4. After a restore, inside the restore's own transaction (so no other session ever sees the
--    restored rows unheld):
--    - every approved send waits for the founder's Release;
--    - a Pause that was on before the restore stays on (a backup never lifts Pause);
--    - room tasks from before Phase 0 lose founder authority;
--    - the tainted mark is worked out again for rows from a backup taken before it existed.
--    search_path is fixed: pg_dump's output empties it.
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
  update issues set tainted = true where origin = 'customer' and not tainted;
  update tasks set tainted = true where origin = 'cx' and not tainted;
  update team_messages set tainted = true
    where not tainted
      and ((speaker = 'cx' and kind in ('report', 'handoff'))
        or task_id in (select id from tasks where tainted));
  held := hold_restored();
  return json_build_object(
    'held', held,
    'restamped', restamped,
    'paused', (select paused_at is not null from company_controls where id = 1));
end $$;
revoke execute on function markos_after_restore(timestamptz) from public;
grant execute on function markos_after_restore(timestamptz) to service_role;
