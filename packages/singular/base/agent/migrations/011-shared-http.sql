create table http_sessions (
  id text primary key,
  member text not null,
  kind text not null,
  link text,
  endpoint text not null,
  params jsonb not null,
  seen_at timestamptz not null default now()
);
create index http_sessions_seen on http_sessions (seen_at);
create index http_sessions_member on http_sessions (member);

create table http_questions (
  session text not null references http_sessions (id) on delete cascade,
  id text not null,
  answer jsonb,
  primary key (session, id)
);

create table file_links (
  token text primary key,
  plugin text not null,
  handle text not null,
  member text not null,
  ends_at timestamptz not null default now() + interval '15 minutes'
);
create index file_links_expiry on file_links (ends_at);
