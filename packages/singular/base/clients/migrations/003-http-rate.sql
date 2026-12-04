create table http_rate (
  caller text primary key,
  ends_at timestamptz not null,
  hits integer not null
);
create index http_rate_expiry on http_rate (ends_at);
