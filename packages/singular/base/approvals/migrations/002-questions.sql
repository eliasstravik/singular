-- A question a tool asks its person mid-call: the form it shows, the answers so far (by question), and, when the call
-- already had its yes, who gave it.
alter table approvals add column form jsonb;
alter table approvals add column answers jsonb;
alter table approvals add column approved_by text;
