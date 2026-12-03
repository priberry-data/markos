-- Slice 7a-1 (D86): Quality checks (qa) and Platform retired.
--
-- 1. markos_retire_seats() is rebuilt from its latest body (20261221100300_review_fixes.sql), adding
--    `qa` ("Quality checks (retired)") and `platform` ("Platform (retired)"), as `ea` and `coo` were:
--    their open work ends "This seat was retired" and What happened records the move.
--    - QA's words go to Engineering (cto), Platform's to Myra (chief_of_staff, A58): the words each
--      row still holds (its eight and six as seeded, or a backup's). A word moves only when no other
--      seat that isn't retired owns it; either way it leaves the retired seat, so no word is lost
--      and none is owned twice. An emptied row moves nothing on a later run.
--    - Goals owned by either seat move the same way (qa to cto, platform to chief_of_staff).
--    - markos_ensure_seats() calls this function, so a fresh install, and a restore of a backup from
--      before 7a (markos_after_restore reaches markos_ensure_seats through markos_restore_backfills),
--      comes back with both retired (rule 31). markos_keep_seat_controls never sets a retired seat
--      back to active (it only turns active seats off).
-- 2. markos_gap_question no longer names either seat (a retired seat is never "off").
-- Every statement is idempotent: a second run changes nothing. No CHECK widens, no table is added.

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
  update seats set owns = array(select o from unnest(owns) with ordinality u(o, i) where o <> all(moved) order by i)
   where key = 'coo' and owns && moved;
  update seats set owns = owns || array(select m from unnest(moved) with ordinality u(m, i) where m <> all(owns) order by i)
   where key = 'chief_of_staff' and not (owns @> moved);
  update seats set reports_to = 'chief_of_staff' where key = 'cx' and reports_to = 'coo';

  -- 7a-1: Quality checks and Platform. The words move first, while the two rows still hold them:
  -- every word the row owns (QA's eight and Platform's six, or whatever a backup gave it) goes to
  -- its new owner unless a seat that isn't retired owns it already (case and spaces aside, as the
  -- overlap check reads them). Only words the row still holds move, so once it is emptied below a
  -- later run moves nothing, and a word you later take off Engineering or Myra stays off.
  update seats t set owns = t.owns || array(
      select w from (
        select distinct on (lower(btrim(o))) o as w, i
          from seats q, unnest(q.owns) with ordinality u(o, i)
         where q.key = 'qa' and btrim(o) <> ''
         order by lower(btrim(o)), i) m
       where not exists (
         select 1 from seats s, unnest(s.owns) so
          where s.key not in ('qa', 'platform') and s.status <> 'retired' and lower(btrim(so)) = lower(btrim(m.w)))
       order by m.i)
   where t.key = 'cto' and exists (select 1 from seats q where q.key = 'qa' and cardinality(q.owns) > 0);
  update seats t set owns = t.owns || array(
      select w from (
        select distinct on (lower(btrim(o))) o as w, i
          from seats p, unnest(p.owns) with ordinality u(o, i)
         where p.key = 'platform' and btrim(o) <> ''
         order by lower(btrim(o)), i) m
       where not exists (
         select 1 from seats s, unnest(s.owns) so
          where s.key not in ('qa', 'platform') and s.status <> 'retired' and lower(btrim(so)) = lower(btrim(m.w)))
       order by m.i)
   where t.key = 'chief_of_staff' and exists (select 1 from seats p where p.key = 'platform' and cardinality(p.owns) > 0);
  -- QA's work (broken pages, things not working, testing) needs to look at the page, so its web
  -- tool goes with its words: once, as Quality checks retires (a seat still at work with `web`),
  -- never again after, so a tool you later take off Engineering stays off. Without it the router's
  -- "exactly one seat has the tools" rule would send a page test to Money, the one seat left with
  -- web and files.
  update seats set capabilities = capabilities || array['web']
   where key = 'cto' and not ('web' = any(capabilities))
     and exists (select 1 from seats q where q.key = 'qa' and q.status <> 'retired' and 'web' = any(q.capabilities));
  -- The retired rows keep no words, so nothing routes to them and none is owned twice.
  update seats set status = 'retired', name = 'Quality checks (retired)', owns = array[]::text[]
   where key = 'qa' and (status <> 'retired' or name <> 'Quality checks (retired)' or owns <> array[]::text[]);
  update seats set status = 'retired', name = 'Platform (retired)', owns = array[]::text[]
   where key = 'platform' and (status <> 'retired' or name <> 'Platform (retired)' or owns <> array[]::text[]);

  update goals set owner = 'chief_of_staff' where owner in ('ea', 'coo', 'platform');
  update goals set owner = 'cto' where owner = 'qa';
  -- 1. AI meetings went with Myra's calendar seat.
  update meetings set status = 'cancelled' where status = 'scheduled';

  -- Open work for the retired seats can never run: it ends Couldn't do it, with the reason, and
  -- What happened records the move.
  with closing as (
    select t.id, t.exec, t.status, t.directive_id, t.night_id
      from tasks t
     where t.status in ('queued', 'running', 'waiting', 'in_review') and t.exec in ('ea', 'coo', 'qa', 'platform')
     for update
  ), closed as (
    update tasks t set status = 'cannot_do', cannot_do_reason = 'other',
           error_message = 'This seat was retired', finished_at = coalesce(t.finished_at, now())
      from closing c
     where t.id = c.id
    returning c.id, c.exec, c.status as was, c.directive_id, c.night_id
  )
  insert into run_events (at, kind, seat, task_id, directive_id, night_id, data, tainted)
  select now(), 'status', exec, id, directive_id, night_id,
         jsonb_build_object('to', 'cannot_do', 'by', 'system', 'from', was), false
    from closed;
end $$;
revoke execute on function markos_retire_seats() from public;
grant execute on function markos_retire_seats() to service_role;

-- 2. The gap question (lib/company/gaps.ts SEAT_OFF_NAMES says the same).
create or replace function markos_gap_question(p_capability text) returns text
language sql immutable set search_path = public as $$
  select case
    when p_capability like 'seat_off:%' then case substr(p_capability, 10)
        when 'gate' then 'Checker' when 'cmo' then 'Marketing' when 'sales' then 'Sales'
        when 'cfo' then 'Money' when 'data' then 'Analytics' when 'cpo' then 'Product'
        when 'cto' then 'Engineering'
        when 'cx' then 'Customers' when 'support' then 'Support' when 'designer' then 'Designer' when 'community' then 'Community Manager'
        when 'recruiter' then 'Recruiter' when 'legal' then 'Legal & Compliance' when 'security' then 'Security'
        else substr(p_capability, 10)
      end || ' is off. Turn it back on in its room on Team, or have Myra draft it.'
    else 'No one on the team can ' || case p_capability
      when 'write_code' then 'write and run code'
      when 'legal_filing' then 'file legal papers'
      when 'payments' then 'make payments'
      when 'other_access' then 'get the access this needs'
      when 'calendar' then 'book meetings'
      else replace(p_capability, '_', ' ')
    end || ' yet.'
  end
$$;
revoke execute on function markos_gap_question(text) from public;
grant execute on function markos_gap_question(text) to service_role;

select markos_ensure_seats();
