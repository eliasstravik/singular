-- How many times a background run was started: one that was running when Singular stopped is picked up again, at most
-- three times, so a run that stops Singular cannot keep it from starting.
alter table runs add column starts int not null default 0;
