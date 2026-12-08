-- Saved programs: a small program for the sandbox, saved at runtime (by an agent, or in Settings) with no file in the
-- repo, run on a schedule or when its webhook address is called. It runs as the person who saved it, under the pass
-- it was saved through (as that pass is now). Its runs are jobs here (plugin 'triggers', trigger its id), each a
-- background run of the Agent connection, so the clock, the queue and the retries are the triggers'.
create table saved (
  id text primary key,
  title text not null,
  kind text not null check (kind in ('schedule', 'webhook')),
  -- The schedule's five fields, or the webhook's signature (JSON).
  spec text not null,
  -- The schedule's time zone; none: the business's.
  time_zone text,
  code text not null,
  -- Whose it is: it runs as them, under the pass they saved it through (none: their own reach, in their browser).
  member text not null,
  link text,
  scope jsonb not null,
  pass_name text,
  -- 'paused' by a person; 'stopped' after its last run failed for good, or its pass or person is gone.
  state text not null default 'on' check (state in ('on', 'paused', 'stopped')),
  stopped_why text,
  made_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  last_at timestamptz,
  last_ok boolean,
  last_note text
);
create index saved_member on saved (member);
