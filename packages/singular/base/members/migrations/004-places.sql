-- A group may be a place (a shop, an office: "Södermalm"): a table's rule "members": "place" lets a member reach only
-- the rows of the places they are in.
alter table groups add column place boolean not null default false;
