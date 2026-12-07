-- A service added at runtime, with no file in the repo: a tool server or a described API, and the name of the
-- accounts its calls are signed with (each a record in Accounts, for everyone or one member, labelled when several).
create table services (
  -- The service's name: its tools are services.<name>_<tool>, its accounts are named the same.
  name text primary key,
  title text not null,
  -- The catalog entry it came from, or '' for one added by its address.
  catalog text not null default '',
  -- 'server': a tool server's address. 'api': an API description (an address), or a catalog entry's own.
  way text not null check (way in ('server', 'api')),
  address text not null,
  api text,
  -- What each tool does, when someone set it: { "<tool>": "View" }.
  labels jsonb not null default '{}',
  -- The tools it gave last time, so they are there while the service does not answer: { base, tools }.
  tools jsonb,
  listed_at timestamptz,
  problem text,
  made_by text not null,
  made_at timestamptz not null default now()
);
