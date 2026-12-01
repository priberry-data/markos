-- Slice 5a-4 (D42): S on Review hides a draft until tomorrow morning. Snoozing moves no status
-- and no updated_at, so the version on screen (and its check) stays the same.
alter table content_items add column if not exists snoozed_until timestamptz;
alter table outreach_targets add column if not exists snoozed_until timestamptz;
