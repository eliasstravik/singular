create table settings (id int primary key default 1 check (id = 1), time_zone text not null, ready text, checked_at timestamptz);
create table backups (id bigint generated always as identity primary key, at timestamptz not null default now(), file text, size bigint, ok boolean not null, why text, by_whom text not null);
create table refused (commit text primary key, at timestamptz not null default now(), why text not null);
