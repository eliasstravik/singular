-- Clients: each clients/<name>/client.json the owner said yes to (by a hash of what they said yes to: who signs in,
-- what it reaches, its powers, where its sign-in comes back to), the devices signed in through them (a station is its
-- own actor, with a name and a place), orders a plugin sends a device, builds handed over by CI, and the HTTP door's
-- remembered answers (an Idempotency-Key answers its first result again).
create table clients (name text primary key, kind text not null, title text not null, hash text not null, approved_hash text, approved_by text, approved_at timestamptz, asking text, asked_hash text, seen_at timestamptz not null default now());
create table devices (id text primary key, client text not null, name text not null, place text, paired_by text not null, made_at timestamptz not null default now(), seen_at timestamptz, push jsonb);
create index devices_client on devices (client);
create table orders (id text primary key, device text not null references devices (id) on delete cascade, plugin text not null, power text not null, input jsonb, state text not null default 'waiting', answer jsonb, made_at timestamptz not null default now(), ends_at timestamptz not null);
create index orders_device on orders (device, state);
create table releases (id text primary key, client text not null, version text not null, platform text not null, file text not null, name text not null, size bigint not null, signature text, notes text, made_by text not null, made_at timestamptz not null default now(), unique (client, version, platform));
create table remembered (caller text not null, key text not null, status integer not null, body jsonb, made_at timestamptz not null default now(), primary key (caller, key));
create table pair_tries (ip text not null, at timestamptz not null default now());
create index pair_tries_ip on pair_tries (ip, at);
