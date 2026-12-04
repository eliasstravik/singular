-- Which labelled account of a kind an agent link runs as: { "google": "work" }.
alter table links add column runs_as jsonb;
