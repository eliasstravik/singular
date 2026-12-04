-- How long Activity keeps its lines: a number of days, or for ever (null). A year unless the owner says otherwise.
create table keep (
  id int primary key default 1 check (id = 1),
  days int default 365 check (days is null or days >= 1)
);
insert into keep (id) values (1);
