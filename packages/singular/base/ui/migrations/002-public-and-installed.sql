-- Private links: a public page's address with a long random part, made by its plugin. Only a hash of the part is kept.
create table private_links (
  id text primary key,
  plugin text not null,
  page text not null,
  data jsonb,
  made_at timestamptz not null default now(),
  ends_at timestamptz
);
create index private_links_plugin on private_links (plugin);

-- The nudge: the browsers (installed apps) a member let nudge them. Only the push service's address is kept.
create table nudges (
  endpoint text primary key,
  member text not null,
  device text not null default '',
  made_at timestamptz not null default now(),
  nudged_at timestamptz
);
create index nudges_member on nudges (member);
