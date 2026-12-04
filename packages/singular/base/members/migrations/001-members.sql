-- The people of this business. Passwords are kept as scrypt hashes; links and sessions only as hashes of their tokens.
create table members (
  id text primary key,
  email text not null,
  name text not null default '',
  role text not null check (role in ('Owner', 'Admin', 'Member', 'Guest')),
  password text,
  second_secret text,
  second_on boolean not null default false,
  second_step bigint not null default 0,
  made_at timestamptz not null default now(),
  seen_at timestamptz
);
create unique index members_email on members (lower(email));

-- A browser that is signed in. stage: 'in', or 'second' / 'setup' while the second step is still to do.
create table sessions (
  id text primary key,
  member text not null references members (id) on delete cascade,
  stage text not null default 'in' check (stage in ('in', 'second', 'setup')),
  device text not null default '',
  made_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  ends_at timestamptz not null
);

-- Invitation, owner and password reset links. Each works once.
create table links (
  id text primary key,
  kind text not null check (kind in ('invite', 'owner', 'reset')),
  email text,
  member text references members (id) on delete cascade,
  role text,
  made_by text,
  made_at timestamptz not null default now(),
  ends_at timestamptz not null,
  used_at timestamptz
);

-- Share, per plugin: its maker, the general-access ladder, and the people named.
create table shares (
  plugin text primary key,
  maker text not null,
  general text not null default 'invited' check (general in ('invited', 'business', 'link')),
  -- Steps up the ladder an admin already said yes to for this plugin, when a member asked: asked once per step.
  approved_steps text[] not null default '{}',
  changed_at timestamptz not null default now()
);
create table share_people (
  plugin text not null,
  member text not null references members (id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (plugin, member)
);

create table settings (
  key text primary key,
  value jsonb not null
);
