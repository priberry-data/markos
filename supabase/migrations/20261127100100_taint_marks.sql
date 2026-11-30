-- The tainted mark (Phase 0). Text that came from outside (a pasted customer
-- conversation) is marked where it lands, so code keeps it out of any AI call
-- that can read the founder's files or search the web.
alter table tasks add column if not exists tainted boolean not null default false;
alter table issues add column if not exists tainted boolean not null default false;
alter table team_messages add column if not exists tainted boolean not null default false;

update issues set tainted = true where origin = 'customer';
update tasks set tainted = true where origin = 'cx';

-- Once marked, always marked: a later QA upsert of the same title can't wash it off.
create or replace function keep_issue_taint() returns trigger language plpgsql as $$
begin
  new.tainted := coalesce(old.tainted, false) or coalesce(new.tainted, false);
  return new;
end $$;
revoke execute on function keep_issue_taint() from public;

drop trigger if exists issues_keep_taint on issues;
create trigger issues_keep_taint before update on issues
  for each row execute function keep_issue_taint();
