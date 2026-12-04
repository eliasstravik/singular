-- Every plugin's triggers as last loaded: what starts each, the code it runs (by its hash), and its maker's one yes.
create table triggers (
  plugin text not null,
  name text not null,
  title text not null,
  kind text not null check (kind in ('schedule', 'webhook', 'event')),
  spec text not null,
  does text not null,
  hash text not null,
  -- The yes: for which code, by whom, when. A new hash or a new maker needs a new yes.
  approved_hash text,
  approved_by text,
  approved_at timestamptz,
  -- The approval that asks for it, for which code and whom.
  asked text,
  asked_hash text,
  asked_for text,
  -- 'stopped' after a job failed for good; on again with its next yes, or triggers.start.
  state text not null default 'on' check (state in ('on', 'stopped')),
  stopped_why text,
  -- A webhook's signing secret: made here, or pasted from the sender.
  secret text,
  last_at timestamptz,
  last_ok boolean,
  last_note text,
  primary key (plugin, name)
);

-- The work list: one job per run. A job is a list of named steps; a finished step is not run again.
create table jobs (
  id text primary key,
  plugin text not null,
  trigger text not null,
  -- What made it: a schedule's minute, a webhook's own id. One job per slot.
  slot text,
  input jsonb not null default 'null',
  state text not null default 'ready' check (state in ('ready', 'running', 'waiting', 'done', 'failed')),
  run_at timestamptz not null default now(),
  tries integer not null default 0,
  error text,
  note text,
  made_at timestamptz not null default now(),
  done_at timestamptz
);
create unique index jobs_slot on jobs (plugin, trigger, slot) where slot is not null;
create index jobs_due on jobs (state, run_at);
create index jobs_trigger on jobs (plugin, trigger, made_at);

create table steps (
  job text not null references jobs (id) on delete cascade,
  name text not null,
  state text not null check (state in ('done', 'waiting')),
  result jsonb,
  at timestamptz not null default now(),
  primary key (job, name)
);
