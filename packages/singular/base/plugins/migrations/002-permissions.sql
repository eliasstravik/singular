-- What a plugin may do beyond the wall, as its manifest asks ("permissions") and the owner said yes to, once each.
create table permissions (
  plugin text not null,
  permission text not null,
  granted_by text not null,
  granted_at timestamptz not null default now(),
  primary key (plugin, permission)
);

-- The owner's open question per plugin: which permissions it asks for, and the approval that asks.
create table permission_asks (
  plugin text primary key,
  wanted text not null,
  approval text not null
);
