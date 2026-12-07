# When something goes wrong

The messages people meet most, what they mean and what to do. Every message Singular prints says what to do next;
this page says a little more.

## Starting

- **"Singular needs Node 24 or later"**: install Node 24 (`nvm install 24`) and run the command again.
- **npm says E401, E403 or ENEEDAUTH, or "could not get @eliasstravik/singular"**: the framework is on the public
  npm registry. Check `npm config get registry` and the repo's `.npmrc`: a mirror or a private registry set for
  `@eliasstravik` needs `NODE_AUTH_TOKEN` (or remove it), then `npm install` in the repo.
- **The address dev prints is not 4100**: 4100 was taken, so dev took the next free one. `--port <n>` picks one.
- **"does not exist" or "is not a singular command"**: `npx singular help` lists every command and its flags.

## A plugin

- **A plugin.json problem**: one line names the field and what is wrong. An editor that knows JSON Schema shows it as
  you type (`"$schema": "../../node_modules/@eliasstravik/singular/plugin.schema.json"`).
- **"migrations/… is new but comes before …, which already ran"**: number the new file after the last one. A
  migration that has run is never changed: add a new file.
- **"may not make functions, triggers or temporary tables"**, or a statement stopped at 30 s: a plugin's SQL makes
  tables, indexes and views, and each statement is short. Do the work in a tool, a little at a time.
- **"…'s own process stopped (code 1): …"**: the plugin's code failed as it started; the words after the colon are
  its last error. Fix it and save: dev loads it again. On the real one a plugin that fails is switched off and the
  rest run.
- **"Not allowed: a plugin may not use node:…"**: a plugin has no way to the machine (files, processes, sockets). It
  keeps data in its tables and files (`ctx.db`, `ctx.files`) and reaches the internet through `fetch` to the
  addresses in its `reaches`.
- **"… is on this machine or a private network"**: add `"permissions": ["local-network"]` to `plugin.json`; once it is
  merged, the wall lets the plugin through.
- **A screen does not build: "imports … outside …'s folder"**: a screen uses its own plugin's files, the kit and
  packages only. Copy what it needs into the plugin.
- **"takes … from the kit, which has no such part"**: a misspelt part. The parts are in [kit.md](kit.md).
- **"Singular has no pop-ups"**: give the form a page of its own (`SubPage`), and `ConfirmCard` to ask first.
- **A mail is refused**: a plugin sends mail only from a tool that says Send or from a trigger, at most
  `SINGULAR_MAIL_HOURLY` (200) an hour.

## The real one

- **Pages say "back in a moment" (503)**: the database is away. Singular waits for it; see
  [operate.md](operate.md), "The site is down".
- **An update was refused**: the running version is untouched. The updater's log, Settings, System and Activity say
  why. Fix it on main and the next image is tried.
- **A restore asks for the passphrase**: this machine's vault does not hold it. Give it with `--passphrase-stdin`.
- **Nobody can sign in after a bad plugin**: `npx singular safe` starts with only the base pack.
- **Stored sign-ins say "sign in again" after a restore**: on purpose. Each person connects that account again.

Still stuck: Settings, Help in the app, or ask your agent for "feedback on Singular".
