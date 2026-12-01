-- Slice 4b-1 (SLICE4-PLAN.md): leases and fencing; boot resumes instead of failing.
--
-- A task, an ask being routed and a night each hold a lease while they run: a token and a time it
-- runs out. The process that claimed the row renews it every minute. Every write made after the
-- claim is conditional on the token (the fence), so a run that wakes after losing its claim writes
-- nothing. A lease that ran out means the process stopped: the sweep (lib/company/leases.ts) puts
-- the work back, and a second server's live work is left alone.
--
-- Exactly once (D27): a row a task makes (a hand-off, a draft, a move) carries a source key, unique
-- where it is set, so a replay after a crash inserts nothing twice.
--
-- Restore and backups: every column is nullable (an older backup's COPY leaves it null, read as
-- "no lease" / "not set"). No status CHECK widens: `waiting` is already allowed on tasks, and
-- nights.trigger has no CHECK, so 'resume' needs none. wait_reason is a new column with its own
-- CHECK. markos_restore_backfills() (rule 9) clears every lease and sends running, in-review and
-- waiting tasks back to the queue, and fails every running night, so a restored backup can never
-- hold a live claim or start a resumed night. Every statement is idempotent at boot.

alter table tasks add column if not exists lease_token uuid;
alter table tasks add column if not exists lease_until timestamptz;
alter table tasks add column if not exists heartbeat_at timestamptz;
alter table tasks add column if not exists wait_reason text;
alter table tasks add column if not exists resume_after timestamptz;
alter table tasks add column if not exists source_key text;
alter table tasks drop constraint if exists tasks_wait_reason_check;
alter table tasks add constraint tasks_wait_reason_check
  check (wait_reason is null or wait_reason in ('plan_reset', 'night_cap', 'needs_plan', 'budget'));

alter table directives add column if not exists lease_token uuid;
alter table directives add column if not exists lease_until timestamptz;

alter table nights add column if not exists lease_token uuid;
alter table nights add column if not exists lease_until timestamptz;
alter table nights add column if not exists heartbeat_at timestamptz;
alter table nights add column if not exists resumed_from uuid references nights(id) on delete set null;

alter table content_items add column if not exists source_key text;
alter table pipeline add column if not exists source_key text;

-- Unique where set (NULLs are distinct), so PostgREST's on_conflict=source_key can name it. A
-- partial index (where source_key is not null) can't be named by on_conflict.
create unique index if not exists tasks_source_key_key on tasks(source_key);
create unique index if not exists content_items_source_key_key on content_items(source_key);
-- The pipeline already de-duplicates on (product_id, name), which its upsert names; a second
-- unique index would turn a replay into an error there, so this one only finds the rows.
create index if not exists idx_pipeline_source_key on pipeline(source_key) where source_key is not null;

create index if not exists idx_tasks_lease on tasks(lease_until) where status in ('running', 'in_review');
create index if not exists idx_tasks_waiting on tasks(resume_after) where status = 'waiting';
create index if not exists idx_directives_routing on directives(lease_until) where status = 'routing';

-- One night at a time, as before (the advisory lock), now with a lease. A running night whose
-- lease ran out (or that has none: a night from before 4b) was cut off: it is marked failed
-- ("Interrupted") first. A live one is returned with created false. 'resume' starts the night
-- that picks up an interrupted one (resumed_from).
create or replace function markos_start_night(p_trigger text, p_now timestamptz, p_resumed_from uuid)
returns jsonb
language plpgsql set search_path = public as $$
declare
  existing uuid;
  made uuid;
  token uuid := uuid_generate_v4();
begin
  if p_trigger is null or p_trigger not in ('schedule', 'manual', 'resume') then
    raise exception 'A night shift starts on the schedule, by hand, or to pick up one that was cut off.' using errcode = '22023';
  end if;
  if p_now is null then p_now := now(); end if;
  perform pg_advisory_xact_lock(hashtext('markos_start_night'));
  update nights set status = 'failed', finished_at = p_now,
         error_message = 'Interrupted — MarkOS stopped during the night shift.',
         lease_token = null, lease_until = null
   where status = 'running' and (lease_until is null or lease_until < p_now);
  select id into existing from nights where status = 'running' order by started_at desc nulls last limit 1;
  if existing is not null then
    return jsonb_build_object('id', existing, 'created', false);
  end if;
  insert into nights (trigger, lease_token, lease_until, heartbeat_at, resumed_from)
    values (p_trigger, token, p_now + interval '5 minutes', p_now, p_resumed_from) returning id into made;
  return jsonb_build_object('id', made, 'created', true, 'token', token);
end $$;
revoke execute on function markos_start_night(text, timestamptz, uuid) from public;
grant execute on function markos_start_night(text, timestamptz, uuid) to service_role;

-- The older one-argument form stays (and keeps its own checks), so nothing that calls it breaks.
create or replace function markos_start_night(p_trigger text) returns jsonb
language plpgsql set search_path = public as $$
begin
  if p_trigger is null or p_trigger not in ('schedule', 'manual') then
    raise exception 'A night shift starts on the schedule or by hand.' using errcode = '22023';
  end if;
  return markos_start_night(p_trigger, now(), null::uuid);
end $$;
revoke execute on function markos_start_night(text) from public;
grant execute on function markos_start_night(text) to service_role;

-- After both restores: as 20261228100100_routines.sql wrote it (the latest body), plus rule 9.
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
end $$;
revoke execute on function markos_restore_backfills() from public;
grant execute on function markos_restore_backfills() to service_role;
