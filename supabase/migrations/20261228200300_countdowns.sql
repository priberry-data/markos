-- Slice 4b-5 (SLICE4-PLAN.md, D7, F4): countdowns you can see.
--
-- An open clarify, question or gap decision is withdrawn after 7 days unanswered, but only after
-- the founder saw its countdown: a chip on its card from day 4 ("Withdraws Fri 18 Dec · Keep it"),
-- stamped `countdown_shown_at` by the visit that showed it (POST /api/presence), then a later
-- visit, then a full night (not Paused or Away). Nothing is ever applied by itself: a withdrawal
-- only takes the question away, and the ask says "You didn't answer in 7 days".
--
--   withdraw_at          when it is withdrawn (created_at + 7 days; 3 days from now for the
--                        lowest-ranked ones past 9 open; Keep it moves it 7 days on).
--   countdown_shown_at   when a visit first showed its chip; Keep it clears it.
--   kept_at              when Keep it was clicked (it shows once per decision).
--
-- Brief decisions keep D14 (withdrawn each night, no countdown) and health cards have none.
--
-- Restore and backups: every new column is nullable. A backup from before this step loads with
-- withdraw_at null, and markos_restore_backfills() gives each open one a real countdown, as this
-- migration does for decisions already open at upgrade: never less than 3 days from now, so the
-- chip shows for at least 3 days before anything is withdrawn. Every statement is idempotent.

alter table decisions add column if not exists withdraw_at timestamptz;
alter table decisions add column if not exists countdown_shown_at timestamptz;
alter table decisions add column if not exists kept_at timestamptz;

-- A new clarify, question or gap decision gets its 7 days when it is written, whichever path
-- writes it (TypeScript or SQL, like markos_ensure_gap_cards).
create or replace function markos_decision_countdown() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.withdraw_at is null and new.kind in ('clarify', 'question', 'gap') then
    new.withdraw_at := new.created_at + interval '7 days';
  end if;
  return new;
end $$;
drop trigger if exists decisions_countdown on decisions;
create trigger decisions_countdown before insert on decisions
  for each row execute function markos_decision_countdown();

-- Open decisions with no countdown (already open at upgrade, or from an older backup): 7 days from
-- when they were made, but never less than 3 days from now.
create or replace function markos_backfill_countdowns() returns int
language plpgsql set search_path = public as $$
declare n int;
begin
  update decisions set withdraw_at = greatest(created_at + interval '7 days', now() + interval '3 days')
   where withdraw_at is null and kind in ('clarify', 'question', 'gap') and state in ('open', 'not_now');
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function markos_backfill_countdowns() from public;
grant execute on function markos_backfill_countdowns() to service_role;

select markos_backfill_countdowns();

-- After both restores: as 20261228200000_leases.sql wrote it (the latest body), plus countdowns.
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
  -- A restored routine waits until you resume it (F9), like approved posts after a restore.
  update routines set held_reason = 'restored'
   where held_reason is null and paused_at is null and deleted_at is null;
  -- Rule 9 (Slice 4b-1): no lease survives a restore. Work that was running, in its clean-up step
  -- or waiting goes back to the queue with no lease; a night that was running is failed, so no
  -- resumed night ever starts from a restored row.
  update tasks set status = 'queued', lease_token = null, lease_until = null, heartbeat_at = null,
         wait_reason = null, resume_after = null, started_at = null
   where status in ('running', 'in_review', 'waiting');
  update tasks set lease_token = null, lease_until = null where lease_token is not null or lease_until is not null;
  update directives set lease_token = null, lease_until = null where lease_token is not null or lease_until is not null;
  update nights set status = 'failed', error_message = 'Restored from a backup', finished_at = coalesce(finished_at, now()),
         lease_token = null, lease_until = null
   where status = 'running';
  update nights set lease_token = null, lease_until = null where lease_token is not null or lease_until is not null;
  -- Slice 4b-5: every open question gets a real countdown (the loads ran with triggers paused, and
  -- an older backup has no withdraw_at at all). A countdown a backup says was seen must be seen
  -- again on this computer before anything is withdrawn.
  update decisions set countdown_shown_at = null where countdown_shown_at is not null and state in ('open', 'not_now');
  update decisions set withdraw_at = now() + interval '3 days'
   where withdraw_at is not null and withdraw_at < now() + interval '3 days' and state in ('open', 'not_now');
  perform markos_backfill_countdowns();
end $$;
revoke execute on function markos_restore_backfills() from public;
grant execute on function markos_restore_backfills() to service_role;
