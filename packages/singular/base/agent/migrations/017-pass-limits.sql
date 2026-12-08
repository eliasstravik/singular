-- What a pass (an agent link) is limited to, set when it is made or later: { services, logins, viewOnly }.
-- None: it reaches all its person reaches, as every pass made before did.
alter table links add column limits jsonb;
