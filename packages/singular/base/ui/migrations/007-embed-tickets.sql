create table embed_tickets (
  token text primary key,
  member text not null,
  path text not null,
  ends_at timestamptz not null default now() + interval '1 minute'
);
create index embed_tickets_expiry on embed_tickets (ends_at);
