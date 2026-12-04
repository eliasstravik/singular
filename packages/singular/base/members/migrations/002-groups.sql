-- Groups: a named set of members ("Sales"), to share a plugin with all of them at once.
create table groups (
  id text primary key,
  name text not null,
  made_at timestamptz not null default now()
);
create unique index groups_name on groups (lower(name));
create table group_members (
  group_id text not null references groups (id) on delete cascade,
  member text not null references members (id) on delete cascade,
  primary key (group_id, member)
);
create table share_groups (
  plugin text not null,
  group_id text not null references groups (id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (plugin, group_id)
);
