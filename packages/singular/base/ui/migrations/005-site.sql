-- The Site: pages a plugin lets be kept a while (export const revalidate), and users' installed apps to nudge.
create table site_cache (key text primary key, html text not null, data jsonb, meta jsonb, made_at timestamptz not null default now());
create table site_nudges (endpoint text primary key, user_id text not null, made_at timestamptz not null default now());
create index site_nudges_user on site_nudges (user_id);
