-- Slice 3a-2: tasks grow into the work item, seat runs, and the gaps ledger.
-- Follows "Restore and backups" in the Slice 3 plan: no new NOT NULL column without a default,
-- the status CHECK only widens (every value an older backup can hold is in it), and the one
-- backfill (taint_kind) is re-applied after every restore through markos_restore_backfills().

-- ── tasks: the work item ──────────────────────────────────────────────────────────────────────
alter table tasks add column if not exists parent_id uuid references tasks(id) on delete set null;
alter table tasks add column if not exists root_id uuid references tasks(id) on delete set null;
-- 1-5 plain checks for routed work (kept to that by code), recorded and shown, not graded.
alter table tasks add column if not exists checks jsonb not null default '[]';
alter table tasks add column if not exists goal_id uuid references goals(id) on delete set null;
-- Set when a web search really ran for this task (and inherited by its hand-offs).
alter table tasks add column if not exists web boolean not null default false;
-- Why a tainted task is marked: a customer's words, or text the founder pasted. Null when untainted.
alter table tasks add column if not exists taint_kind text check (taint_kind in ('customer', 'pasted'));
alter table tasks add column if not exists tier text check (tier in ('quick', 'standard', 'deep'));
-- What the item says about how it went (refused hand-offs, the clean-up), for the thread.
alter table tasks add column if not exists outcome text;
alter table tasks add column if not exists cannot_do_reason text
  check (cannot_do_reason in ('needs_access', 'write_code', 'policy', 'no_data', 'unowned', 'other'));
-- Not now on a founder to-do (replaces needs_you_marks' todo-* keys).
alter table tasks add column if not exists snoozed_until timestamptz;

update tasks set taint_kind = 'customer' where tainted and taint_kind is null;

-- The nine statuses. queued, running, done, failed and cancelled are every value a backup from
-- before this can hold. waiting and rejected are reserved (Slices 4 and 5): no Slice 3 code sets them.
alter table tasks drop constraint if exists tasks_status_check;
alter table tasks add constraint tasks_status_check
  check (status in ('queued', 'running', 'waiting', 'in_review', 'done', 'cannot_do', 'rejected', 'cancelled', 'failed'));

create index if not exists idx_tasks_root on tasks(root_id);

-- ── agent_runs: seat runs ─────────────────────────────────────────────────────────────────────
-- A seat run (run_type 'seat:<key>') may have no product: portfolio work, an ask with none.
alter table agent_runs alter column product_id drop not null;
alter table agent_runs add column if not exists seat text references seats(key);
alter table agent_runs add column if not exists task_id uuid references tasks(id) on delete set null;
alter table agent_runs add column if not exists night_id uuid references nights(id) on delete set null;
alter table agent_runs add column if not exists directive_id uuid references directives(id) on delete set null;
create index if not exists idx_agent_runs_task on agent_runs(task_id);
create index if not exists idx_agent_runs_directive on agent_runs(directive_id);

-- ── gaps: work nobody on the team can do ──────────────────────────────────────────────────────
-- Written when an item can't be done for want of a capability (write_code, access) and, from
-- 3a-3, when the router finds an unowned part. Slice 3b turns each open gap into a card.
create table if not exists gaps (
  id uuid primary key default uuid_generate_v4(),
  directive_id uuid references directives(id) on delete set null,
  task_id uuid references tasks(id) on delete set null,
  capability text not null,
  why text not null,
  state text not null default 'open' check (state in ('open', 'owned_by_founder', 'drafting', 'declined')),
  created_at timestamptz not null
);
create index if not exists idx_gaps_directive on gaps(directive_id);

alter table gaps enable row level security;
revoke all on gaps from anon, authenticated;
grant all on gaps to service_role;

-- ── restores ──────────────────────────────────────────────────────────────────────────────────
create or replace function markos_restore_backfills() returns void
language plpgsql set search_path = public as $$
begin
  perform markos_ensure_seats();
  -- An older backup's marked tasks were all marked for a customer's words.
  update tasks set taint_kind = 'customer' where tainted and taint_kind is null;
end $$;
revoke execute on function markos_restore_backfills() from public;
