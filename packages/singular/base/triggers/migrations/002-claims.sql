-- Which box runs a job, and when it last said so: several boxes on one database never run the same job at once,
-- and a job whose box stopped saying so (it stopped or crashed) is taken up again by another.
alter table jobs add column claimed_by text;
alter table jobs add column claimed_at timestamptz;
