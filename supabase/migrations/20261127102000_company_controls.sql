-- The two stop controls (Phase 0): Pause and Away.
--   Pause   stops every model call and holds every send until the founder presses Resume.
--   Away    holds every send. "Away until <date>" is the founder's; three days without a
--           visit starts it silently. Held sends always need the founder's Release click.
-- Times always come from the app's clock (p_now), never SQL now(), so a test can move the
-- clock 14 days ahead and prove nothing stale goes out.

create table if not exists company_controls (
  id int primary key check (id = 1),
  paused_at timestamptz,
  away_until timestamptz,
  away_auto_since timestamptz,
  updated_at timestamptz
);
alter table company_controls enable row level security;
insert into company_controls (id) values (1) on conflict (id) do nothing;

-- Founder visits (and other founder events). Opening MarkOS counts as one; a page GET doesn't.
create table if not exists founder_events (
  id uuid default uuid_generate_v4() primary key,
  kind text not null,
  path text,
  at timestamptz not null
);
alter table founder_events enable row level security;
create index if not exists founder_events_at on founder_events (at desc);

-- Why an approved send is held: 'away' or 'restored' (a backup was loaded). Only the founder's
-- Release click clears it.
alter table content_items add column if not exists held_reason text;

-- Whether sends are held at p_now: 'paused', 'away' (dated), 'away_auto' (no founder event
-- in 3 days, or none ever: fail closed), or null. Pause beats everything.
create or replace function company_hold(p_now timestamptz) returns text
language sql stable as $$
  select case
    when c.paused_at is not null then 'paused'
    when c.away_until is not null and c.away_until > p_now then 'away'
    when (select max(at) from founder_events) is null
      or (select max(at) from founder_events) < p_now - interval '3 days' then 'away_auto'
    else null
  end
  from (select 1) one left join company_controls c on c.id = 1
$$;
revoke execute on function company_hold(timestamptz) from public;
grant execute on function company_hold(timestamptz) to service_role;

-- Stamp the Away hold on every approved send that isn't held yet. Returns how many it held.
-- Records when an automatic Away began (once).
create or replace function apply_away_hold(p_now timestamptz) returns int
language plpgsql as $$
declare
  n int;
  h text := company_hold(p_now);
  last_at timestamptz;
begin
  if h is null or h = 'paused' then return 0; end if;
  update content_items set held_reason = 'away'
    where status = 'approved' and held_reason is null;
  get diagnostics n = row_count;
  if h = 'away_auto' then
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

-- The founder opened MarkOS. If sends are held for Away, the hold is made durable FIRST
-- (so this visit, which clears the 3-day condition, can never release anything by itself),
-- one "Release (n) held sends?" notice is raised or refreshed, and only THEN is the visit
-- recorded. Two tabs at once queue on the controls row.
create or replace function record_founder_visit(p_now timestamptz, p_path text default null)
returns json language plpgsql as $$
declare
  h text;
  held int;
  last_at timestamptz;
  open_notice uuid;
  v_title text;
begin
  insert into company_controls (id) values (1) on conflict (id) do nothing;
  perform 1 from company_controls where id = 1 for update;
  h := company_hold(p_now);
  if h in ('away', 'away_auto') then
    perform apply_away_hold(p_now);
  end if;
  select count(*) into held from content_items where status = 'approved' and held_reason is not null;
  if held > 0 and h in ('away', 'away_auto') then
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
  -- A visit ends an automatic Away (the held sends stay held). A dated Away runs to its date.
  update company_controls set away_auto_since = null, updated_at = p_now
    where id = 1 and away_auto_since is not null;
  select max(at) into last_at from founder_events;
  -- One row per five minutes is enough to know the founder was here.
  if last_at is null or last_at < p_now - interval '5 minutes' then
    insert into founder_events (kind, path, at) values ('visit', p_path, p_now);
  end if;
  return json_build_object('hold', company_hold(p_now), 'held', held);
end $$;
revoke execute on function record_founder_visit(timestamptz, text) from public;
grant execute on function record_founder_visit(timestamptz, text) to service_role;
