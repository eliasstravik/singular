-- Made-up suggestions for dev: never on the real one.
insert into suggestions (text, from_whom, at) values
  ('A second coffee machine on the top floor', 'Someone outside', now() - interval '3 days'),
  ('Send the newsletter on Tuesdays instead', 'Sam', now() - interval '1 day'),
  ('Put opening hours on the front page', 'Someone outside', now() - interval '2 hours');
insert into suggestions (text, from_whom, state, at, done_at) values
  ('Fix the door bell', 'Alex', 'done', now() - interval '40 days', now() - interval '35 days');
