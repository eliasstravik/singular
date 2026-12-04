-- Events to agents: an agent subscribes with its own address and a secret, and gets a signed notice for each event its
-- person may see within its link's limits, until the subscription ends by itself.
create table subscriptions (
  id text primary key,
  member text not null,
  link text,
  scope jsonb not null,
  address text not null,
  secret text not null,
  events jsonb,
  made_at timestamptz not null default now(),
  ends_at timestamptz not null,
  failures int not null default 0
);
-- The hosts an owner or admin lets notices go to.
create table event_hosts (
  host text primary key,
  added_by text not null,
  added_at timestamptz not null default now()
);
