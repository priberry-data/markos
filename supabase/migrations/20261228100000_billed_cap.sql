-- Slice 4a-7: Decision 4, a nightly cap on AI keys that bill per call (F3).
--
-- Nullable: null means $5. An older backup's profiles row restores with it null, so the night
-- uses $5. The existing night_budget_usd (API-equivalent, $20 by default) stays as it is.

alter table profiles add column if not exists night_billed_usd numeric;
