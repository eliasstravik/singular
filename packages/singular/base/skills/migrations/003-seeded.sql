-- Sources a setting gave (SINGULAR_SKILL_SOURCES, written by owner new): each is added once, so one the owner removed
-- stays removed after the next start.
create table seeded_sources (
  repo text not null,
  folder text not null default '',
  ref text not null default '',
  seeded_at timestamptz not null default now(),
  primary key (repo, folder, ref)
);
