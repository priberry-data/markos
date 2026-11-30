-- Slice 3b review fixes (data and upgrades).
--
-- 1. AI meetings are gone (3b-4). A meeting still scheduled can never run: it is cancelled, in
--    markos_retire_seats below, so boot and both restores cancel one an older backup brings
--    back. MarkOS doesn't touch the Mac Calendar any more; the README says how to delete its
--    calendar.
-- 2. "Waiting over a day" (3b-6) reads its items here, with the ones already listed left out in
--    the query itself, so 50 or 5,000 listed items never crowd out a new one.
-- 3. Gap cards: a new gap gets its own card (markos_gap_card, from recordGap). The backfill
--    (markos_ensure_gap_cards, run by this migration and after both restores) gives a card only
--    to an open gap whose ask still exists and isn't finished and whose task isn't done, and
--    counts the cards it makes as already listed in the morning email, so a restore doesn't fill
--    "Waiting over a day". Open cards the 3b-2 backfill made for finished asks are withdrawn.
-- 4. The retirements (3b-4, 3b-5) close open work for the two retired seats only (ea, coo), not
--    for any seat someone later sets to retired; a goal owned by either moves to the Chief of
--    Staff; each task closed gets a status event, as work.ts writes for every other move.
-- 5. Every function these steps add or change is granted to service_role explicitly.
-- 6. An index for reading AI calls by time (spend, the night's calls).

-- 2.
create or replace function markos_waiting_decisions(p_before timestamptz, p_night uuid, p_limit int)
returns table (id uuid, question text, seat text, tainted boolean)
language sql stable set search_path = public as $$
  select d.id, d.question, d.seat, d.tainted
    from decisions d
   where d.kind in ('clarify', 'question', 'gap') and d.state = 'open' and d.created_at <= p_before
     and (p_night is null or d.night_id is distinct from p_night)
     and not exists (select 1 from brief_email_waiting w where w.decision_id = d.id)
   order by d.created_at, d.id
   limit least(greatest(coalesce(p_limit, 3), 0), 10)
$$;
revoke execute on function markos_waiting_decisions(timestamptz, uuid, int) from public;
grant execute on function markos_waiting_decisions(timestamptz, uuid, int) to service_role;

-- 3. The card for one new gap (recordGap): idempotent, never reopens an answered card.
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
   where g.id = p_gap and g.state = 'open'
  on conflict (key) do nothing;
  get diagnostics made = row_count;
  return made;
end $$;
revoke execute on function markos_gap_card(uuid) from public;
grant execute on function markos_gap_card(uuid) to service_role;

-- The backfill: only gaps still worth a card, each counted as already emailed.
create or replace function markos_ensure_gap_cards() returns integer
language plpgsql set search_path = public as $$
declare
  made integer;
begin
  with fresh as (
    insert into decisions (key, kind, directive_id, seat, question, options, tainted, created_at)
    select 'gap:' || g.id, 'gap', g.directive_id, null, markos_gap_question(g.capability), '[]'::jsonb,
           g.tainted
             or d.tainted
             or exists (select 1 from tasks t where t.id = g.task_id and t.tainted),
           g.created_at
      from gaps g
      join directives d on d.id = g.directive_id
     where g.state = 'open'
       and d.status not in ('answered', 'declined', 'failed')
       and not exists (select 1 from tasks t where t.id = g.task_id and t.status = 'done')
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

update decisions c set state = 'withdrawn'
  from gaps g
 where c.kind = 'gap' and c.state in ('open', 'not_now') and c.key = 'gap:' || g.id
   and (g.directive_id is null
        or exists (select 1 from directives d where d.id = g.directive_id and d.status in ('answered', 'declined', 'failed'))
        or exists (select 1 from tasks t where t.id = g.task_id and t.status = 'done'));

-- markos_gap_question and the restore helper, granted explicitly (Docker needn't rely on defaults).
grant execute on function markos_gap_question(text) to service_role;
grant execute on function markos_restore_backfills() to service_role;

-- 4.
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
  update goals set owner = 'chief_of_staff' where owner in ('ea', 'coo');
  -- 1. AI meetings went with Myra's calendar seat.
  update meetings set status = 'cancelled' where status = 'scheduled';

  -- Open work for the retired seats can never run: it ends Couldn't do it, with the reason, and
  -- What happened records the move.
  with closing as (
    select t.id, t.exec, t.status, t.directive_id, t.night_id
      from tasks t
     where t.status in ('queued', 'running', 'waiting', 'in_review') and t.exec in ('ea', 'coo')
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

select markos_ensure_seats();
select markos_ensure_gap_cards();

-- 6.
create index if not exists idx_llm_calls_created on llm_calls(created_at);
