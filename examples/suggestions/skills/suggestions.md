# Suggestions

The business's suggestion box. People outside drop ideas on its public page (`/p/suggestions`, open once Share's
General access is "Anyone with the link"); the team works through the open ones.

- "What did people suggest?": `call("suggestions.list")`, then `show("suggestions/list")` to put the list in the chat.
- "That one is done": `suggestions.done` with its `id` (`open: true` opens it again).
- `suggestions.remove` deletes at once and for good: check with the person first; marking done is usually what they mean.
- Done suggestions leave the list by themselves 30 days after they were done (the trigger "Tidy away old done
  suggestions", Mondays at 07:00).
