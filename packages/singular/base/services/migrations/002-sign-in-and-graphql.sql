-- A GraphQL API is a way too ('graphql': its address is where its calls go). An API that signs in with the business's
-- own app entry keeps where it signs in, so every account of it (a second one, labelled) signs in the same way:
-- { "authorize": "https://…", "token": "https://…", "scope": "…" }.
alter table services drop constraint services_way_check;
alter table services add constraint services_way_check check (way in ('server', 'api', 'graphql'));
alter table services add column sign_in jsonb;
