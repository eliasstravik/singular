-- A standing yes: a person says yes once to a kind of paid call (one tool) up to an amount a run and an amount a
-- month. A call inside both is approved at once and runs; above either it asks as before. Revoked, it asks again.
create table standing (
  id text primary key,
  member text not null,
  tool text not null,
  -- In US dollars.
  per_run numeric not null check (per_run > 0),
  per_month numeric not null check (per_month >= per_run),
  -- The approval whose yes made it.
  made_from text,
  made_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by text
);
-- One live standing yes per person and tool: a new one replaces the old.
create unique index standing_live on standing (member, tool) where revoked_at is null;
-- What a call may spend (its cap, in dollars), and the standing yes that approved it, when one did.
alter table approvals add column spend numeric;
alter table approvals add column standing text;
create index approvals_standing on approvals (standing, made_at) where standing is not null;
