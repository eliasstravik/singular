-- Where skills come from besides the app: a GitHub repo (a folder in it, a branch or tag), read with an account or
-- none (public), synced on a schedule and on demand. Its skills are rows of skills with source set.
create table sources (
  id bigint generated always as identity primary key,
  repo text not null,
  folder text not null default '',
  ref text not null default '',
  account text,
  added_at timestamptz not null default now(),
  added_by text,
  synced_at timestamptz,
  -- The commit last read, so an unchanged repo costs one call.
  commit_sha text,
  problem text,
  unique (repo, folder, ref)
);
alter table skills add column source bigint references sources (id) on delete cascade;
