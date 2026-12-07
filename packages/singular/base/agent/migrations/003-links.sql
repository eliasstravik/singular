-- An agent link: what an agent signed in through it may reach. Made at the "Let it in?" page from the person's
-- choices, or ahead of time with a name ("Office VM"), its address /agent/l/<id>. No link reaches members, accounts or
-- the system: those are for the person's own browser.
create table links (
  id text primary key,
  name text,
  made_by text not null,
  plugins jsonb,
  read_only boolean not null default false,
  tools jsonb,
  build boolean not null default false,
  made_at timestamptz not null default now(),
  ends_at timestamptz
);

alter table codes add column link text;
alter table tokens add column link text;
