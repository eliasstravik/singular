-- The call history: one row for each call an agent made through /mcp (search, execute, show, each tool a program
-- called, a background run's end). Who, through which pass, which tool and service, which logins it used, how it
-- went and how long it took; never what went in or came out. Kept 30 days.
create table calls (
  id bigserial primary key,
  at timestamptz not null default now(),
  member text not null,
  kind text not null default 'member',
  pass text,
  pass_name text not null,
  tool text not null,
  service text,
  logins text[],
  ok boolean not null,
  error text,
  ms int not null,
  job text
);
create index calls_member on calls (member, id desc);
create index calls_at on calls (at);
