-- A plugin's program run kept by its id (ctx.sandbox): which program with which input, and how it ended.
create table program_runs (
  plugin text not null,
  id text not null,
  code_hash text not null,
  input_hash text not null,
  state text not null default 'running',
  answer jsonb,
  error jsonb,
  logs jsonb,
  claimed_at timestamptz,
  made_at timestamptz not null default now(),
  ended_at timestamptz,
  primary key (plugin, id)
);
-- Each call it made and its answer, in the order the program made them: taken up again, it makes none twice.
create table program_calls (
  plugin text not null,
  run text not null,
  n int not null,
  name text not null,
  args text not null,
  value jsonb,
  at timestamptz not null default now(),
  primary key (plugin, run, n)
);
