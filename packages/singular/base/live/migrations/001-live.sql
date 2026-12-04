-- Who is on each channel right now, from every box: one row per open page's join, refreshed while it stays.
create table presence (conn text not null, channel text not null, box text not null, who jsonb not null, seen_at timestamptz not null default now(), primary key (conn, channel));
create index presence_channel on presence (channel, seen_at);
