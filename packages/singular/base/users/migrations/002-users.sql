-- What Singular keeps about users beside the sign-in engine's tables.
-- Consents: one row per yes (terms, privacy, news…), the text's version, how it was given, and when it was taken back.
create table consents (
  id bigint generated always as identity primary key,
  user_id text not null references "user" ("id") on delete cascade,
  what text not null,
  version text not null default '1',
  how text not null default 'sign-up',
  at timestamptz not null default now(),
  withdrawn_at timestamptz
);
create index consents_user on consents (user_id, what);

-- Requests a user made about their data: an export, or to be erased (blocked at once, erased after the wait).
create table requests (
  id text primary key,
  user_id text not null,
  kind text not null check (kind in ('export', 'erase')),
  state text not null default 'waiting' check (state in ('waiting', 'done', 'cancelled')),
  due_at timestamptz not null,
  made_at timestamptz not null default now(),
  done_at timestamptz,
  made_by text not null default 'self'
);

-- "Acting for": a parent for a child, a carer for a patient. Asked by one, accepted by the other (or added by the team).
create table acts_for (
  user_id text not null references "user" ("id") on delete cascade,
  for_user text not null references "user" ("id") on delete cascade,
  state text not null default 'asked' check (state in ('asked', 'on')),
  asked_by text not null,
  made_at timestamptz not null default now(),
  primary key (user_id, for_user)
);

-- The team's settings for users: who may sign up, passwords on or off, the word for users on the team's screens.
create table settings (key text primary key, value jsonb not null);

-- Tries counted for a limit (codes asked per email and per address, the whole Singular per hour).
create table limits (bucket text not null, key text not null, at timestamptz not null default now());
create index limits_key on limits (bucket, key, at);
