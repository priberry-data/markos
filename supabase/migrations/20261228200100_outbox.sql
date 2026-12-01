-- Slice 4b-3 (SLICE4-PLAN.md, F6): the outbox ledger.
--
-- A record of every post and email MarkOS sends, written inside the claims that already exist
-- (a post's claim_post, each send route's claim, the morning email's row). It is never a queue:
-- nothing reads it to send anything, and nothing is ever sent again because of it. A row still
-- `claimed` after 10 minutes means MarkOS stopped (or the network did) between the claim and the
-- answer: it becomes `unsure`, with one Needs-you item asking you to check before sending again.
--
-- `detail` names the platform or "your own address", never a person's address or the words.
--
-- Restore and backups: a new table (an older backup has no rows for it). restore-hold.sql turns
-- every `claimed` row into `unsure` (rule 11), so a restored claim never looks like one in flight.
-- Every statement is idempotent at boot.

create table if not exists outbox (
  key text primary key,
  kind text not null,
  item_id uuid,
  state text not null,
  claimed_at timestamptz not null,
  settled_at timestamptz,
  detail text
);
alter table outbox drop constraint if exists outbox_kind_check;
alter table outbox add constraint outbox_kind_check
  check (kind in ('post', 'email_outreach', 'email_customer', 'email_pipeline', 'email_brief', 'email_confirm'));
alter table outbox drop constraint if exists outbox_state_check;
alter table outbox add constraint outbox_state_check
  check (state in ('claimed', 'sent', 'unsure', 'failed'));
create index if not exists idx_outbox_claimed on outbox(claimed_at) where state = 'claimed';

alter table outbox enable row level security;
revoke all on outbox from anon, authenticated;
grant all on outbox to service_role;

-- A post's claim writes its outbox row in the same statement (one transaction): a post is never
-- `posting` without its record. The key is the post and its approval, so a post approved again
-- after a failure gets a new row.
create or replace function claim_post(p_id uuid, p_now timestamptz, p_due boolean default true)
returns setof content_items
language plpgsql as $$
declare
  claimed content_items%rowtype;
begin
  if company_hold(p_now) is not null then return; end if;
  update content_items c set status = 'posting', updated_at = p_now
    where c.id = p_id
      and (case when p_due then post_is_claimable(c, p_now) else post_now_allowed(c, p_now) end)
    returning c.* into claimed;
  if not found then return; end if;
  insert into outbox (key, kind, item_id, state, claimed_at, detail)
    values ('post:' || claimed.id || ':' || coalesce(to_char(claimed.approved_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'), 'none'),
            'post', claimed.id, 'claimed', p_now, claimed.platform)
    on conflict (key) do update set state = 'claimed', claimed_at = excluded.claimed_at, settled_at = null
      where outbox.state <> 'sent';
  return next claimed;
end $$;
revoke execute on function claim_post(uuid, timestamptz, boolean) from public;
grant execute on function claim_post(uuid, timestamptz, boolean) to service_role;
