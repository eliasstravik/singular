# Changelog

Every version of Singular, newest first, in the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) shape.
`singular update` prints the entries it moves across. Changes gather under Unreleased; the release workflow raises the
version once, by 0.0.1, and writes each entry from the merged pull requests' titles and those notes.

## [Unreleased]

## [0.1.30] - 2026-12-08

- Security review of sign-in (#40)

- Sign-in review (docs/security.md, The sign-in review): a password still waiting for its code no longer adds a
  passkey; agents no longer read Mail's mailbox or its events secret; a pass's limits hold for a call that comes while
  its plugin reloads; a member hears only the live channels of plugins shared with them; a request whose address names
  another host gets 400.

## [0.1.29] - 2026-12-08

- Named services out of base (#39)

- Services: the base names no outside service. The catalog (Gmail, Google Calendar, Google Drive, Slack, GitHub,
  Linear, Notion, Stripe, Apify, Brave Search) is gone, with its picks on Add service and `services.add { catalog }`:
  add each by its address (`server`, `api` or `graphql`), or as a plugin in your own repo. One added from the catalog
  before keeps working with the tools it had; Gmail's `send_email` and `draft_email` (made in code) are gone, and an
  API from the catalog is not read again. APIs that sign in at the same place share the business's app entry by
  themselves (`appFrom` still names one outright).
- Agent links: the old, hidden way of narrowing a link (plugins, tools or view only set on the link itself) is gone;
  limited passes replace it. On update, a link that reached only some plugins keeps that as its limits (view only too,
  where it only viewed); a link narrowed to some tools, or view only over everything, ends, so nothing reaches more
  than before: make a limited pass in its place (Settings, You, or `tools.agent.make_pass` with `limits`).

## [0.1.28] - 2026-12-08

- Services: an API that signs in with the business's app entry, and a GraphQL API, added without code (#33)
- Call history for agents (#34)
- Fix red main: a user's tool check knows agent.calls is hidden from users; the second-step test reuses the setup code's own step (#35)
- Limited agent passes (#36)
- New owner recipe (#37)
- Schedules without code (#38)

- An API that needs a sign-in, and a GraphQL API, are added without code: `services.add` takes the sign-in and token
  addresses and the rights to ask for (the business's own app entry, typed once on the vault's page, renewed by the
  vault), and `graphql` for a GraphQL API, whose queries and mutations become tools in `search` and `execute`.
- A call history for agents: every /mcp call (search, execute, each tool, background runs) kept 30 days without its contents; each person and their agents read their own (`agent.calls`, Settings, Calls), owners and admins everyone's.
- Limited passes: a pass (an agent link) reaches only the services picked, each account's one locked login and view
  only where set; picked when it is made and changed later on the same pass (Settings, You, Limits;
  `tools.agent.pass_choices`, `tools.agent.limit_pass`), held in search, execute and background runs. Passes from
  before reach everything, as they did.
- `singular owner new <name>`: a new owner's Singular in one go on Railway (repo, project, skills, first sign-in link).
- Skills: `SINGULAR_SKILL_SOURCES` gives a new Singular its skill repos, each added once.
- Saved programs: schedules and webhooks without code. An agent (`triggers.save_program`) or the person (Settings,
  Saved programs) saves a small program and says when it runs: on a schedule in a time zone, or when its own webhook
  address is called (the signature checked first, the secret in the vault). It runs as its person under the pass it
  was saved through, as a background run with the triggers' clock and retries. List, pause, resume, change, delete,
  run now and each run's answer, logs or error. Lasting features still belong in the repo.

## [0.1.27] - 2026-12-07

- A pass for an exe.dev VM: link and key named after it, kept in an exe.dev integration (#27)
- Member login controls (#28)
- Flags test: exe.dev's and Claude Code's own flags in the exe.dev doc (#29)
- Add services without code (#30)
- Skills for agents: the business's own skills, GitHub sources, and pointer skills on a machine (#31)
- Gateway release: plain changelog notes, test lists brought up to date (#32)

This version makes Singular the one door your agents go through to reach the business's tools, logins and skills.

- An exe.dev VM gets its own pass in one step (Settings, You; `singular key vm <vm>`; `agent.make_pass`): a link and
  a key named after the VM, kept in an exe.dev integration so the VM itself never holds the key. New docs page:
  Connect an exe.dev VM.
- Member login controls: a service can be set to use only each member's own login. One switch turns a service off,
  or cuts off a member's logins and agent passes at once. Your logins shows each member their own logins and which
  agents used them, and Activity names whose login, which label and which pass each use took.
- Add a service without writing code (`base:services`), from Settings, Services or `services.add`: pick one from the
  list (Gmail, Google Calendar, Google Drive, Slack, GitHub, Linear, Notion, Stripe, Apify, Brave Search), give a
  tool server's address (it says how to sign in), or give an API description with a key. Its tools show up for the
  people who hold one of its accounts. On in a new repo; `singular enable services` adds it to an older one.
- Skills for agents (`singular enable skills`): the business keeps its own skills in the app. Owners and admins
  (and their agents) add, change and remove them in Settings, Skills; every member's agent finds them beside the
  plugins' skills.
- Skills can also come from GitHub repos (a folder, a branch or tag, a GitHub account for a private repo), read
  again every hour or with Sync now, so one repo can feed every Singular.
- `singular skills sync [--at <address>] [--to ~/.claude/skills]` puts one small pointer skill per skill on a machine,
  so an agent app starts them by itself; `singular skills read <name>` prints one whole.

## [0.1.26] - 2026-12-07

- AGENTS.md: CI stays on GitHub's runners (#25)
- Several app accounts of one kind share one app entry (#26)

- Several accounts of kind app (five Google accounts) share one app entry: typed once, every other sign-in link goes
  straight to the service. Signing in again keeps an account's scope and where it signs in.

## [0.1.25] - 2026-12-07

- The Site: a plugin's own files, a page's own CSP sources, www to the domain (#24)

- The Site: files beside the pages in public/ answer at their own address; a page may widen the policy with its own https sources (`export const csp`); www.<domain> goes on to the domain.

## [0.1.24] - 2026-12-07

- Remove approvals completely (#23)

- Approvals are gone: nothing waits for a person's yes. Singular signs people in and keeps roles, Share and read-only
  links; what a person and their agent do then is up to them, and Activity records it. No Approvals page, count, chat
  cards, `singular call approve`/`decline` or standing yeses. Triggers, clients and plugin permissions run once their
  file is merged. A tool's question mid-call now comes back to an agent as `needs_answer`; it calls again with `answers`.
- Breaking for plugins: `job.waitForYes` is gone (a trigger that used it fails), a tool's `asks` is ignored, and
  `ctx.approved` is no longer set.

## [0.1.23] - 2026-12-07

- Speed: merge to live (#18)
- Releases reach every app: one list of apps, told of each release and next build (#22)

- Merged means live in minutes: every merge to main is on npm at once as a `next` build, and a new repo's "Update
  Singular" workflow takes each one as a pull request that runs its checks and merges by itself
  (`SINGULAR_UPDATE_TOKEN` lets its own checks run). `singular update next` takes it by hand.
- The box builds on a prebuilt base image (`ghcr.io/eliasstravik/singular-base:0.1`): only the repo's lockfile and code
  are left to a build. An older repo's `Dockerfile` can be written again from `singular new`.
- The repo's own application code is `"application-v1"` in singular.json, its pin taken at start: parallel pull requests
  stop clashing on it. Code added from outside keeps its reviewed pin.
- `singular check` fails on a migration changed or removed since the pull request's base, before the live start would.
- The updater watches a new version for its first three minutes and goes back to the old one when it crashes.

## [0.1.22] - 2026-12-07

- Automatic Singular releases (#16)
- Apps on 0.1.20+ start again: the agent migration back as it ran (#17)

- A Singular that ran 0.1.19 or older starts again: 0.1.20 and 0.1.21 changed a comment in an agent migration that
  had already run, so the agent connection refused to start and the box never became ready. The file is back as it
  was, a test now freezes every base migration, and a plugin that fails at start says which and why in the log.

## [0.1.21] - 2026-12-07

- Keys are added in Settings, Accounts: a plugin's Add key leads to the key's own page there
  (`/settings/accounts/key?name=…`), with the field and Save and a way back; Accounts lists every key a plugin needs
  and nobody added yet. A key is one account, for every plugin that names it. In a chat, Add key on a screen's card
  opens the whole Singular on that page.
- Screens in a chat no longer break after an update ("useAddKey is not a function"): the chat's page has an address
  of its own for each build, so a chat app never keeps an old one beside new screens.

## [0.1.20] - 2026-12-07

- The agent connection moves to `<address>/mcp`, the one MCP address of every Singular: its protected-resource
  metadata (`/.well-known/oauth-protected-resource/mcp`), agent links (`/mcp/l/<id>`), named connectors
  (`/mcp/<name>`), file links and the sign-in pages all live under it. A user's own agent connects at
  `<site>/account/mcp`. The old address is gone: an agent app connected before reconnects at the new one.
  `mcp` is now a name no plugin may take.

## [0.1.19] - 2026-12-07

- Add key: a plugin's screen takes a missing key right where it is missing. The kit's `AddKey` is one button; pressed,
  a password field and Save open in its place (no pop-up). An owner or admin saves it at once, straight to the vault
  (never through a tool, an agent or the chat; only "saved" and its last four come back), and the missing state flips
  to connected. A member's press asks the admins. A plugin says how its key is added in `plugin.json`'s new `keys`
  (title, address, header, the hosts it may go to, where a key is made), so where a key goes is never the caller's.
- In a chat app, links that open another page work: every link to a new tab or another site goes through the chat
  app's open-link request (`openLink(url)` in the kit too). A chat app is told the site's own address may be reached,
  so Add key posts there; where it may not, the vault's page opens through the chat app instead.

## [0.1.18] - 2026-12-07

- A plugin's screen no longer shows a box about what it misses (an account or a tool nothing here offers yet), here
  or in a chat. Its details list it as a plain "Needs" row, and a call that needs a missing account still says which.

## [0.1.17] - 2026-12-07

- Screens play video and sound kept in object storage: its address joins the app's content security policy for
  pictures, media and uploads, and a chat app is told it too (`resourceDomains`, `connectDomains`).
- Files on the disk answer a byte range (206), so a player can seek in a video or a sound.
- The kit's icons add a media set: `Clapperboard`, `Film`, `Mic`, `Pause`, `Play`, `Smartphone`, `Undo2`, `Video`,
  `Volume2`, `VolumeX`. The kit's docs no longer say every Lucide icon is there.

## [0.1.16] - 2026-12-06

- Screens in a chat: a plugin's words come with its screen's code, so a tab or a heading never shows a message's id
  (`shop.nav.orders`) while it loads; in the browser too, a screen's script hands over its words first.
- Screens in a chat move between tabs at once: each screen's code is kept once loaded, a plugin's other screens come
  in one trip once it shows bigger, and a tool's last answer shows while it reads again (any change clears them). In a
  stand-in chat app with 600 ms a trip, a tab went from about 1.3 to 2 seconds (seven trips) to a few milliseconds.
- Screens in a chat have no header of their own (no logo, business name or Back): the chat app names the app and
  closes the bigger view itself. Expand stays, at the foot of the card.

## [0.1.15] - 2026-12-06

- Triggers: a job a member starts from a tool (`triggers.run`, or an event their call tells) runs as that member, with
  their rights, no longer as the plugin's maker; the maker's yes to the code still lets it run. A schedule, a webhook,
  an event outside anyone's call, or one a user or a device sets off still runs as the maker. `triggers.jobs` says who
  started each run and who it ran as, Activity's run line and Details say both; a starter who left or lost the plugin
  stops the job instead of it running as someone else.
- A base migration's reworded comment no longer stops a running Singular from starting: its old fingerprint still counts.
- Connecting an agent is one yes: the leftover checkbox texts are gone and the security guide says so.
- The framework comes from the public npm registry: a new repo needs no token and no `.npmrc`, and its checks and image build need no registry secret. A tag on main publishes the packages with provenance.

### Added

- Shared rate limits: a plugin names one in `plugin.json` (`"limits": { "blitz": { "calls": 10, "per": "second" } }`)
  and `ctx.limits.wait(name)` waits its turn. At most that many start in any period across every job and box on the
  database; the rest wait, none fails. A request through the account of the same name (`ctx.accounts.fetch`, a
  `wraps/` tool) waits by itself.
- A trigger may say it does several risky things: `does: ["Spend", "Send"]` for a job that pays for lookups and emails
  the result. Its maker's yes on Approvals names every one (also beside its own `about` words), its Details line and
  `triggers.list` too, and its job may call only tools that do those (or look and change data). One kind, `does:
  "Send"`, works as before.
- Standing yeses: a paid tool says what a call may spend (`asks: (i) => ({ spend })`), and the person can approve it
  with "Don't ask again for this tool", up to an amount a run and a month. Calls inside both run at once, their spend
  counted; above either they ask as before. Approvals lists them under Allowed without asking, each with Revoke
  (`approvals.standing`, `approvals.revoke`).
- The sandbox for plugins: `ctx.sandbox.run({ code, input, functions, id, limits })` runs a program a plugin keeps (a
  saved workflow) with only the functions it gives, by name, and limits per run. Given an id, the run is kept: taken
  up again after a restart or a stop, it gets the answers its calls had and makes none twice. Base plugins:
  `need("sandbox").for(plugin)`.
- Long jobs in slices: `job.slices(name, fn)` and `job.each(name, items, fn, { size })` work through 10,000 rows and
  more a slice at a time. Each slice's end is kept (a failed slice or a restart goes on from there), and about every
  half minute the job steps aside, back on the queue behind what waits, so other jobs run and no run outlasts the
  queue's 15 minutes. `triggers.jobs` shows such a step as `partway`.

## [0.1.14] - 2026-12-04

- A tool's cache in `node_modules/.cache` no longer stops pinning an application plugin or taking an update.
- Add reviewed application pins and portable QuickJS tools with scoped storage, generated forms and per-plugin audit output. Production Node plugins require Bubblewrap. Generated deployments disable npm install scripts.

- Revoke script keys whose IDs start with a dash.
- Use the real owner for script keys made by the server command.
- Ask for approval after the owner joins when a client ships with a fresh project.
- Load draft checks from the installed package.
- The npm package runs compiled JavaScript. CI starts a fresh install and reads and writes a database row.
- Stream backup uploads with backpressure, check the selected copy once, and clear work left by an interrupted attempt.
- Ask agents to retry when the database is temporarily unavailable.
- Check the combined size of plugin replies before encoding them and use the Linux sandbox in dev when it is available.
- Use language packs for the mailbox and hosting notices, and save supported client builds for manual updates.
- Keep chat screens, nudges and plugin switch state shared across copies.
- Bound queries on the embedded database and stream its native backup files.
- Keep sign-in, approval and activity text in the language catalog, and reload packs without a restart.
- Include the web app's third-party licenses and document the plugin interfaces that stay stable.
- Keep health details private, expire approvals, and ask again when a plugin changes its private addresses.
- Client sign-ins cannot hand out new links or keys.
- The HTTP door reserves retry keys before calling a tool, even when requests arrive together. A key belongs to one tool and input.
- Agent sessions, file links, embedded sign-ins and HTTP call limits are shared across server copies.
- Backup archives, Postgres dumps, restores and storage transfers stream through files on disk.
- A candidate update defers data rewrites and tighter constraints until after the replacement also passes its health check.
- Requests, tool failures and failed trigger steps have structured log lines. Audit lists the deployed team's real owner and members.
- A database connection problem during sign-in asks people to try again in a moment.
- Scheduled work has its own queue. Owners and admins can see and retry failed or stuck jobs in Settings.
- New projects follow npm's registry setting and report a failed install as a failure.
- Each command lists its own flags, rejects invalid ports and unsupported previews, and reports malformed plugin files without a stack trace.
- Browser push uses the standard signed-token library.
- Removed obsolete vault and sign-in readers. Backups use the age format.
- App starters ship in their own package. New desktop and phone starters put sign-in credentials in the operating system's store.
- Client files describe the supported apps, stations, connectors and systems.
- A broken or stalled plugin pipe stops only that plugin. Singular bounds messages and call time and restarts failed workers with a delay.
- Connect as yourself with one consent. Plugin code changes go through the team’s repository.


### Added

- Clients: desktop and phone apps, stations, connectors and other programs, each one folder `clients/<name>/` with a
  `client.json` (`client.schema.json`). The owner lets each one in on Approvals, and again when what it reaches
  changes; Settings, Clients lists them, what is signed in through each (End sign-in is a page of its own) and builds.
- Signing in from a client: the system's browser with PKCE, a code typed on `/pair` (stations, the command line), or a
  key. A station acts as itself (`kind: "device"`, its place), calls only `places.devices.tools`, and its tokens are
  tied to a key that never leaves it (DPoP).
- The HTTP door: `POST /api/v1/tools/<plugin>/<tool>`, `GET /api/v1/openapi.json` (OpenAPI 3.1, only what the caller
  reaches), `GET /api/v1/approvals/<id>`; problem details, `Idempotency-Key`, `RateLimit` headers, origins per client.
  A tool may say what it answers (`output`).
- Device powers: `"permissions": ["device:<power>"]`, the owner's yes, a client's `offers`, and
  `ctx.devices.send(device, power, input, { within })`, which fails at its time.
- `@eliasstravik/singular-client` (`packages/client`): sign in by browser, code or key, typed tools, Live with a
  token, a queue for no signal, kept answers, and a station's orders.
- `singular client new|list|types|offer|build|dev`, with starters for a station (Node), a desktop app (Tauri 2) and a
  phone app (Capacitor), and the build file `.github/workflows/clients.yml`. `singular enable clients`.
- `singular login <address>`, `singular logout`, and `singular call --at <address>`: the command from any computer.
- Builds handed over to the business's own Singular (`clients.release`), downloaded from `/get/<name>`.
- Live takes a client's token (a header, or a subprotocol from a web view).

- `singular rollback` puts the real one back on the version before the last update and holds that version until
  `singular rollback --resume`; the newest before-update backup is named.
- Plugin permissions: a plugin asks for more in its manifest (`"permissions": ["local-network"]`), the owner says yes
  once on the Approvals page, the wall opens exactly that much, and Activity says so.
- `singular new acme --with users,live` and `singular enable users|live`.
- Language packs: a repo's `languages/<tag>.json` (the frame's messages, translated) and a plugin's
  `messages/<tag>.json` make a language there to pick; `ui.languages` lists them.
- `/_singular/ready` answers 200 once the database answers; every answer carries an `x-request-id`.
- `SINGULAR_ALERT_URL`: a failed backup, update or start is posted there as JSON, and owners are mailed.
- `singular deploy --copies N` (1 to 8, on Postgres): N copies of Singular's box behind the web proxy, jobs once
  across them. `SINGULAR_MEMORY` sets a box's memory (2g by default; the vault has 1g).
- A run book for the real one: `docs/operate.md`.

### Changed

- **Breaking:** Users and Live are off in a new repo (add them with `--with` or `enable`). Repos made before keep them.
- **Breaking:** English is the only language built in. Swedish left; make it again as a pack if you used it.
- **Breaking:** a plugin's migration files are numbered (`migrations/001-start.sql`) and run through node-pg-migrate,
  whose ledger carries over the ones already run; a new file that comes before one already run is refused.
- **Breaking:** a plugin may not reach an address on this machine or a private network, even a listed one, without
  `local-network` and the owner's yes. An address with a name and password in it is refused.
- On a server each plugin signs in to Postgres as its own login with its own pool, its process walled by bubblewrap;
  its SQL may not make functions, triggers or temporary tables, and a statement runs at most 30 s.
- A draft plugin's code (its checks included) never runs before its person's yes.
- An agent's program runs on a thread of its own, ended from outside when it overruns; a plugin message that is not
  the pipe's shape ends that plugin's process, not the app.
- Jobs (trigger runs, mail, agent background runs, event notices) run on pg-boss: once each, across boxes.
- Updates take a backup and read it through before anything changes, run adding migrations only until the new version
  answers, and roll back cleanly. Before-update backups are kept (the last 3, besides 48 hours of the rest). A restore
  checks the backup opens before it stops anything.
- While the database is away, pages answer 503 with Retry-After; a stop lets running requests finish (20 s).
- The vault file is locked with libsodium's secretbox (an older file opens once and is locked again); code app codes
  come from @oslojs/otp.
- No promise of official plugins: what left the base pack may come back as a plugin, added like any other.
- The packages are ready to publish to GitHub's private registry (`publishConfig`), with a guard until a release.
- **Breaking:** a plugin's `ctx.mail.send` works only from a tool that says Send or a trigger, at most
  `SINGULAR_MAIL_HOURLY` (200) an hour per plugin. A mail stuck in "sending" is taken again after 2 minutes.
- A restore goes into a new database and is swapped in by name: one that fails half way leaves the running one as it was.
- A screen bundles only its own plugin's files; a part the kit does not have is refused by name at build.
- Sign-in: ten wrong passwords for one address no longer lock out other addresses from the same network; a reset
  has its own limit; the `next` address stays on this site; making someone Admin ends their sessions.
- The vault takes webhook bodies up to 2 MB, and dev starts it again if it stops (up to 5 times).
- Singular's box runs as a plain user with no capabilities, a seccomp profile and a read-only root; logs are capped.
- Every dependency is pinned to an exact version.
- Every word on a screen comes from `messages/en.json`; a check fails on a word written in a screen's code.
- A plugin's process that stops says why; plugin tools run when the framework is installed from a registry.

- Agent sign-in moved onto the sign-in engine (Better Auth's OAuth provider, its client ID document part and its API
  keys) for Members, as Users already were: registering apps, client ID documents, the "Let it in?" page, tokens that
  carry their agent link, narrow links and script keys. Apps, sign-ins and keys from before carry over the first time
  Singular starts (same hashes, so nothing signs in again; an app that named itself by a client ID document signs in
  once more). The old `/agent/register`, `/agent/authorize` and `/agent/token` addresses still answer.
- Recovery codes are the sign-in engine's backup codes (Better Auth's two-factor part, its own sign-in step off):
  kept encrypted, each taken out as it is used. Making new ones asks for the password first. Codes made before still
  work until new ones are made.
- Work-account sign-in (Google, Microsoft, a company login) is checked by openid-client in the vault instead of our
  own code: the secret and the trade stay in the vault, the same answers as before.
- The web server routes on Hono (through `@hono/node-server`) instead of hand-written path checks: its own names
  only, the status, the command's way in, the Site's name and every plugin's address (the longest first, the next
  one trying when one passes) are Hono routes, with the same answers as before. Plugin pages still answer on Node's
  own request and response, and read their own body. Cookies are read by Hono's cookie reader: of two with one name
  the first counts, and a value that does not decode is left out instead of failing the page.

## [0.1.13] - 2026-12-02

### Added

- One standard box: a new repo has one `Dockerfile`, and its checks workflow builds and pushes the image to GitHub's
  private container registry on every merge to main. On a machine you own the updater pulls the new image, takes a
  backup, runs the migrations, starts it beside the old one and switches only once it answers, keeping the one before
  for roll back. The vault is the same image (`SINGULAR_ROLE=vault`). `deploy --database embedded` is the small
  shape without a Postgres box; `--image` names the registry.
- Settings, Users (the list with search, one user's page, a copy of their data, block, erasing on its own page, the
  settings) and Settings, Mail (how it is sent, the last mails, the mailbox, the do-not-send list).
- Mail's named senders: `mail.set` takes `sender` (`json`, `resend`, `postmark`), each a small file that shapes the
  mail the service's way. Members' invitations and reset links go out through Mail.
- Files in object storage (the S3 API), as an option beside the data folder: `SINGULAR_FILES_S3` with its key. Signed
  addresses let a browser send a big file straight there and fetch it from there (`ctx.files.uploadLink`, `done`,
  `link`; on the disk Singular signs its own). Backups, a user's copy of their data and erasing reach it; a restored
  backup's files go back to it at the next start.
- Languages and local formats: message files in the ICU format (FormatJS) for the frame (`messages/<lang>.json`) and
  each plugin; each person picks theirs in Settings, You (or Automatic: their browser's, then the business's, set in
  Settings, Business). Dates, numbers and money by the platform's own Intl, in the person's region's way. English and
  Swedish ship; a missing message is English's. Site pages take the visitor's language. No fixed `en-GB` is left.
- The kit's `DatePicker`, `DateRangePicker` and `Calendar`, and charts (`ChartContainer` with Recharts' parts), in
  shadcn's look; drawn on Site pages too.
- Team rows by place: a table rule `"members": "place"` (column `place_id`) lets a member reach only the rows of
  the places they are in; a group can be marked as a place (`members.group_place`, the group's page).
- An accessibility check (axe, in a real headless browser) on every frame screen, a plugin's screen, the sign-in
  page and every kit part; nothing serious may be found. `Kbd` reads clearer.
- Weekly, grouped dependency update pull requests for Singular's own repo (Dependabot).
- Skills through the protocol's skills extension (`io.modelcontextprotocol/skills`: `skills/list`, `skills/get`), as
  well as resources.
- Activity keeps its lines for a set time: a year unless the owner sets another, or for ever (`activity.keep`, a
  pick-one list in Settings, Activity); older lines are cleared within the hour.

### Changed

- Members sign in through the same engine as Users (Better Auth), on the members table itself: the same ids, so
  nothing that names a member changes. New: passkeys, recovery codes for the second step (Settings, You), and a reset
  link by mail from the sign-in page (`/sign-in/forgot`, through Mail). Nobody is signed out by the move: a password
  set before is checked in its old form and made again in the engine's form at the next sign-in, and a browser signed
  in before keeps its session, moved on its first visit. The code app's secret stays in the vault. The session cookie
  is now `singular-member.session_token`. Users and Members share one setup (`src/auth-setup.ts`). Browsers make
  no passkey for a bare address (127.0.0.1): there none is offered; at localhost or a domain they work.
- Words that are true again: nothing says a change reaches the real one within a minute or that an update is one line
  in the lock; a test fails if they come back. The empty search shows each tool's whole first sentence.
- docs/security.md says plainly what the plugin wall stops and what it does not: the pull request and the person's
  yes are the real gate.
- Backups are a plain tar locked with age (the passphrase): `age -d` then `tar -xf` open one without Singular.
  Backups made before still open and restore. The monthly restore check now restores the database into a scratch
  database and drops it.
- `plugin.json` is a published JSON Schema (`plugin.schema.json`, in the package) and is checked with Ajv; point
  `"$schema"` at it for an editor's help.
- Standard webhook signatures are made and checked with the Standard Webhooks library, inside the vault where the
  secret is kept.
- The command line reads its flags with Node's own reader (`parseArgs`).
- A tool server an account wraps is reached with the official MCP SDK's client (protocol 2025-11-25), through the
  vault as before.
- Plugin SQL is read with Postgres's own parser (libpg-query) and refused by statement kind and function name, so
  quoting or a schema prefix cannot hide a name (`pg_catalog."set_config"` is now stopped by Singular itself).
- Schedules are read by a cron library that knows time zones (croner): across a daylight-saving change a schedule
  fires once.

### Removed

- The real one no longer fetches main every minute or builds itself on the machine (`hosting.follow`, the repo on the
  machine, `SINGULAR_ORIGIN`, `SINGULAR_FOLLOW_FIRST`): the image is the whole of it.
- Railway and Stations left the base pack: a host runs the one standard box with settings. Their old code is at the
  git tag `before-railway-station-removal`; Stations is to come back as an official plugin.

### Security

- Backups are packed and opened with tar 8.0.5: every 7.x had known holes in opening archives (links that reach
  outside the folder, forged headers).

## [0.1.12] - 2026-12-02

### Added

- New versions come from GitHub's private package registry: a new repo's `.npmrc` points the package's scope there,
  `singular update` and the daily "a newer version is ready" check ask it, and update prints these entries.
- `singular migrate`: the host's step before a new version takes over (every migration, every plugin loads).
- An agent may start adding an account (`accounts.add`, `accounts.again`), each with the person's yes; the key is
  still typed only on the vault's own page.
- Checks on every pull request: a new repo gets `.github/workflows/checks.yml`.
- Backups copied off the machine (`SINGULAR_BACKUP_S3`), both copies kept 7 daily, 4 weekly, 6 monthly; a monthly
  restore check, and `singular backup --check`.
- `singular vault rotate`: a new unlock key for the vault, every stored sign-in locked again with it.
- `docs/settings.md` (every setting) and `docs/reference.md` (every field of `ctx` and `job`).

### Changed

- On Railway the box holds the code and every merge to main builds it; migrations run before it takes over; deploy
  writes `.railway/railway.ts` (Railway's current format) in place of the retired `railway.json`.
- A plugin saved on the real one becomes a branch and a pull request; the real one never changes its own code, and
  the vault refuses any push to main.
- `search` with no words lists every tool by name and one line; approval cards have short titles.
- `singular.lock` no longer repeats the base's version: it is read from `package.json`.
- Each trigger job runs once with several boxes on one database (claimed with `for update skip locked`); setup and
  each plugin's migrations take a lock.
- The agent connection runs on the official MCP SDK (Streamable HTTP and stdio); a question can be asked in the chat
  itself; agent apps sign in with a client ID document.
- Rate limits live in the database (they survive a restart and hold across boxes); HSTS on https; HEAD answers;
  the real one logs JSON lines.
- Tool input is checked with Ajv: every JSON Schema keyword works, still said in plain words.

### Fixed

- Singular answers only to its own host names: a page on another name pointed at 127.0.0.1 gets nothing.
- Rolling back across a save that added a skill.
- `deploy --workspace` and `--keep-sign-in` are accepted.
- The checks pass on Node 24: tests run with `--no-wasm-code-gc`, which keeps a V8 bug in freeing WebAssembly code
  (nodejs/node#66366) from crashing a test file at random.

## [0.1.11] - 2026-12-01

### Added

- The launch pass: security review, the agent plugin, the docs served through `search`.

## [0.1.10] - 2026-12-01

### Added

- Public pages and the installed app, nudges and work accounts.

## [0.1.9] - 2026-12-01

### Added

- Triggers (schedules, events, webhooks, durable steps) and Activity.

## [0.1.8] - 2026-12-01

### Added

- Accounts and the vault.

## [0.1.7] - 2026-12-01

### Added

- Hosting: deploy, backups, restore, update.

## [0.1.6] - 2026-12-01

### Added

- Plugins: add, remove, build through the agent connection.

## [0.1.5] - 2026-12-01

### Added

- The screens.

## [0.1.4] - 2026-12-01

### Added

- Members, approvals and the agent connection.

## [0.1.3] - 2026-12-01

### Changed

- Renamed to Singular.
