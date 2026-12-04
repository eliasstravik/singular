-- One line per change, send, spend and delete, and per thing the base does on its own (a backup, an update).
create table lines (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  -- Who: the member (their agent's or trigger's work is theirs), and how it reads, kept as it was then.
  member text,
  title text not null,
  -- The rest, in a few words: the plugin, what kind of thing, how it went.
  detail text not null default '',
  plugin text,
  does text,
  ok boolean not null default true
);
create index lines_at on lines (at desc, id desc);
