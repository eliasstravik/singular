-- Who started a job, when a person did (a run by hand, or an event from their action): the job runs as them. A job a
-- schedule, a webhook or an event outside anyone's action starts has none, and runs as the trigger's maker.
alter table jobs add column started_by jsonb;
-- Who the last run ran as, for the trigger's line on Details.
alter table triggers add column last_by jsonb;
