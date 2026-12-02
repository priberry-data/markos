-- Slice 6a review: the scorecard's "drafted, nothing usable" marker.
--
-- When none of a draft's queries is usable, lib/company/scorecard.ts draftScorecard saves one row of
-- kind 'none' for the product, so no new draft (and no AI call) is made each night. It has no SQL
-- and no metric, and it is never shown, approved or rerun. A new file, not an edit of
-- 20261231100100_scorecard.sql, so a database that already ran that one gets it too.
-- Idempotent: each check is dropped if it exists, then added again.
alter table scorecard_rows drop constraint if exists scorecard_rows_kind_check;
alter table scorecard_rows add constraint scorecard_rows_kind_check check (kind in ('sql', 'connector', 'none'));

alter table scorecard_rows drop constraint if exists scorecard_rows_shape;
alter table scorecard_rows add constraint scorecard_rows_shape check (
  (kind = 'sql' and sql is not null and sql ~* '^\s*(select|with)\s' and sql !~ ';\s*\S')
  or (kind = 'connector' and metric is not null and sql is null)
  or (kind = 'none' and sql is null and metric is null)
);
