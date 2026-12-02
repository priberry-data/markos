-- Slice 6a-5: the scorecard (D84; SLICE5 D53).
--
-- For a product with its database connected, Analytics drafts up to 5 numbers to watch each week
-- in one AI call (lib/company/scorecard.ts draftScorecard, in the night's Data step). They wait as
-- one card in Needs you; nothing reruns until you click Approve (approved_at). Each night code
-- reruns each approved row's read-only SQL through lib/engine/execs/data.ts (checkQuery and its
-- READ ONLY transaction) at 0 AI calls, and keeps the last value here. A value past its watch-out
-- line shows on the Monday page. No (declined_at) keeps the drafts out of sight and stops a new
-- draft for that product.
--
-- kind 'connector' rows (a metric from a connected service, no SQL) are used from 6b-3.
-- No seed. New table, so a backup from before 6a restores with it empty (rule 27).
create table if not exists scorecard_rows (
  id uuid primary key default uuid_generate_v4(),
  product_id uuid not null references products(id) on delete cascade,
  kind text not null default 'sql' check (kind in ('sql', 'connector')),
  label text not null check (char_length(label) between 1 and 80),
  -- One read-only statement (checked by code before it is saved; this is a second lock).
  sql text,
  -- A connector row's metric (6b-3).
  metric text,
  owner text not null references seats(key),
  weekly_target numeric,
  watch_out numeric,
  approved_at timestamptz,
  declined_at timestamptz,
  -- The night's last rerun: its value, when, and what went wrong (no AI call made any of these).
  last_value numeric,
  last_run_at timestamptz,
  last_error text,
  created_at timestamptz not null,
  constraint scorecard_rows_shape check (
    (kind = 'sql' and sql is not null and sql ~* '^\s*(select|with)\s' and sql !~ ';\s*\S')
    or (kind = 'connector' and metric is not null and sql is null)
  )
);
create index if not exists idx_scorecard_product on scorecard_rows(product_id);

alter table scorecard_rows enable row level security;
revoke all on scorecard_rows from anon, authenticated;
grant all on scorecard_rows to service_role;
