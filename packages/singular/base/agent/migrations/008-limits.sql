-- Tries counted for a limit (sign-ins, codes, strangers' calls, apps registering): when, under a hash of who.
create table limits (bucket text not null, key text not null, at timestamptz not null default now());
create index limits_key on limits (bucket, key, at);
