-- The key the chat's approval cards are signed with: a card carries a small key for its one approval, which the
-- agent never sees, so only the person's own click in the card answers it.
create table secrets (
  name text primary key,
  value text not null
);
