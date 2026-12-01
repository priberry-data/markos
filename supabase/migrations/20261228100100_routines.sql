-- Slice 4a-5: your own recurring jobs (gap G, F2, F9).
--
-- A routine is made only by the founder's click on a finished ask ("Repeat this"): every night,
-- every <weekday>, or every month on day 1-28. It runs only inside the night shift, has no
-- founder authority (its tasks are origin 'routine': they can't hand work on and count against
-- the work limit), and can't be made from marked (pasted or customer) text, so there is no
-- tainted column. At most 10 are active (lib/company/routines.ts, the only writer of both tables).
--
-- routine_runs has one row per routine per period ('2026-12-14' | '2026-W51' | '2026-12'), ever:
-- the primary key is what makes two nights in one period one run.
--
-- Restore and backups: nothing is seeded, so the Docker load needs no new delete, and an older
-- backup simply leaves both tables empty. A restored routine comes back held (F9) until the
-- founder resumes it: markos_restore_backfills() below, run by markos_after_restore on both
-- restore paths, never at boot.

create table if not exists routines (
  id uuid primary key default uuid_generate_v4(),
  name text not null,
  ask text not null,
  seat text not null references seats(key),
  product_id uuid references products(id) on delete cascade,
  cadence text not null check (cadence in ('daily', 'weekly', 'monthly')),
  weekday smallint check (weekday between 0 and 6),
  monthday smallint check (monthday between 1 and 28),
  thread_id uuid references directives(id) on delete set null,
  source_directive_id uuid references directives(id) on delete set null,
  created_at timestamptz not null,
  paused_at timestamptz,
  held_reason text check (held_reason in ('restored')),
  deleted_at timestamptz
);

create table if not exists routine_runs (
  routine_id uuid not null references routines(id) on delete cascade,
  period text not null,
  night_id uuid references nights(id) on delete set null,
  directive_id uuid references directives(id) on delete set null,
  at timestamptz not null,
  primary key (routine_id, period)
);

create index if not exists idx_routines_source on routines(source_directive_id) where deleted_at is null;

-- Service role only, like every table (20261126000000_service_role_only.sql).
alter table routines enable row level security;
revoke all on routines from anon, authenticated;
grant all on routines to service_role;
alter table routine_runs enable row level security;
revoke all on routine_runs from anon, authenticated;
grant all on routine_runs to service_role;

-- After both restores: as 20261221100400_gap_live.sql wrote it, plus routines held (F9).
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
end $$;
revoke execute on function markos_restore_backfills() from public;
grant execute on function markos_restore_backfills() to service_role;
