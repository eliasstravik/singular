-- The old, hidden way of narrowing a link (plugins, tools and read_only set on the link itself, from the sign-in page of
-- earlier versions) is gone: a limited pass (limits) replaces it. A link that reached only some plugins keeps that as
-- its limits, view only too where it only viewed. A link narrowed in a way limits cannot say (only some tools, or view
-- only over everything) ends, so nothing reaches more than it did: make a limited pass in its place.
update links set ends_at = now()
  where (tools is not null or (read_only and plugins is null)) and (ends_at is null or ends_at > now());
update links set limits = jsonb_build_object('services', plugins) || case when read_only then jsonb_build_object('viewOnly', plugins) else '{}'::jsonb end
  where plugins is not null and tools is null and limits is null;
update links set plugins = null, tools = null, read_only = false where plugins is not null or tools is not null or read_only;
