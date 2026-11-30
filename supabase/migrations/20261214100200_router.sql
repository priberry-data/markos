-- Slice 3a-3: one router.
--
-- An ask (a directive) now says who asked (origin), which thread it belongs to, which parts of
-- it were pasted, what MarkOS answered from its own records, and the one-line-per-part outcome
-- once its work is finished. Every directive so far was typed or clicked by the founder, so
-- they are all stamped 'founder'; a new row without an origin is refused (every writer says who
-- asked, as tasks do since 20261127100000_task_authority.sql). A restore loads rows with
-- triggers paused, so markos_after_restore stamps an older backup's directives the same way.

alter table directives add column if not exists thread_id uuid references directives(id) on delete cascade;
alter table directives add column if not exists answer text;
alter table directives add column if not exists outcome text;
-- The call band shown in the Ask bar when it was sent (3a-5).
alter table directives add column if not exists price jsonb;
alter table directives add column if not exists origin text check (origin in ('founder', 'decision', 'routine'));
-- The decision it answered (3a-4 adds the foreign key once the decisions table exists).
alter table directives add column if not exists decision_id uuid;
-- Character ranges of the text that were pasted: [{"start":0,"end":120}]. Any range marks the ask.
alter table directives add column if not exists pasted jsonb not null default '[]';
alter table directives add column if not exists tainted boolean not null default false;

update directives set origin = 'founder' where origin is null;

alter table directives drop constraint if exists directives_status_check;
alter table directives add constraint directives_status_check check (status in (
  'routing', 'routed', 'needs_clarity', 'clarified', 'declined', 'unowned', 'answered', 'failed'
));

create index if not exists idx_directives_thread on directives(thread_id, created_at) where thread_id is not null;

create or replace function directives_need_origin() returns trigger language plpgsql as $$
begin
  if new.origin is null then
    raise exception 'An ask needs an origin: who asked for it.' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function directives_need_origin() from public;

drop trigger if exists directives_need_origin on directives;
create trigger directives_need_origin before insert on directives
  for each row execute function directives_need_origin();

-- Every backfill an older backup lacks, re-run after a restore (see 20261214100000_seats.sql).
create or replace function markos_restore_backfills() returns void
language plpgsql set search_path = public as $$
begin
  perform markos_ensure_seats();
  -- An older backup's marked tasks were all marked for a customer's words.
  update tasks set taint_kind = 'customer' where tainted and taint_kind is null;
  -- An older backup's asks were all typed or clicked by the founder.
  update directives set origin = 'founder' where origin is null;
end $$;
revoke execute on function markos_restore_backfills() from public;
