-- Plugins switched off: out of the sidebar for everyone, their tools stop answering, their data stays.
create table switched_off (
  plugin text primary key,
  by_member text not null,
  at timestamptz not null default now()
);

-- Browse: the last list the code host gave, and when.
create table browse (
  id int primary key default 1 check (id = 1),
  list jsonb not null,
  at timestamptz not null default now()
);

-- Building through the connection: each person's own draft of a plugin's files, until plugin_save puts it in the repo.
create table drafts (
  member text not null,
  plugin text not null,
  path text not null,
  text text,
  gone boolean not null default false,
  at timestamptz not null default now(),
  primary key (member, plugin, path)
);
