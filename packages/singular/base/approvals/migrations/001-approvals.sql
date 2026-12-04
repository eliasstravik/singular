-- An approval: one record holding the exact call. Answered once, anywhere; then Singular itself runs the call.
create table approvals (
  id text primary key,
  tool text not null,
  input jsonb not null default '{}',
  asker text not null,
  -- 'self': the person whose agent asked answers. 'admins': the owner or an admin answers.
  answered_by text not null check (answered_by in ('self', 'admins')),
  -- Someone else who may answer besides the owner and admins: a plugin's maker.
  for_member text,
  via text not null default 'agent',
  about text not null,
  -- The question in a few words, and its kind (Send, Spend, Delete, Share, Add), for the Approvals page and the chat card.
  title text,
  kind text,
  state text not null default 'waiting' check (state in ('waiting', 'declined', 'done', 'failed')),
  outcome jsonb,
  answerer text,
  answered_where text,
  made_at timestamptz not null default now(),
  answered_at timestamptz
);
create index approvals_waiting on approvals (state, made_at);
