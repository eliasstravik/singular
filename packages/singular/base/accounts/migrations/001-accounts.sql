-- A stored sign-in, as Singular knows it: its name, kind, who it is for and its state. Never its key: that is only
-- in the vault, which knows it by this record's id (its handle).
create table accounts (
  id text primary key,
  -- The name plugins use for it in their plugin.json ("accounts": ["bookkeeping"]).
  name text not null,
  title text not null,
  kind text not null check (kind in ('key', 'server', 'app')),
  -- '' is for everyone; otherwise the one member it is for.
  for_member text not null default '',
  -- The service's address, and the addresses the key may be used toward (host or host:port).
  service text not null,
  allow jsonb not null default '[]',
  state text not null default 'waiting' check (state in ('waiting', 'connected', 'again')),
  why text,
  expires_at timestamptz,
  made_by text not null,
  made_at timestamptz not null default now(),
  connected_at timestamptz,
  unique (name, for_member)
);

-- The open "sign in again" Inbox items, so they are marked done once it is connected again.
create table again_items (
  account text not null,
  item text not null,
  primary key (account, item)
);

-- One line per use of a stored sign-in: who (or whose agent), which plugin, toward which address, when, and how it went.
create table uses (
  id bigserial primary key,
  at timestamptz not null default now(),
  account text not null,
  member text,
  via text,
  plugin text not null,
  address text not null,
  result text not null
);
create index uses_at on uses (at desc);

-- The tools a wraps/ file gave last time, so they are there even while the service does not answer.
create table wrapped (
  plugin text not null,
  file text not null,
  hash text not null,
  tools jsonb not null,
  at timestamptz not null default now(),
  primary key (plugin, file)
);
