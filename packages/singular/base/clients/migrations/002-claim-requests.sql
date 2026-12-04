-- A reserved key has status 0 until the first request records its answer.
alter table remembered add column tool text;
alter table remembered add column input_hash text;
