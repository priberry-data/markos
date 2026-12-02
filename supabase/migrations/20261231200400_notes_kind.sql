-- Review 6b round 2, the founder's decision: notes are outside text, so they inform but must not
-- steer, and the founder's own words stay the founder's.
--
-- 1. tasks.taint_kind gains 'notes': a child, hand-off or move made from a run that read your
--    notes folder is marked with its own kind ("informed by your notes folder"), never as text you
--    pasted. Widened the 4b way (drop constraint if exists, then add). This departs from rule 26,
--    which lists the only CHECKs Slice 6 widens: see departures-6b.md (round 2, finding 2).
-- 2. tasks.used_notes: a task that read your notes and stays unmarked (a root you asked for keeps
--    its words, its hand-offs and its open questions) carries this light label. New column with a
--    default (rule 26).
-- Idempotent.
alter table tasks drop constraint if exists tasks_taint_kind_check;
alter table tasks add constraint tasks_taint_kind_check check (taint_kind in ('customer', 'pasted', 'notes'));
alter table tasks add column if not exists used_notes boolean not null default false;
