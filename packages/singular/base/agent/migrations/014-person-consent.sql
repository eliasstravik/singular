-- Existing grants retain their narrower permission until the person reconnects.
alter table links add column as_person boolean not null default false;
update links set build = false where build;

alter table chat_screens add column plugin text;
alter table file_links add column scope jsonb;
-- Short-lived file URLs from before consent tracking cannot be checked.
delete from file_links where scope is null;
