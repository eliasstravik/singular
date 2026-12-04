-- Agent apps that registered themselves (the standard sign-in for agents lets an app register on its own).
create table clients (
  id text primary key,
  name text not null,
  redirect_uris jsonb not null,
  made_at timestamptz not null default now()
);

-- A one-time code from the browser's yes, swapped for tokens once. Kept only as a hash.
create table codes (
  id text primary key,
  client text not null references clients (id) on delete cascade,
  member text not null,
  redirect_uri text not null,
  challenge text not null,
  ends_at timestamptz not null
);

-- An agent's way in: a short access token and a longer refresh token, both kept only as hashes. One family per yes;
-- a refresh token used twice ends its whole family.
create table tokens (
  id text primary key,
  kind text not null check (kind in ('access', 'refresh')),
  client text not null references clients (id) on delete cascade,
  member text not null,
  family text not null,
  made_at timestamptz not null default now(),
  ends_at timestamptz not null,
  used_at timestamptz
);
create index tokens_member on tokens (member);
create index tokens_family on tokens (family);
