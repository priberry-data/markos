-- Slice 6b-4: the knowledge folder (gap I, D83).
--
-- products.notes_paths: folders of your notes (.md and .txt) the team reads and cites. MarkOS's
-- own code reads them (lib/engine/execs/notes-digest.ts) with repo-digest's rules: no secret files,
-- no links, nothing git ignores, and size limits. The notes go to your chosen AI with the seats'
-- facts as outside text; never into a web search, a call that opens files, Support, Community or Recruiter.
-- Idempotent. No seed.
alter table products add column if not exists notes_paths text[] not null default '{}';

-- Review 6b, decision 4: notes are outside text. A report that read them is marked on its way out,
-- like the Customer team's (lib/engine/execs/chief-of-staff.ts reportMarked): the brief it feeds
-- is marked and its hand-offs and moves are marked work. New column with a default (rule 26).
alter table exec_reports add column if not exists used_notes boolean not null default false;
