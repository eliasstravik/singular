# Start

Use Node 24 or later. From a new project, `npx singular dev` prints the loopback address to open.

```
npm create @eliasstravik/singular acme      # the same as: npx @eliasstravik/singular new acme
cd acme && npx singular dev
```

`new` makes the repo: `singular.json` (the plugins that are on, in order), `singular.lock` (every plugin added from
outside, pinned to its commit), `package.json` (the framework's version: the one place it is written), an
empty `plugins/`, `AGENTS.md` for agents, the `Dockerfile` and the checks workflow CI builds it with, git, and the
framework installed. Users, Live, Clients and Skills are off: `new acme --with users,live` adds them, `singular
enable users|live|clients|skills` adds them later (Skills: the business's own skills for agents, docs/agents.md).

The framework comes from the public npm registry, with no token. `singular new` follows npm's settings: a scope
registry or a mirror npm is set to use goes into the repo's `.npmrc` (a token for it only from `NODE_AUTH_TOKEN`,
never written into the repo).
`SINGULAR_REGISTRY` overrides it. On an install failure, fix npm's access and run `npm install` in the generated folder. `dev` runs it on 127.0.0.1 with test data in `.singular/`; you are the owner without signing in,
and a saved plugin file reloads its plugin in seconds.

## A plugin

A folder in `plugins/<name>/`. Only `plugin.json` and one view are needed; each further part is a rung taken when
it is needed: a table (`migrations/`), tools (`tools/`, each View, Edit, Send, Spend or Delete), triggers
(`triggers/`), public pages (`public/`), its own checks (`checks/`), seed data (`seed/`) and know-how for agents
(`skills/`). The repo's `AGENTS.md` shows each one with code.

`plugin.json` has a published JSON Schema, `plugin.schema.json` in the package: start the file with
`"$schema": "../../node_modules/@eliasstravik/singular/plugin.schema.json"` and an editor checks and completes it.
Singular checks every plugin.json against the same schema (Ajv) and says each problem in one plain line.

A detail view can read its identifier from a link such as `/notes/detail?id=42`. In the view, use
`const { query } = useNav(); const id = query.get("id")` with `useNav` from `@eliasstravik/singular/kit`. Treat it as
untrusted input and let the tool check whether the person can see the row.

Use `member_id text` when storing a member's ID. Use the signed-in member's opaque `ctx.person.id` and keep
the column name and row rules in sync with `plugin.json`. IDs are strings, including for members made in dev.

## The Example plugin

A suggestion box with one of every part, in this repo at `examples/suggestions/`:

- `views/list.tsx`: the open suggestions with Done and Delete; the same screen in a chat (`places.chat`).
- `migrations/001-suggestions.sql`, `seed/suggestions.sql`: its table and made-up rows for dev.
- `tools/`: `list` and `open` (View; `open` is the sidebar's count), `send` and `done` (Edit), `remove` (Delete).
- `public/index.tsx`: a form anyone with the link may use; it may call only `send` (`places.public.tools`).
- `triggers/tidy.ts`: Mondays at 07:00, done suggestions older than 30 days leave the list.
- `checks/suggestions.test.ts`: its own checks, run by `singular check` on a fresh database.
- `skills/suggestions.md`: what an agent should know to use it.

If you have the private Singular source checkout, copy `examples/suggestions/` into your project’s `plugins/`
and review its application code. Pin that exact folder and lockfile as described in the runtime guide before starting it. For the portable example run `npx singular plugin new feedback`. [Plugin runtimes](plugin-runtimes.md)

## Language packs

Add or edit `languages/<tag>.json` in the project using the IDs from the English messages.
Singular reads pack changes on the next request. Reload an open browser tab to pick up the change.
Plugins can keep their own messages in `messages/<tag>.json` and use the kit's `useFormat` in their screens.
The repository's hard-coded words test checks the shipped screens. `singular check` validates plugin code
and runs the checks the plugin provides.

## Every command

`new`, `enable`, `dev`, `check`, `call`, `app`, `client`, `login`, `logout`, `add`, `remove`, `mcp`, `deploy`, `backup`, `restore`, `migrate`, `update`,
`rollback`, `owner-link`, `owner new`, `revoke`, `vault rotate`, `safe`, `key`, `audit` (`singular help` lists the commands and `singular <command> --help` lists its flags). Every command
takes `--json`; `new`, `enable`, `call`, `add`, `remove`, `deploy`, `owner new`, `update`, `rollback`, `revoke` and `vault rotate`
take `--dry-run`. Apps, stations and other programs that use a Singular from outside are clients: [clients.md](clients.md).
