-- Slice 6b-3: GitHub read and Stripe read, as code connectors (D80–D82).
--
-- 1. connector_snapshots: what MarkOS's own code read from a connected service, once a night (the
--    "Read connections" step, 0 AI calls) and on Refresh now. `numbers` holds counts and totals
--    only (lib/company/connectors/*.ts githubNumbers, stripeNumbers): no name, email, address,
--    title or body. `titles` holds open GitHub issue titles for your eyes only, in Engineering's
--    room labelled "from GitHub"; no seat's facts or prompt ever reads that column. `error` is
--    code's own words, never the service's.
-- 2. scorecard_rows.metric: a connector row watches one number from a fixed list.
-- Idempotent. No seed. New table, so an older backup restores with it empty (rule 27).
create table if not exists connector_snapshots (
  id uuid primary key default uuid_generate_v4(),
  product_id uuid not null references products(id) on delete cascade,
  source text not null check (source in ('github', 'stripe')),
  taken_at timestamptz not null,
  numbers jsonb,
  titles text[] not null default '{}',
  label text,
  error text
);
create index if not exists idx_connector_snapshots on connector_snapshots(product_id, source, taken_at desc);

alter table connector_snapshots enable row level security;
revoke all on connector_snapshots from anon, authenticated;
grant all on connector_snapshots to service_role;

alter table scorecard_rows drop constraint if exists scorecard_rows_metric_check;
alter table scorecard_rows add constraint scorecard_rows_metric_check check (
  metric is null
  or metric ~ '^(github_(open_issues|open_prs|issues_opened_7d|issues_closed_7d|prs_merged_7d|checks_failed)|stripe_(active|new_30d|cancelled_30d|churn_pct)|stripe_mrr_[a-z]{3})$'
);
