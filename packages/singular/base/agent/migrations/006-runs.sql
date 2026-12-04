-- A program run in the background: its code, who runs it through which link, each tool call's answer so far (so it
-- picks up after a restart without calling a tool twice), and how it ended.
create table runs (
  id text primary key,
  member text not null,
  link text,
  scope jsonb not null,
  code text not null,
  state text not null default 'running',
  answer jsonb,
  error jsonb,
  logs jsonb,
  calls jsonb not null default '[]'::jsonb,
  made_at timestamptz not null default now(),
  ended_at timestamptz
);
create index runs_member on runs (member, made_at);
