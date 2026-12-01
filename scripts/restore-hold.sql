-- One of the last steps of every restore, inside its transaction (native-db.mjs restore,
-- restore-data.sh), just before markos_after_restore.
-- A backup can hold approved posts whose send time has passed: without this they would go out
-- as soon as MarkOS next runs with X or LinkedIn connected, on an approval given before the
-- backup. They come back as drafts for the founder to check and approve again. edited = true
-- keeps a re-run of the content agent from replacing them. pg_dump empties search_path, hence
-- public. below.
update public.content_items
   set status = 'draft', edited = true, updated_at = now(),
       rejected_reason = 'Restored from a backup: check it, then approve it again.'
 where status in ('approved', 'posting');

-- Rule 11 (Slice 4b-3): a send the backup shows as claimed may or may not have gone out. It is
-- unsure, never in flight, and never sent again by itself. (A backup from before the outbox
-- existed has no outbox table rows; the table is checked for so this runs on any schema.)
do $$ begin
  if to_regclass('public.outbox') is not null then
    update public.outbox set state = 'unsure', settled_at = coalesce(settled_at, now()) where state = 'claimed';
  end if;
end $$;
