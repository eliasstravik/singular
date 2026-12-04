-- Which plugin sent a mail (none: the base's own), for its hourly limit; when a send was claimed, so a box that
-- stopped mid-send leaves it to be taken up again after two minutes.
alter table outbox add column plugin text;
alter table outbox add column sending_at timestamptz;
create index outbox_plugin_hour on outbox (plugin, made_at) where plugin is not null;
