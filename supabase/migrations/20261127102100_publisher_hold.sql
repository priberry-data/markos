-- The publisher's hold (Phase 0, design A6.2): every approval expires 7 days after the
-- founder's click, nothing posts more than 12 hours past its send time without a fresh click,
-- and nothing posts while sends are held (Pause, Away, or a held_reason on the row). All of
-- it lives in the claim, not in a flag the publisher could forget to read.

alter table content_items add column if not exists approved_at timestamptz;

-- When the founder's approval happened. Stamped here, so every writer that approves (the
-- items engine, the batch button) gets it without knowing. Rows approved before this
-- migration keep null: they can't be claimed and the sweep expires them.
create or replace function content_items_stamp_approval() returns trigger
language plpgsql as $$
begin
  if new.status in ('approved', 'posting') then
    if tg_op = 'INSERT' then
      if new.status = 'approved' then new.approved_at := coalesce(new.approved_at, now()); end if;
    elsif new.status = 'approved' and old.status not in ('approved', 'posting') then
      -- A fresh approval. An approved_at written in this same update is kept; one carried
      -- over from an earlier life of the row is not.
      new.approved_at := case when new.approved_at is distinct from old.approved_at
        then coalesce(new.approved_at, now()) else now() end;
    end if;
    -- posting -> approved (a failed post) keeps the original approval time.
  else
    new.approved_at := null;
    new.held_reason := null;
  end if;
  return new;
end $$;
revoke execute on function content_items_stamp_approval() from public;

drop trigger if exists content_items_stamp_approval on content_items;
create trigger content_items_stamp_approval before insert or update of status, approved_at, held_reason
  on content_items for each row execute function content_items_stamp_approval();

-- Whether an approved row may go out at p_now (shared by the claim and the sweep).
create or replace function post_is_claimable(c content_items, p_now timestamptz) returns boolean
language sql stable as $$
  select c.status = 'approved'
    and c.published_at is null
    and c.held_reason is null
    and c.approved_at is not null
    and c.approved_at > p_now - interval '7 days'
    and c.scheduled_at is not null
    and c.scheduled_at <= p_now
    -- 12 hours past the send time, unless the click itself came after the send time
    and greatest(c.scheduled_at, c.approved_at) >= p_now - interval '12 hours'
$$;
revoke execute on function post_is_claimable(content_items, timestamptz) from public;

-- Claim one post for sending: approved -> posting, only if every rule still holds now.
create or replace function claim_due_post(p_id uuid, p_now timestamptz) returns boolean
language plpgsql as $$
declare n int;
begin
  if company_hold(p_now) is not null then return false; end if;
  update content_items c set status = 'posting', updated_at = p_now
    where c.id = p_id and post_is_claimable(c, p_now);
  get diagnostics n = row_count;
  return n > 0;
end $$;
revoke execute on function claim_due_post(uuid, timestamptz) from public;
grant execute on function claim_due_post(uuid, timestamptz) to service_role;

-- Approvals that can never go out now (7 days old, more than 12 hours late, or from before
-- approvals were dated) go back to draft, marked, for the founder to approve again or drop.
-- edited = true keeps a re-run from superseding them. Held rows expire too: Release never
-- refreshes an approval.
create or replace function expire_stale_approvals(p_now timestamptz)
returns table (id uuid, product_id uuid, title text)
language sql as $$
  update content_items c
    set status = 'draft', rejected_reason = 'Expired without posting', edited = true, updated_at = p_now
    where c.status = 'approved'
      and (c.approved_at is null
        or c.approved_at <= p_now - interval '7 days'
        or (c.scheduled_at is not null and greatest(c.scheduled_at, c.approved_at) < p_now - interval '12 hours'))
    returning c.id, c.product_id, c.title
$$;
revoke execute on function expire_stale_approvals(timestamptz) from public;
grant execute on function expire_stale_approvals(timestamptz) to service_role;

-- A restored backup: every approved send waits for the founder's Release.
create or replace function hold_restored() returns int
language plpgsql as $$
declare n int;
begin
  update content_items set held_reason = 'restored' where status = 'approved';
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function hold_restored() from public;
grant execute on function hold_restored() to service_role;
