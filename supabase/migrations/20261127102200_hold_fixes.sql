-- Two fixes to the hold (Phase 0).
-- 1. Pause must not hide Away. Paused, four days with no visit, then a visit and Resume:
--    the sends approved before the absence stay held until Release. Away is now worked out
--    without looking at Pause when holds are stamped.
-- 2. The 12-hour rule is literal: nothing posts more than 12 hours past its send time.
--    Approving an item whose send time is long gone doesn't post it; it expires on the next
--    sweep and needs a new send time.

-- 'away' (dated), 'away_auto' (no founder event in 3 days, or none ever), or null. Ignores Pause.
create or replace function away_condition(p_now timestamptz) returns text
language sql stable as $$
  select case
    when c.away_until is not null and c.away_until > p_now then 'away'
    when (select max(at) from founder_events) is null
      or (select max(at) from founder_events) < p_now - interval '3 days' then 'away_auto'
    else null
  end
  from (select 1) one left join company_controls c on c.id = 1
$$;
revoke execute on function away_condition(timestamptz) from public;
grant execute on function away_condition(timestamptz) to service_role;

create or replace function apply_away_hold(p_now timestamptz) returns int
language plpgsql as $$
declare
  n int;
  a text := away_condition(p_now);
  last_at timestamptz;
begin
  if a is null then return 0; end if;
  update content_items set held_reason = 'away'
    where status = 'approved' and held_reason is null;
  get diagnostics n = row_count;
  if a = 'away_auto' then
    select max(at) into last_at from founder_events;
    insert into company_controls (id) values (1) on conflict (id) do nothing;
    update company_controls
      set away_auto_since = coalesce(last_at + interval '3 days', p_now), updated_at = p_now
      where id = 1 and away_auto_since is null;
  end if;
  return n;
end $$;
revoke execute on function apply_away_hold(timestamptz) from public;
grant execute on function apply_away_hold(timestamptz) to service_role;

create or replace function record_founder_visit(p_now timestamptz, p_path text default null)
returns json language plpgsql as $$
declare
  a text;
  held int;
  last_at timestamptz;
  open_notice uuid;
  v_title text;
begin
  insert into company_controls (id) values (1) on conflict (id) do nothing;
  perform 1 from company_controls where id = 1 for update;
  a := away_condition(p_now);
  if a is not null then
    perform apply_away_hold(p_now);
  end if;
  select count(*) into held from content_items where status = 'approved' and held_reason is not null;
  if held > 0 and a is not null then
    v_title := 'Release ' || held || ' held send' || case when held = 1 then '' else 's' end || '?';
    select id into open_notice from notifications where type = 'held_sends' and read = false
      order by created_at desc limit 1;
    if open_notice is null then
      insert into notifications (type, title, message, action_url, created_at)
        values ('held_sends', v_title, 'They were held while you were away. Nothing goes out until you release it.', '/', p_now);
    else
      update notifications set title = v_title where id = open_notice;
    end if;
  end if;
  update company_controls set away_auto_since = null, updated_at = p_now
    where id = 1 and away_auto_since is not null;
  select max(at) into last_at from founder_events;
  if last_at is null or last_at < p_now - interval '5 minutes' then
    insert into founder_events (kind, path, at) values ('visit', p_path, p_now);
  end if;
  return json_build_object('hold', company_hold(p_now), 'held', held);
end $$;
revoke execute on function record_founder_visit(timestamptz, text) from public;
grant execute on function record_founder_visit(timestamptz, text) to service_role;

create or replace function post_is_claimable(c content_items, p_now timestamptz) returns boolean
language sql stable as $$
  select c.status = 'approved'
    and c.published_at is null
    and c.held_reason is null
    and c.approved_at is not null
    and c.approved_at > p_now - interval '7 days'
    and c.scheduled_at is not null
    and c.scheduled_at <= p_now
    and c.scheduled_at >= p_now - interval '12 hours'
$$;
revoke execute on function post_is_claimable(content_items, timestamptz) from public;
grant execute on function post_is_claimable(content_items, timestamptz) to service_role;

create or replace function expire_stale_approvals(p_now timestamptz)
returns table (id uuid, product_id uuid, title text)
language sql as $$
  update content_items c
    set status = 'draft', rejected_reason = 'Expired without posting', edited = true, updated_at = p_now
    where c.status = 'approved'
      and (c.approved_at is null
        or c.approved_at <= p_now - interval '7 days'
        or (c.scheduled_at is not null and c.scheduled_at < p_now - interval '12 hours'))
    returning c.id, c.product_id, c.title
$$;
revoke execute on function expire_stale_approvals(timestamptz) from public;
grant execute on function expire_stale_approvals(timestamptz) to service_role;
