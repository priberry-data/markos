-- Review 6b round 2: one message can't stop the inbox reader.
--
-- support_inbox_state.stuck_uid / stuck_tries: the UID the last reads couldn't keep, and how many
-- reads tried. The reader keeps messages in UID order and saves its place after each one, so the
-- message it couldn't keep is always the next one: after 3 reads it is set aside with why (a
-- support_messages row in code's words only) and the place moves past it
-- (lib/company/support/imap.ts). New columns, nullable or with a default (rule 26). Idempotent.
alter table support_inbox_state add column if not exists stuck_uid bigint;
alter table support_inbox_state add column if not exists stuck_tries int not null default 0;
