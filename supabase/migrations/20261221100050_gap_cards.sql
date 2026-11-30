-- Slice 3b-2: gap cards.
--
-- Each open gap (work nobody on the team can do yet) becomes a decision of kind 'gap' in Needs
-- you, keyed 'gap:<gap id>'. Its options are fixed by code (lib/company/gaps.ts gapOptions),
-- so a decision row holds no options here. A card from marked work (a customer's words or text
-- the founder pasted) is marked too: it never takes a one-click answer.
--
-- 1. A draft the Chief of Staff prepared for a gap ("Prepare it as a draft"): text only,
--    nothing is filed or sent. Nullable, so older backups load unchanged.
alter table gaps add column if not exists draft text;

-- 2. A card's question, from the gap's capability code (lib/company/gaps.ts unownedText says
--    the same: tests/company/gap-cards.test.ts checks every code).
create or replace function markos_gap_question(p_capability text) returns text
language sql immutable set search_path = public as $$
  select 'No one on the team can ' || case p_capability
    when 'write_code' then 'write and run code'
    when 'legal_filing' then 'file legal papers'
    when 'payments' then 'make payments'
    when 'other_access' then 'get the access this needs'
    when 'calendar' then 'book meetings'
    else replace(p_capability, '_', ' ')
  end || ' yet.'
$$;
revoke execute on function markos_gap_question(text) from public;

-- 3. One card per open gap: idempotent, and never reopens a card already answered (the key is
--    unique and an existing row is left alone). Called by recordGap, by this migration for the
--    gaps 3a recorded, and after both restore paths (markos_restore_backfills).
create or replace function markos_ensure_gap_cards() returns integer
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
   where g.state = 'open'
  on conflict (key) do nothing;
  get diagnostics made = row_count;
  return made;
end $$;
revoke execute on function markos_ensure_gap_cards() from public;
grant execute on function markos_ensure_gap_cards() to service_role;

select markos_ensure_gap_cards();

-- 4. After a restore: a draft that was being written when the backup was taken can't finish,
--    so its gap goes back to open and its card reopens (the same as the boot sweep,
--    lib/company/decisions.ts reopenStuckDrafts). Then every open gap has its card.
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
  perform markos_ensure_gap_cards();
end $$;
revoke execute on function markos_restore_backfills() from public;
