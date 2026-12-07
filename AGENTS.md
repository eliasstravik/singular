# Working on Singular

Singular is a framework for a business's own app: the framework, its base pack, the web app and the `singular` command.
The GitHub repo is `eliasstravik/singular`; the folder on Elias's machine may still be called `workbench`.

## Versions

- Singular's version is one number for everything: `packages/singular`, `packages/create-singular-app`, `packages/create-singular` (and its
  dependency on `@eliasstravik/singular`), `packages/client`, the agent plugin's `plugin.json` at the root (then `npm run agent-plugin`
  repacks `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`), and `package-lock.json`'s copies.
  `test/agent-plugin.test.ts` checks they match.
- Never above 0.1.x until Elias says otherwise: the test fails on anything else.
- New versions come from the public npm registry, with no token. Nothing is published from a task: tests use a stand-in
  registry on 127.0.0.1 (`packages/singular/test/registry.ts`, `SINGULAR_REGISTRY`). `SINGULAR_VENDOR=1` packs the
  framework into a new repo's `vendor/` instead, before a version is on the registry. Each version's entry goes in
  `packages/singular/CHANGELOG.md` (`singular update` prints the ones it moves across).
- A task never raises the version, tags or publishes: it merges its change, and the release workflow does the rest
  (Releases, below). A change may add a note under `## [Unreleased]` in `packages/singular/CHANGELOG.md` and leaves
  the version alone. An agent keeps a plugin by its version: until the release, an installed agent plugin stays cached
  as the old code.

## Releases

The repo is public and the four packages are on the public npm registry (`publishConfig`: `access: public`,
`provenance: true`). Releases are automatic: a task merges its change to main and never bumps, tags or publishes
itself.

- `.github/workflows/release.yml` owns every release. A push to main that changes what ships (the four packages
  outside their `test/` and the changelog, or `plugin.json`) starts it; it waits until main has been still for 10
  minutes, so merges close together ship as one version. Then `scripts/release.ts` raises the version by 0.0.1 everywhere (never more) and
  writes the version's changelog entry: the merged pull requests' titles, then any notes under Unreleased. It pushes
  `Release <version>` and the tag `v<version>` to main together and starts `publish.yml` on the tag. One run at a
  time (concurrency group `release`); a run that finds nothing new since the last tag does nothing.
- By hand: Actions, release, Run workflow (`dry_run` raises, commits and tags on the runner only and pushes nothing).
- `.github/workflows/publish.yml` checks the tag matches the version and is on main, then publishes all four with
  npm's trusted publishing (environment `npm`, short-lived credentials, no stored token). Once npm lists the version
  it sends `singular-released` (with the version) to every app in `.github/apps.txt` (`scripts/tell-apps.sh`; a new
  app is one line there), with the `APPS_DISPATCH_TOKEN` secret (a fine-grained token with Contents: read and write
  on those repos); without it, it warns and goes on. Each next build sends them `singular-next` the same way.
- `prepublishOnly` refuses unless `SINGULAR_RELEASE=yes`, which only that workflow sets. The workspace root stays
  `"private": true`. `test/release.test.ts` tries the release script. Never write a client's name, a machine's name or
  a private address into the repo: it is public.

## Merged means live

- A task merges its change and stops there: it never releases, publishes, tags or adopts a new Singular in an app by
  hand. Each push to main that changes the framework publishes a `next` build at once (`publish.yml`, job `next`,
  `@eliasstravik/singular@<next patch>-next.<run>.<commit>`), rebuilds the base image (`base-image.yml`,
  `docker/base/Dockerfile` → `ghcr.io/eliasstravik/singular-base:0.1`) and tells the app repo (`singular-next`); the
  app's "Update Singular" workflow (`updateWorkflow()` in `src/new.ts`) takes it as a pull request that merges by
  itself. Stable releases stay batched by `release.yml`.
- Wait on events, not tight polling: `gh run watch` or `gh pr checks --watch` with an interval of 30 s or more, a
  repository_dispatch, or a background watch. A loop on GitHub's API every few seconds spends the account's rate
  limit and stalls every workflow and agent on it.
- An app's own `application-v1` plugins are `"application-v1"` in its singular.json (the pin is taken at start); only
  code added from outside (listed in singular.lock) carries a committed `sha256-` pin. `singular check` fails on a
  migration changed since the base (`src/migration-guard.ts`); the updater rolls back a version that crashes in its
  first minutes (`updaterScript()` in `src/deploy.ts`). `test/merge-to-live.test.ts` covers these.

## The agent plugin, the skill and the docs

- The agent plugin is written once in the shared format at the root (`plugin.json`, `mcp.json`, `skills/`); after
  changing `plugin.json` or the skill, run `npm run agent-plugin` (a test fails when the repacked files differ).
- The skill's source is `packages/singular/skill/SKILL.md` (copied to `skills/singular/` by `npm run agent-plugin`);
  the docs are `packages/singular/docs/`. Both ship in the package and each Singular serves them through `search`.
- The Example plugin is `examples/suggestions/` (`packages/singular/test/example.test.ts` runs its checks).

## No pop-ups

Singular has no pop-ups: no dialog, alert dialog, sheet, drawer or anything with a backdrop, in the web app or the
kit. A form or a question gets a new page instead, in the same tab with a back link: a tab where the page has tabs
(Plugins: Installed, Browse, Add), else a page under it (`/settings/members/invite`, `/<plugin>/details/remove`;
`ui/src/frame/where.ts`). A remove or delete is a `ConfirmCard` on its page. Menus, selects, popovers that pick
something, tooltips and toasts stay. `packages/singular/test/no-popups.test.ts` fails when one comes back.

## Testing

- CI stays on GitHub's own runners (`ubuntu-latest`): this repo is public, so they cost nothing, and a self-hosted
  runner would let anyone's fork pull request run code on that machine (publishing needs them too, for provenance).
- Node 24: `$HOME/.local/node-v24.21.0-linux-x64/bin` on Elias's machines (the system node may be older).
- After pulling main, run `npm ci` before `npm test`: an old `node_modules` makes every test file fail at import (missing ws, ajv).
- Hand-editing `singular.json` while `singular dev` runs races its watcher (it adds new `plugins/` folders itself): add the folder and let dev list it, or restart dev.
- `npm install` sets git's hooks to `.githooks/` (`scripts/install-hooks.mjs`): a pre-push hook lints the changed
  files and checks the types in a few seconds (`git push --no-verify` skips it once). Types use tsgo, the native
  TypeScript (`npm run typecheck`; `npm run typecheck:tsc` is the old compiler, for a second opinion).
- `node scripts/test-shard.ts 1/1` runs every test file, one per core side by side (`--jobs N`); a file that must run
  alone goes in `scripts/test-alone.json`. `npm test` runs every test one file at a time; `npm run typecheck`. A package's tests run alone with
  `node --import ./packages/singular/src/register.js --test packages/singular/test/<file>.test.ts`.
- The web app (the frame and every screen) is `packages/singular/ui/`, built into `packages/singular/base/ui/dist/`,
  which is committed and ships: after changing `ui/`, run `npm run build:ui -w packages/singular` (a test checks the
  build matches the source). `npm run typecheck:ui -w packages/singular` checks it.
- Tests make throwaway repos in the system temp folder (`test/helpers.ts`; `repo(…, { people: true })` adds Members
  and the Agent connection); `singular dev` in a test uses a port of its own (`--port`), never 4100 (so does
  `singular mcp`, which starts dev itself when none runs). The real mode (everyone signs in) is tried with `serve(loader, port)` from `src/dev.ts` on a `Loader` in mode `"real"`.
- Accounts: `singular dev` starts the vault as its own process (keys in `.singular/vault/`); tests start it in the same
  process with `startVault` and point `SINGULAR_VAULT`/`SINGULAR_VAULT_TOKEN` at it, with a stand-in service on
  127.0.0.1 (`test/accounts.test.ts`). `repo(…, { people: true, accounts: true })` adds the Accounts plugin.
- Public pages, the installed app, nudges and work accounts: `test/public.test.ts`, with a stand-in push service and a
  stand-in company login on 127.0.0.1 (the vault's `pushHosts` lets the stand-in take nudges). A real nudge or a real
  Google or Microsoft sign-in needs a public address and an app entry there: not tried in tests.
- Railway and Stations left the base pack.
- Hosting's tests need no containers: the real mode runs on the embedded database with the vault in the same process.
  The real one never fetches or builds code: CI builds the image on a merge to main, the machine's updater pulls it
  (`hosting.test.ts` checks with stand-in git, docker and npm that it never runs them). A real `deploy` needs Docker:
  try it from a scratch repo with a stand-in registry (`docker run -d -p 127.0.0.1:5077:5000 registry:2`), build and
  push the repo's own Dockerfile there, then `deploy --image 127.0.0.1:5077/<name> --reach private:127.0.0.1:<free
  port>` (never a public address; `--database embedded` for the small shape); run the updater script in its home by
  hand to take a new image. Take it down afterwards (Settings, System, Delete, or `docker compose -p singular-<name>
  down -v` and removing its updater timer (a system unit installed with sudo: remove it with sudo) and `~/.local/share/singular/<name>/`), and the stand-in registry.
- Members and Users sign in through one engine, Better Auth (`src/auth-setup.ts`, `base/members/auth.ts`):
  `test/people.test.ts` and `test/sign-in-engine.test.ts` (old passwords and sessions carried over, recovery codes, a
  reset by mail caught in Mail's mailbox). Agents sign in through the same engine (its OAuth provider, client ID
  documents and API keys): `test/agent.test.ts` (a client ID document through the vault's `docHosts` stand-in; sign-ins
  from before carried over). Its tables come from Better Auth's own generator (`getMigrations`), written into a plugin's
  migration file. A real passkey needs a browser: Chrome's virtual authenticator (the DevTools
  protocol's `WebAuthn.addVirtualAuthenticator`) stands in for a fingerprint.
- Files in object storage: `test/files.test.ts` with a stand-in S3 on 127.0.0.1 (`test/s3.ts`) that checks every
  signature. Backups are age-locked tars: the `age` command opens one (`hosting.test.ts` uses it when it is on the
  PATH, e.g. `~/.local/bin/age`).
- Languages: English only, built in (`packages/singular/messages/en.json`, ICU messages); another language is a pack (a repo's
  `languages/<tag>.json`, a plugin's `messages/<tag>.json`): `test/languages.test.ts`. No word is written in a screen's code
  (`test/hard-coded.test.ts`). The screens test's
  accessibility check drives a real headless browser (Playwright's own, `npx playwright-core install
  chromium-headless-shell`, else the system's Chrome; the test says when it found none).
- Clients (`base/clients/`, `src/clients.ts`, `src/client-new.ts`, `src/login.ts`, the starters in `packages/create-singular-app/`, the
  client package `packages/client/`): `test/clients.test.ts` (the owner's yes, pairing by code, DPoP stations, the
  HTTP door, device orders), `test/starters.test.ts` (client new, the station starter for real, login and call --at)
  and `packages/client/test/`. The desktop (Tauri) and phone (Capacitor) starters need Rust and WebKitGTK, or JDK 21
  and the Android SDK: build them in a scratch repo (`SINGULAR_VENDOR=1 singular new`, then `client new` and `client
  build`), never in a test.
- Code Mode (`search`, `execute`, `show`): `test/execute.test.ts`; the sandbox is `base/agent/sandbox.ts` (QuickJS in
  WebAssembly), its limits in `LIMITS` (a test passes smaller ones to `runCode`).
  Background runs, questions mid-call and files back to agents are tried there too; events to agents (a stand-in
  receiver checks each notice's signature), skills in the shared format, agent links and feedback in `test/agent.test.ts`.
- Triggers (`base/triggers/`): a job runs once its code is in the repo, as the member who started it from a tool
  (`triggers.run`, an event their call told), else as its maker: `test/triggers.test.ts`. A second member there is a
  row put in `plugin_members.members` with the loader stopped; after `loader.start()` again, take Triggers
  anew with `loader.need` (the old ones are of the stopped start).
- The web server routes on Hono (`src/router.ts`, `answer` in `src/dev.ts`); plugin handlers keep Node's req/res and
  read their own body: `test/router.test.ts`.
- Each non-base plugin runs in its own process (`src/isolate.ts`, `src/worker.ts`, `src/wire.ts`): `test/security.test.ts`
  tries every way out. Never put `src/worker.ts` in a `pkill` pattern in the same shell command (it matches itself).
- Admin never goes through an agent link (`base/agent/scope.ts`); groups and Share do.
  `singular audit` (`src/audit.ts`) is tried in `test/command.test.ts`; roll back and groups in `test/plugins.test.ts`.
- Screens in the chat (MCP Apps): `test/chat.test.ts` checks the protocol; `test/connector.test.ts` the full connector
  (a screen's app tools through `search`/`execute`, open screens hearing changes, the deployed site in the chat's page
  with its one-time sign-in and `frame-ancestors`). To see them for real, run the MCP Apps reference host
  (`examples/basic-host` of the MCP Apps SDK, its servers on 127.0.0.1) against a scratch repo's `singular mcp` through
  a small stdio-to-HTTP stand-in; never drive a provider's own chat app in Elias's account. The reference host listens
  on every address by default: change its two `listen(` calls to `"127.0.0.1"` first. It never calls a view's own
  tools: push each view's `AppBridge` onto `window.__apps` in its `newAppBridge` and call `listTools`/`callTool` from
  the page as an agent would. A deployed site in the chat's page needs a real https name: not tried end to end.
