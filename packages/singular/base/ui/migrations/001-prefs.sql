-- A person's own choices for the screens: the theme, and which agent app the hand-over button opens.
create table prefs (
  member text not null,
  key text not null,
  value text not null,
  primary key (member, key)
);
