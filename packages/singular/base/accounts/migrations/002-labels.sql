-- second step
-- Several accounts of one kind (five Google accounts): each has a label ("work", "personal"); a call picks one by it.
alter table accounts add column label text not null default '';
alter table accounts drop constraint accounts_name_for_member_key;
create unique index accounts_one on accounts (name, for_member, label);
