-- Each service's own switches, by the name plugins call it: "own logins only" (a member's call uses only their own
-- login, never the shared one) and "off" (cut off: no login of it is used, for anyone, until it is turned on again).
create table services (
  name text primary key,
  own_only boolean not null default false,
  off boolean not null default false,
  changed_by text,
  changed_at timestamptz
);

-- Members whose logins are cut off: none of their calls uses a login, and no login of theirs is used, until an owner
-- or admin turns them on again. Their agent passes were ended when it was cut.
create table cut_members (
  member text primary key,
  by text not null,
  at timestamptz not null default now()
);

-- Each use also says whose login it was (the member, '' for the shared one), its label, and the agent pass it came
-- through (an agent link, an app's sign-in, a key, a client), by id and by name as it was then.
alter table uses add column for_member text;
alter table uses add column label text;
alter table uses add column pass text;
alter table uses add column pass_name text;
create index uses_account on uses (account, at desc);
