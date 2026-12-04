create table chat_screen_changes (
  member text primary key,
  revision bigint not null default 0
);
create table chat_screens (
  id text primary key,
  member text not null references chat_screen_changes(member) on delete cascade,
  title text not null,
  tools jsonb not null,
  saw bigint not null,
  seen timestamptz not null default now()
);
create index chat_screens_member_seen on chat_screens (member, seen desc);
create index chat_screens_seen on chat_screens (seen);
create table chat_screen_calls (
  call text primary key,
  screen text not null references chat_screens(id) on delete cascade,
  name text not null,
  arguments jsonb not null,
  expires timestamptz not null,
  sent boolean not null default false,
  reply jsonb
);
create index chat_screen_calls_screen on chat_screen_calls (screen);
create index chat_screen_calls_expires on chat_screen_calls (expires);
