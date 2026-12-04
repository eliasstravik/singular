-- A key for a script, a CI job or a device: always tied to one named agent link, kept only as a hash, with an end.
create table keys (
  id text primary key,
  hash text not null unique,
  link text not null,
  member text not null,
  name text not null,
  made_at timestamptz not null default now(),
  ends_at timestamptz not null,
  used_at timestamptz
);
