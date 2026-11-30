-- Founder authority only from the founder's click (Phase 0).
-- A task is 'founder' only when it comes from a directive the founder typed.
-- No default: every writer must say who asked for the task.
alter table tasks alter column origin drop default;

-- Room and meeting tasks that were stamped 'founder' by an agent lose that
-- authority while still open. Finished ones keep their history.
update tasks set origin = 'room'
  where origin = 'founder' and directive_id is null and status in ('queued', 'running');

-- New rows must follow the rule; old finished rows are left as they were.
alter table tasks add constraint tasks_founder_needs_directive
  check (origin <> 'founder' or directive_id is not null) not valid;
