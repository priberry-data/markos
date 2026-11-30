-- Slice 2 review fixes.
--
-- 1. Asks carry the customer mark too. An ask that repeats text marked as a customer's (an
--    Approve or Edit on a brief decision that echoes a pasted conversation) is marked, and so is
--    every task it becomes: those tasks get no files, no web search and no private context.
--    Once marked, always marked.
alter table directives add column if not exists tainted boolean not null default false;

create or replace function keep_directive_taint() returns trigger language plpgsql as $$
begin
  new.tainted := coalesce(old.tainted, false) or coalesce(new.tainted, false);
  return new;
end $$;
revoke execute on function keep_directive_taint() from public;

drop trigger if exists directives_keep_taint on directives;
create trigger directives_keep_taint before update on directives
  for each row execute function keep_directive_taint();

-- 2. The morning email's confirm links, counted and claimed in one step. Two Send clicks at once
--    can't both pass the 3-a-day count: the count, the retiring of older links and the insert run
--    under one lock. Times come from the app's clock (p_now), never SQL now().
create or replace function brief_email_add_link(p_hash text, p_address text, p_now timestamptz, p_expires timestamptz, p_max int)
returns boolean language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('markos.brief_email_tokens'));
  if (select count(*) from brief_email_tokens where created_at >= p_now - interval '24 hours') >= p_max then
    return false;
  end if;
  update brief_email_tokens set used_at = p_now where used_at is null;
  insert into brief_email_tokens (token_hash, address, created_at, expires_at)
    values (p_hash, p_address, p_now, p_expires);
  return true;
end $$;
revoke execute on function brief_email_add_link(text, text, timestamptz, timestamptz, int) from public;
grant execute on function brief_email_add_link(text, text, timestamptz, timestamptz, int) to service_role;

--    A wrong try is counted in the database, so tries made at the same moment all count.
create or replace function brief_email_wrong_try(p_id uuid) returns int
language sql set search_path = public as $$
  update brief_email_tokens set failed_attempts = failed_attempts + 1 where id = p_id returning failed_attempts;
$$;
revoke execute on function brief_email_wrong_try(uuid) from public;
grant execute on function brief_email_wrong_try(uuid) to service_role;
