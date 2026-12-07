-- The owner's own skills: one row each, its SKILL.md in three parts (its name, when to use it, the know-how).
create table skills (
  name text primary key,
  description text not null,
  body text not null default '',
  made_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  -- Who changed it last: the member (their agent's work is theirs).
  changed_by text
);
-- A skill's other files (references, examples, scripts), by their path inside its folder; text only.
create table skill_files (
  skill text not null references skills (name) on delete cascade on update cascade,
  path text not null,
  text text not null,
  primary key (skill, path)
);
