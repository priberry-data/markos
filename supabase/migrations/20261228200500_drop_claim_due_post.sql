-- Review 4b, should-fix 5: claim_due_post is gone.
--
-- Nothing in MarkOS called it: the publisher claims through claim_post (lib/social/publish.ts),
-- which since 4b-3 also writes the post's outbox row. A call to claim_due_post went through
-- claim_post too, so it wrote a `claimed` outbox row that nothing ever settled.
--
-- Restore and backups: a function, not data. A backup holds no functions (the restore loads data
-- into the schema the migrations made), so an older backup restores the same. Idempotent at boot.

drop function if exists claim_due_post(uuid, timestamptz);
