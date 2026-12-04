-- One row per suggestion. Migrations only ever add: a later change is a new file.
create table suggestions (
  id bigint generated always as identity primary key,
  text text not null check (length(text) between 1 and 2000),
  from_whom text not null,
  state text not null default 'open' check (state in ('open', 'done', 'tidied')),
  at timestamptz not null default now(),
  done_at timestamptz
);
create index suggestions_state on suggestions (state, at desc);
