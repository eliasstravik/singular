-- Old grants did not record addresses. The owner approves the current list once.
alter table permissions add column scope text;
