-- Slice 3b review, round 2.
--
-- 1. One rule for "this gap is still live", used everywhere a gap card is made or withdrawn:
--    the gap is open, its task (if it has one) isn't done or cancelled, and its ask (if it has
--    one) wasn't declined. A gap with no ask (a night's or the Customer team's task) is live, and
--    so is the gap of an ask answered from the records. (A deleted ask leaves directive_id null,
--    so its gap reads as one with no ask, and keeps its card.)
--    - markos_gap_card (recordGap) and the backfill (markos_ensure_gap_cards, a left join) make
--      cards only for live gaps; the backfill still counts what it makes as already emailed.
--    - markos_reconcile_gap_cards withdraws an open card whose gap is no longer live, and
--      reopens a withdrawn one whose gap is live again (20261221100300 withdrew some it should
--      have kept). It runs here and after both restores, so a backup from before this step is
--      cleaned when it comes back.
-- 2. "Waiting over a day": a row recorded for a send that never finished (MarkOS stopped between
--    recording the items and sending) is dropped after an hour, so those items are listed again.
--    Rows with no night (the backfill's) stay.

-- 1.
create or replace function markos_gap_live(p_gap gaps) returns boolean
language sql stable set search_path = public as $$
  select p_gap.state = 'open'
     and (p_gap.task_id is null or not exists (select 1 from tasks t where t.id = p_gap.task_id and t.status in ('done', 'cancelled')))
     and (p_gap.directive_id is null or not exists (select 1 from directives d where d.id = p_gap.directive_id and d.status = 'declined'))
$$;
revoke execute on function markos_gap_live(gaps) from public;
grant execute on function markos_gap_live(gaps) to service_role;

create or replace function markos_gap_card(p_gap uuid) returns integer
language plpgsql set search_path = public as $$
declare
  made integer;
begin
  insert into decisions (key, kind, directive_id, seat, question, options, tainted, created_at)
  select 'gap:' || g.id, 'gap', g.directive_id, null, markos_gap_question(g.capability), '[]'::jsonb,
         g.tainted
           or exists (select 1 from directives d where d.id = g.directive_id and d.tainted)
           or exists (select 1 from tasks t where t.id = g.task_id and t.tainted),
         g.created_at
    from gaps g
   where g.id = p_gap and markos_gap_live(g)
  on conflict (key) do nothing;
  get diagnostics made = row_count;
  return made;
end $$;
revoke execute on function markos_gap_card(uuid) from public;
grant execute on function markos_gap_card(uuid) to service_role;

create or replace function markos_ensure_gap_cards() returns integer
language plpgsql set search_path = public as $$
declare
  made integer;
begin
  with fresh as (
    insert into decisions (key, kind, directive_id, seat, question, options, tainted, created_at)
    select 'gap:' || g.id, 'gap', g.directive_id, null, markos_gap_question(g.capability), '[]'::jsonb,
           g.tainted
             or coalesce(d.tainted, false)
             or exists (select 1 from tasks t where t.id = g.task_id and t.tainted),
           g.created_at
      from gaps g
      left join directives d on d.id = g.directive_id
     where markos_gap_live(g)
    on conflict (key) do nothing
    returning id
  ), listed as (
    insert into brief_email_waiting (decision_id, night_id, at)
    select id, null, now() from fresh
    on conflict (decision_id) do nothing
  )
  select count(*) into made from fresh;
  return made;
end $$;
revoke execute on function markos_ensure_gap_cards() from public;
grant execute on function markos_ensure_gap_cards() to service_role;

create or replace function markos_reconcile_gap_cards() returns void
language plpgsql set search_path = public as $$
begin
  update decisions c set state = 'withdrawn'
    from gaps g
   where c.kind = 'gap' and c.state in ('open', 'not_now') and c.key = 'gap:' || g.id
     and g.state = 'open' and not markos_gap_live(g);
  update decisions c set state = 'open'
    from gaps g
   where c.kind = 'gap' and c.state = 'withdrawn' and c.key = 'gap:' || g.id
     and markos_gap_live(g);
end $$;
revoke execute on function markos_reconcile_gap_cards() from public;
grant execute on function markos_reconcile_gap_cards() to service_role;

-- After both restores: as 20261221100050 wrote it, with the reconcile before the backfill.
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
  update decisions set state = 'open', answered_by = null, answered_at = null, answer = null
   where kind = 'gap' and state = 'answered'
     and key in (select 'gap:' || id from gaps where state = 'drafting');
  update gaps set state = 'open' where state = 'drafting';
  perform markos_reconcile_gap_cards();
  perform markos_ensure_gap_cards();
end $$;
revoke execute on function markos_restore_backfills() from public;
grant execute on function markos_restore_backfills() to service_role;

select markos_reconcile_gap_cards();
select markos_ensure_gap_cards();

-- 2.
create or replace function markos_waiting_decisions(p_before timestamptz, p_night uuid, p_limit int)
returns table (id uuid, question text, seat text, tainted boolean)
language plpgsql set search_path = public as $$
#variable_conflict use_column
begin
  -- Recorded for a send that never finished: dropped after an hour, so its items come again.
  delete from brief_email_waiting w
   where w.night_id is not null and w.at < now() - interval '1 hour'
     and not exists (select 1 from brief_email_sends s where s.night_id = w.night_id and s.status = 'sent');
  return query
  select d.id, d.question, d.seat, d.tainted
    from decisions d
   where d.kind in ('clarify', 'question', 'gap') and d.state = 'open' and d.created_at <= p_before
     and (p_night is null or d.night_id is distinct from p_night)
     and not exists (select 1 from brief_email_waiting w where w.decision_id = d.id)
   order by d.created_at, d.id
   limit least(greatest(coalesce(p_limit, 3), 0), 10);
end $$;
revoke execute on function markos_waiting_decisions(timestamptz, uuid, int) from public;
grant execute on function markos_waiting_decisions(timestamptz, uuid, int) to service_role;
