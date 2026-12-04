-- The business as people see it in the sidebar: its name (over the config's), a second line, a brand colour and a
-- logo. One row; set by owners and admins in Settings.
create table business (
  id integer primary key default 1 check (id = 1),
  name text,
  tagline text,
  color text,
  logo_type text,
  logo text,
  logo_hash text,
  changed_at timestamptz not null default now()
);
