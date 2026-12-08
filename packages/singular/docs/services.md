# Services: an outside service, added without code

A service is an outside service whose tools people and their agents use: any tool server, an API with a key or a
sign-in, or a GraphQL API. Singular names no outside service itself (there is no catalog of ready ones): the owner
adds each by its address, or from their own repo as a plugin. It is added at runtime, from Settings, Services or by an
agent's call, with no file in the repo and no change to review. (A plugin that wants a service's tools as its own still uses a `wraps/`
file: see a new repo's AGENTS.md.) `base:services` is on in a new repo; `singular enable services` adds it to an older
one, right after `base:accounts`, which it needs.

## Adding one

- **A tool server by its address**: `services.add { "server": "https://mcp.example.com/mcp", "title": "Bookkeeping" }`.
  The vault asks the server how it signs in, from its public description of itself: its own sign-in when it lets a new
  client sign up by itself (discovery and dynamic client registration), else the business's own app entry there,
  else a key. `kind` says otherwise.
- **An API with a key**: `services.add { "api": "https://api.example.com/openapi.json", "title": "Invoices" }`. One
  tool per operation of its description; the key may go to the description's host and the address its calls go to.
- **An API that needs a sign-in**: the same, with where the service signs people in and hands over the sign-in, and
  the rights to ask for:

  ```json
  { "api": "https://tasks.example.com/openapi.json", "title": "Tasks",
    "authorize": "https://accounts.example.com/o/oauth2/auth?access_type=offline&prompt=consent",
    "token": "https://accounts.example.com/token", "scope": "https://example.com/auth/tasks" }
  ```

  It signs in with the business's own app entry there (`kind` is `app`): make one at the service with
  `<this app's address>/_vault/back` as the address to send people back to, then type its client ID and secret on
  the vault's page the link opens. The addresses are kept with the service, so a second account of it (a member's own,
  or a labelled one) is only the service's sign-in. The vault keeps the refresh key and renews the sign-in before it
  runs out, and once more when the service says no; when it cannot, the account says "sign in again". Another service
  that signs in at the same addresses uses the same app entry by itself (or name it, `"appFrom": "tasks"`): its link
  goes straight to the service's sign-in. Only owners and admins change where a service signs in.
- **A GraphQL API**: `services.add { "graphql": "https://api.example.com/graphql", "title": "Deploys" }`, with a key,
  or with a sign-in as above. Its tools are read from the API's own description of itself (introspection, asked with
  the account): one per query and mutation, `services.deploys_projects`, `services.deploys_project_create`. A tool's
  input is the field's arguments (checked before the call goes), plus `select`, the fields to get back in GraphQL
  (`"id name owner { name }"`); left out, its plain fields a few levels down. A query is View; a mutation is Send, or
  Delete when its name says delete or remove, until it is labelled. The API's own errors come back as the call's.

None of them needs a file in the repo. Each answers with a sign-in link for the person to open in the browser (single
use, 30 minutes): the key, or the app entry's ID and secret, is typed on the vault's own page. Never ask for a key in
the chat.

Owners and admins add one for everyone; anyone adds their own (`"for": "me"`). A second account of a service it has
already takes a label: `{ "api": "https://mail.example.com/openapi.json", "label": "personal" }`. Its sign-ins are
Accounts' records named like the service, so Settings, Accounts lists them too, "used by Services".

### A provider with several APIs behind one sign-in

A mail, a calendar and a files API from one provider, all signing in at the same place: add each by its description's
address with the same `authorize` and `token` (and each one's own `scope`). The first asks for the business's app
entry there; every next one that signs in at the same addresses uses it, so it is typed once (`appFrom` says so
outright). One account of each per person or for everyone, labelled when there are several:

```json
{ "api": "https://mail.example.com/openapi.json", "title": "Mail",
  "authorize": "https://accounts.example.com/authorize", "token": "https://accounts.example.com/token", "scope": "mail" }
{ "api": "https://calendar.example.com/openapi.json", "title": "Calendar",
  "authorize": "https://accounts.example.com/authorize", "token": "https://accounts.example.com/token", "scope": "calendar" }
```

A provider that publishes no description of its API: write a small OpenAPI file with the calls agents need (each with
an `operationId`, a `summary` and `x-does`: View, Edit, Send, Spend or Delete), put it where the app can read it (the
repo's own site, or any https address) and add it with `api`. A call that needs work before it goes (a message built
from plain words) is a plugin of the owner's own that wraps the API (`wraps/`, a new repo's AGENTS.md).

## Its tools

A service's tools are `services.<name>_<tool>`: `services.mail_send`, `services.tasks_list_tasks`. They show
in `search` and run in `execute` for the people who hold one of the service's accounts (everyone's, or their own); a
guest and a user never see them. A tool server's, an API's and a GraphQL API's are read once someone signs in, and
kept, so they are there while it does not answer and after a restart; `services.refresh` reads them again (a server
that added some). A service added from the catalog of an earlier version keeps the tools it had (an API's without its
description: they are not read again).

With several accounts of one service, a call picks one by its label: `services.mail_list_messages({ as: "work", q:
"is:unread" })`; an agent link's runs-as (`{ mail: "work" }`) sets the default. With none picked, the person's own
comes first, then everyone's; with several of those, the call says which labels there are.

Every call goes through the vault, as the person calling, and is a line in Activity. Each tool says what it does: a
tool server's read-only hint and a GET are View, a delete Delete, everything else Send until an owner or admin sets it
with `services.label { "name": "books", "tool": "send_reminder", "does": "Edit" }`. A read-only agent link reaches only
View.

## Removing one

`services.remove { "name": "mail", "label": "work" }` removes that account and its key in the vault; the service and
its tools go with its last account (`"all": true`, owners and admins: every account of it). Removing and labelling
are for the person's own browser (Settings, Services), never through an agent. Take back its access at the service
too if it should stop working there.
