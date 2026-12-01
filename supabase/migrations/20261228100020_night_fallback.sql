-- Slice 4a-4: the night's fallback (F1).
--
-- When the Claude plan runs out at night and the founder turned the fallback on in Settings, the
-- night carries on with a model on this computer until 07:00. This column records that it did:
-- { at, model, reset_at }. Null on every other night, and on every night in an older backup
-- (a restore's COPY leaves it null). The switch itself is never in the database
-- (ai-policy.json on this computer, D20), so a restore can't turn it on.

alter table nights add column if not exists fallback jsonb;
