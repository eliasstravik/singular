-- Every mail, queued first: sent by whichever box takes it (one at a time), retried with growing waits.
create table outbox (
  id text primary key,
  to_address text not null,
  to_user text,
  kind text not null check (kind in ('needed', 'news')),
  subject text not null,
  text text not null,
  html text,
  headers jsonb not null default '{}',
  state text not null default 'queued' check (state in ('queued', 'sending', 'sent', 'caught', 'failed', 'stopped')),
  tries int not null default 0,
  next_at timestamptz not null default now(),
  made_at timestamptz not null default now(),
  sent_at timestamptz,
  error text
);
create index outbox_due on outbox (state, next_at);
-- Addresses that bounced or complained: never sent to again until someone takes them off.
create table do_not_send (address text primary key, why text not null, at timestamptz not null default now());
create table settings (key text primary key, value jsonb not null);
