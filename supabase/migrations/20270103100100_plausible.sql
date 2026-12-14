-- Slice 7c-3 (D108): Plausible read, as a code connector beside GitHub and Stripe (6b-3).
--
-- 1. connector_snapshots.source gains 'plausible' (A60: it is a CHECK, so it widens here; SLICE7
--    restore rule 33). `numbers` holds Plausible's five numbers for 7 and 30 days only
--    (lib/company/connectors/plausible.ts plausibleNumbers). `titles` holds its top sources for
--    your eyes only, in Analytics' room labelled "from Plausible"; no seat's facts or prompt ever
--    reads that column, and it is marked text (lib/company/marked-text.ts). The key is never here:
--    it lives in outside-keys.json on this computer (6b-0).
-- 2. scorecard_rows.metric gains the Plausible numbers a connector row can watch.
-- No new table and no new column, so a 7c-2 backup restores into this as it is. A backup taken
-- after this restores onto an older install only after this migration has run (as every slice).
-- Every statement is idempotent.

alter table connector_snapshots drop constraint if exists connector_snapshots_source_check;
alter table connector_snapshots add constraint connector_snapshots_source_check
  check (source in ('github', 'stripe', 'plausible'));

alter table scorecard_rows drop constraint if exists scorecard_rows_metric_check;
alter table scorecard_rows add constraint scorecard_rows_metric_check check (
  metric is null
  or metric ~ '^(github_(open_issues|open_prs|issues_opened_7d|issues_closed_7d|prs_merged_7d|checks_failed)|stripe_(active|new_30d|cancelled_30d|churn_pct)|stripe_mrr_[a-z]{3}|plausible_(visitors|visits|pageviews|bounce_rate|visit_duration)_(7d|30d))$'
);
