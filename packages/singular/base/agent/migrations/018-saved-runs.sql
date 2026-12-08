-- A saved program's run (base Triggers runs it on its schedule or webhook): which program, and what it was given.
-- Triggers drives it (its clock and retries), so the background runs' own pick-up leaves it alone.
alter table runs add column saved text;
alter table runs add column input jsonb;
