-- Keep the history, but close cards whose actions no longer exist in a deployment.
update approvals set state = 'declined', answered_at = now(),
  outcome = '{"ok":false,"error":"declined","message":"Code changes go through the repository."}'
where state = 'waiting' and tool in ('plugins.add','plugins.switch','plugins.remove','plugins.write_file',
  'plugins.remove_file','plugins.save','plugins.discard','plugins.roll_back','hosting.update');
