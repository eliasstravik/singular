create table nudge_windows (
  kind text not null,
  person text not null,
  sent_at timestamptz not null default now(),
  primary key (kind, person)
);
