# Agents

Singular has no agent inside. People use the agent they already have, through one plugin and the `singular` command.

## The agent plugin

Written once in the shared agent-plugin format (Agent Plugins 1.0) at the source repo's root, and repacked for the
agent apps that use their own:

| File | For |
| --- | --- |
| `plugin.json`, `mcp.json`, `skills/singular/` | the shared format |
| `.claude-plugin/plugin.json`, `.mcp.json`, `commands/setup.md` | Claude and Claude Code |
| `.codex-plugin/plugin.json` | ChatGPT and Codex |

It holds one skill (set up, build, use, look after; the same skill each Singular serves from its own version) and one
connection. As shipped, the connection starts `npx --no-install singular mcp` in the folder the agent works in: a
business's repo. `npm run agent-plugin` repacks the files after `plugin.json` changes; a test checks they match.

**For a whole team**, make a copy pointed at the business's own Singular and set it as installed for everyone in the
agent app's organization settings; each person signs in as themselves:

```
npm run agent-plugin -- --address https://acme.example --out ../acme-agent-plugin
```

Three ways to get Singular, same result: the plugin; the skill alone (any agent with a shell); or only the address,
added to the agent app as a remote tool server (the connection then serves the skill through `search`, as resources
at `skill://<name>`, and through the protocol's skills extension, `io.modelcontextprotocol/skills`: `skills/list` gives
each skill's `skill://<name>/SKILL.md` with its header and every file with its digest, `skills/get` one of them).
Tool servers an account wraps (`wraps/`) are reached with the same SDK's client, at the newest version it speaks.
So are the services added at runtime ([services.md](services.md)): their tools are `services.<name>_<tool>`, found by
`search` and run by `execute` like any other, for the people who hold one of the service's accounts.

## The connection

`<address>/mcp`, the standard MCP connection (Streamable HTTP; `singular mcp` on standard input and output), built on
the official MCP SDK. The agent app registers itself, or names itself by its client ID document (an https address
whose small JSON page gives its name and return addresses; the sign-in page shows that host beside the name), and its
person says yes once in the browser (OAuth 2.1 with PKCE);
the sign-in engine (Better Auth's OAuth provider, the same one Members and Users sign in with) is the authorization
server at `<address>/sign-in/api` (its metadata also at `<address>/.well-known/oauth-authorization-server`), and
`/mcp` is the protected resource. Tokens are opaque and kept only as hashes; each sign-in's consent names its agent
link, so every token carries what it may reach. A script's key (`tools.agent.make_key`) is the engine's API key, tied
to one link.
From then on the agent is that person: same role and shares. An agent sees three tools, the Code Mode
way: `search`, `execute` and `show`. Every other tool is a plugin's, found with `search` (as a typed function:
`tools.notes.add(input: { text: string })`) and called from a program in `execute`. Every call runs at once, as the
person: nothing waits for a yes. Each tool still says what it does (View, Edit, Send, Spend or Delete): Activity names
it, and a read-only or narrowed link reaches only some tools. An agent checks with its person before a send, spend or
delete they did not ask for.

## Call history

Every call an agent makes through `/mcp` is one row in the call history: `search`, `execute`, `show`, each tool a
program calls (by `call` too), and a background run's end (`background run`, its whole length). Each row says who,
through which pass (the link's name, the app that signed in, the key, or "This machine's agent" for `singular mcp`),
which tool and service (a service's name in Services, like `mail` for `services.mail_send`; any other tool's plugin),
the logins it used (as Accounts names them, "Google · work"), ok or failed with the error (its code and message, cut
at 300 characters), how long it took and when; a background run's rows carry its job. Never what went in or came out.
The chat page's own tools (`screen`, `opened`, `next`, `embed`) are not written. Rows are kept 30 days, then cleared
within the hour.

Each person reads their own calls in Settings, Calls (next to Activity), and their agents read them with
`tools.agent.calls({ pass, service, tool, failed, since, until, before, limit })`, newest first, 50 at a time (pass the
last `id` as `before` for older ones; `pass` is a pass's id or name). Owners and admins read everyone's
(`everyone: true`, or one person's with `member`). Every pass reaches `agent.calls`, a narrow one too, but a pass
limited to some plugins or tools reads only its own calls, whatever it asks. Activity stays the record of changes,
sends, spends and deletes, for owners and admins; the call history adds the views and the failures, for everyone.

## Agent links

The person signs in to the running app and allows the connection to use it as them. Their current role,
shared plugins and record permissions apply to searches, calls and screens.
A pass narrows only by its limits (below); the old way of narrowing a link itself is gone (the changelog says how it carried over). Code changes go through the team’s GitHub repository.

A named link for a machine can be made with `tools.agent.make_link({ name, days })`. Its address is
`<address>/mcp/l/<id>`. The person using it signs in with their own account.

`tools.agent.connections()` lists each agent app signed in (its link, what it reaches, its last use) and the links
made ahead; `tools.agent.revoke({ connection })` ends one app's sign-in at once, `tools.agent.revoke({ link })` a link
and every agent through it. Settings, You shows the same, with Revoke.

## Limited passes

A pass is an agent link made ahead (with its keys, and every agent app signed in through it). Made with no limits it
reaches everything its person reaches, as every pass made before limits did. Limits are picked when it is made and
changed later on the same pass, with no new link or key: Settings, You, Agent links, Limits (or New pass, New agent
link: **Only the services I pick**). A change holds at once for every agent through it, its next search, its next call
and its background runs going now.

- **Services**: only the ones ticked. A service is a plugin of the business's (`notes`), an added service
  (`services.mail`, one choice each), or a part of Singular itself (`members`, `accounts`, `skills`, …). Its tools,
  screens, events and skills are all an agent sees of it; the rest are not in `search` and are refused in `execute`.
  Every pass still reads skills (`tools.agent.skills`), sends feedback, reads its own calls (`tools.agent.calls`)
  and `tools.members.me`.
- **One login per account** (a lock, not a default): its calls use only that login, whatever the agent asks; a call
  that picks another (`as: "home"`) is refused with `not_allowed`. Different from `runsAs`, which only sets the login a
  call uses when it picks none.
- **View only** per service: only its tools that view.

`tools.agent.pass_choices({ link? })` lists what can be picked (each service, the accounts it uses, the person's own
and everyone's logins for each, and whether it changes anything), and with `link` that pass's limits now.
`make_link`, `make_pass` take `limits: { services, logins, viewOnly }` (logins by label or id) and
`tools.agent.limit_pass({ link, limits })` changes them (`null`: everything again). Making or changing a pass is for
the person's own browser or `singular mcp` on the repo's machine, never through an agent link: an agent cannot widen
its own pass. The same shape and checks (`base/agent/limits.ts`) are what any other place that limits an agent uses.

## The business's own skills (base:skills)

Skills an agent follows that belong to no plugin (how the business writes its weekly report, a client's tone of
voice) live in the app itself, not in a folder: turn the part on with `singular enable skills`, commit it, and
Settings, Skills lists them. Each is a skill in the shared format: a name (lower case letters, digits and dashes,
never `singular`, `using-singular` or `docs`), when to use it, the know-how in Markdown, and any other text files
beside it (`references/order.md`). They are kept in the app's database, so they live on the real one and are backed
up with it; a change is live at once, with no merge.

- **Agents get them** the way they get a plugin's: `search` lists each by its own name (no plugin before it) and
  `search({ read: "weekly-report" })` gives it whole (`"weekly-report/references/order.md"` one of its files); MCP
  resources at `skill://weekly-report`, and the skills extension (`skills/list`, `skills/get`). An agent on a VM or
  in a chat app that adds the Singular as a tool server finds the same skills everywhere.
- **Who**: every member (and their agents) reads them; guests, users and a link that does not reach `skills` never
  see them. The owner and admins add, change and remove them, in Settings, Skills or through tools, since every
  agent follows what a skill says: `tools.skills.list()`, `tools.skills.get({ name })`,
  `tools.skills.save({ name, description, body, files })` (or a whole SKILL.md as `text`; a file set to `null` goes;
  `was` renames one) and `tools.skills.remove({ name })`. Each change is a line in Activity.
- **Skills from GitHub repos.** A skill kept in a repo reaches every agent by itself: add the repo as a source
  (Settings, Skills, Add a repo, or `tools.skills.add_source({ repo: "acme/skills", folder: "skills", ref, account })`).
  Every folder with a `SKILL.md` under that folder (the whole repo when none) becomes a skill here, with the text files
  beside it, at that branch or tag (its default branch when none). A public repo needs no account; a private one names
  a GitHub account in Settings, Accounts allowed to `api.github.com` (`account: "github"`, or `"github:work"` for the
  one labelled work). Each source is read every hour (only when its newest commit changed) and at once with Sync now
  or `tools.skills.sync({ source? })`; `tools.skills.sources()` says when each was read, what it gave and what went
  wrong. A repo's skills are changed in the repo, never here; a name the app or another source already has stays
  theirs (the source says it left one out); `tools.skills.remove_source({ source })` stops one and its skills go. The
  same repo can be a source of every Singular you have: your own general skills reach each owner's agents, beside
  that owner's own. A new Singular can start with its sources from the `SINGULAR_SKILL_SOURCES` setting
  (`owner new` writes it, [new-owner.md](new-owner.md)): each is added once, so one removed here stays removed.
- **Skills that start by themselves.** An agent app such as Claude Code starts only the skills it finds on its own
  machine, by their description; a tool server's skills it reads only when told. `singular skills sync` writes one
  small pointer skill per skill the Singular serves (the plugins', the business's own, Singular's; not the docs) into
  `~/.claude/skills` (or `--to <folder>`): the real one's description, and a line saying to read it whole through the
  connection (`search({ read })` or `skill://<name>`). Run it in the repo, or on any machine signed in with
  `singular login <address>` as `singular skills sync --at <address>`; on an exe.dev VM, `--at` its integration's
  address, which adds the VM's pass ([exe-dev.md](exe-dev.md)). Each pointer is named `<business>-<skill>`
  (`--prefix` another start) and may name the agent app's own name for the server (`--server singular-acme`). Run it
  again to refresh: changed ones are rewritten, gone ones removed, and a folder it did not make (no
  `.singular-pointer` in it) is never touched. `singular skills read <name> [--at <address>]` prints one whole, for a
  machine with no connection set up. Both use `tools.agent.skills({ read? })`, which any agent can call too.
- **Moving skills over** from another place: an agent reads each SKILL.md and its files there and saves them here
  with `tools.skills.save({ text, files })`, one call each.

A skill only for one plugin's users stays in that plugin's `skills/` folder (it follows the plugin's share).

## Keys for scripts and devices

A script, a CI job, a phone app or a headset that cannot sign in in a browser uses a key. A key is always tied to one
link made ahead and acts as its person through that link only: `tools.agent.make_key({ link, name, days })`, or on the machine `singular key new <link id> --name CI [--days 30]`. On a real server
the machine command uses the server's signed-up owner. It is shown once,
kept only as a hash, and ends (90 days unless set, at most a year). Send it as `Authorization: Bearer <key>` to the
link's address. Keys show among the agents signed in (`singular key list`, Settings, You); `singular key revoke <id>`
or `tools.agent.revoke({ connection: <id> })` ends one at once. A key without a link is refused.

An agent on an exe.dev VM gets a pass: a link and a key named after the VM in one step (`tools.agent.make_pass({ vm })`,
`singular key vm <vm>`, or Settings, You, New pass for an exe.dev VM), with the key kept in an exe.dev integration so
the VM never holds it: [exe-dev.md](exe-dev.md).

## execute: the sandbox

`execute({ code })` takes a JavaScript async function, like `async () => tools.notes.add({ text: "Hi" })` (a bare
expression or a body with `return` works too), and runs it in QuickJS, a JavaScript engine compiled to WebAssembly:
its own engine and memory, a fresh one for every run, with nothing of Singular's process inside it. The program
sees only `tools.<plugin>.<tool>(input)` (and `call("plugin.tool", input)`) and `console.log`: no
network, no files, no modules, no timers, no `process`. Each tool call leaves the sandbox and runs on Singular's side
as the person, through every guard (Share, role, the input's schema). Limits per run: 5 minutes, 64 MB of memory, 1,000
tool calls, a program of 50,000 characters, and an answer of 24,000 characters (past it, the answer is cut and says
so). A refusal is an error the program can catch (`e.code`, `e.detail`); uncaught, it is `execute`'s answer.

A tool can ask the person something small mid-call (`ctx.ask`). An agent app that can ask in the chat itself (MCP
elicitation) gets the question there, and the call goes on with the answer in the same `execute`. Else the call fails
with `needs_answer`, its `detail.question` being `{ key, question, fields }`: the agent asks its person and calls again
with the answer, `tools.<plugin>.<tool>(input, { answers: { [key]: { field: value } } })`.

Feedback on Singular itself: the person writes it in Settings, You, and presses Hand to my agent; or an agent calls
`tools.agent.feedback({ text, kind })` itself. It answers a prompt for the agent, which files an issue in the repo
`singular.json` names as `"feedback": "owner/repo"` (by default, Singular's maker's), with the code host's own tool
as the person. Nothing is sent from Singular; the issue holds only the words, the version and the person's role.

Pictures and files come back too: when a program returns a file a tool saved (what `ctx.files.save` gives), a picture
or a sound up to 1 MB comes to the agent as itself, beside the text, and any other file as a link that works for 15
minutes.

An agent can hear what happens instead of asking again and again (the protocol's draft events extension, in
`capabilities.experimental.events`): `events/list` names what it may hear (`job.done` and each
plugin's own events as `<plugin>.*`, within its link), `events/subscribe` with `{ address, secret, events?, ttlSeconds? }`
starts a subscription that ends by itself (a day by default, a week at most), and `events/unsubscribe` ends one.
Each notice is a POST of `{ id, subscription, event, at, data }` signed the standard webhook way with the agent's
secret (`webhook-id`, `webhook-timestamp`, `webhook-signature`). Notices go only to an https address on a host the owner
or an admin allowed in the browser (`agent.event_hosts`, never through an agent).

Longer work runs in the background: `execute({ code, background: true })` answers `{ job }` at once, and `job(id)` in
a later program reads its state, answer, logs and how many tools it called. A background run goes on for up to an
hour. When Singular restarts mid-run, it picks the run up from its start, answering each tool call it made before from
its record, so no tool runs twice.

`npx singular mcp` is the same connection on standard input and output, as the person on the computer. It goes
through the dev running for the repo, or starts dev itself when none runs (and stops it when the agent app ends the
connection): one copy, so every connection sees the same data and drafts, and a file changed in the repo reloads as it
does in dev. Its links are whole addresses; `npx singular dev --address https://…` makes them the one other devices use.

## Saved programs: schedules and webhooks without code

An agent (or the person, in Settings, Saved programs) saves a small program for the sandbox and says when it runs: on
a schedule, in a time zone, or when its own webhook address is called. Nothing goes into the repo and nothing waits
for a yes.

```js
async () => tools.triggers.save_program({
  title: "Morning summary",
  schedule: "0 9 * * 1-5",            // every weekday at 09:00
  timeZone: "Europe/Stockholm",       // default: the business's
  code: "async () => { const open = await tools.crm.open_deals(); return { open: open.length } }",
})
```

- **When**: `schedule` takes the five fields every agent knows (minute hour day month weekday). `webhook: true`
  instead gives it an address, `<address>/_hook/triggers/<id>`, signed the Standard Webhooks way; a sender with its
  own scheme gives `webhook: { header, algorithm, encoding, prefix?, timestamp? }` as a trigger does. The signature is
  checked before anything else, and one delivery runs once. The secret is the vault's: no tool shows it. The person
  presses Secret in Settings, Saved programs, which opens the vault's own page to see it once or paste the sender's.
  The program gets what came in: `async (input) => …`, `input.body` and `input.headers`.
- **As whom**: it runs as the person who saved it, under the pass they saved it through, as that pass is when it
  runs: narrowed, the program can do less; ended (revoked, or the person cut off), it stops at once and says why.
  Saved in the browser, it reaches what the person does. New code takes the pass that sent it; a new title, time or
  time zone keeps the pass it had. A trigger's job does not save programs.
- **Each run** is a background run (up to an hour, 1,000 tool calls, 64 MB): `job(id)` in a program reads it, and
  the person's agent hears `job.done`. A failed run is tried again with growing waits, five times; the tool calls
  it made before come back from its record, so only the call that failed and those after are made again. After the
  last try it stops, and a line in Activity says why.
- **Look after them**: `triggers.programs` (your own; the owner and admins see everyone's), `triggers.program`
  (one, with its code), `triggers.program_runs` (its latest runs: answer, logs, error), `triggers.run_program` (now,
  once), `triggers.pause_program`, `triggers.resume_program`, `triggers.delete_program`, and `save_program` with
  `id` to change one. At most 50 a person. Guests and users have none.

A saved program is for a small job that recurs. A lasting feature (its own table, screens, steps that wait, a check
that tests it) belongs in the repo, as a plugin's trigger: merged means live there too.

## A plugin's programs: ctx.sandbox

The same sandbox runs a plugin's own programs: a small JavaScript program the plugin keeps as data (a saved workflow,
a rule a person wrote), run with only the functions the plugin gives it. A base plugin reaches it with
`need("sandbox").for(plugin)`.

```ts
const ran = await ctx.sandbox!.run({
  code: saved.code, // async (row) => { const boss = await lookup("headOfSales", { domain: row.domain }); return { boss: boss.name } }
  input: row, // what the program is called with
  functions: { lookup: (what, input) => …, add: (table, row) => … },
  id: `${saved.version}:${row.id}`, // keep the run: taken up again, no call is made twice
  limits: { ms: 60_000, calls: 20 },
})
if (ran.ok) use(ran.result)
else ran.error // { code, message }: too_long, too_many, too_big, failed, or a function's own refusal
```

- **Only what it is given.** The program sees its functions, as globals by their names (a plain name, not one of the
  engine's own), and `console.log`; not `tools`, `call` or `job`, no network, files, modules, timers or
  `process`. Each call leaves the sandbox and runs in the plugin's own code with the program's arguments (JSON); its
  answer goes back as JSON. A function's error reaches the program with its `code`; uncaught, it is the run's error.
- **Limits per run**, each at most the sandbox's own: `ms` (default 5 minutes, at most an hour), `calls` (at most
  1,000), `memory` (at most 64 MB), `answer` (at most 24,000 characters; past it the run fails with `too_big`). The
  program's text is at most 50,000 characters.
- **Kept runs.** Given an `id` (the plugin's own; another plugin's id finds nothing), each call's answer is written
  down as it comes, in order. Run again with the same id, code and input, the run starts from the top and each call
  it made before is answered from that record, not made; it goes on from where it stopped. A finished run gives its
  answer again (`kept: true`) without running. The same id with another program or input is refused: a new version
  gets a new id, or `forget(id)` first. `made` and `replayed` on the answer count the calls of this run.
- **Stopping mid-way.** A function that throws an error with `code: "stopped"` ends the run where it is (that call is
  not written down) and `run` throws it: run it again with the same id to go on. So does anything thrown that is not an
  Error (a trigger's `wait` inside a function) and Singular stopping (`not_running`); in a trigger, put
  the run in a `job.step` and it is taken up when the job runs again.
- **What is made again.** Only a call that failed, or one still going when the run stopped: make a function safe to
  call twice (a paid lookup checks what it already has), or let it end the run before it spends. A program that, taken
  up again, calls something else where it called before (a clock or a random number in what it sends) fails rather
  than make a call twice.
- Kept runs and their calls go after 30 days.

## Screens in the chat

Where the chat app shows screens (an MCP App), `show` and `execute` name one page, `ui://singular/app`
(`text/html;profile=mcp-app`). `show` puts a screen there: `"plugins"`, a Settings section (`"members"`,
`"accounts"`, `"system"`, `"activity"`, `"settings"`), or a plugin's (`"notes"`, `"notes.list"`, opening on the same
first screen as its page in the web app). The page's own tools, `call` (the person's clicks), `screen`,
`opened`, `next` and `embed`, are marked for the page only (`visibility: ["app"]`) and listed only to an agent app that
says it shows MCP Apps when it connects (the `io.modelcontextprotocol/ui` extension), so an agent never sees them. The
person's clicks in it run as them through the connection. Where it cannot show screens, the answer is a
short text with the whole address to open.

### A screen's own tools (app tools)

An open screen offers tools for what is on it, the MCP Apps way (the page answers the chat app's `tools/list` and
`tools/call`, and says when the list changes, as the screen does):

- **Its plugin's tools, scoped to it**, with no work from the plugin's maker: `suggestions.done`, `notes.add` and so
  on. Opened on one record (`show({ view: "deals.card", input: { id: 7 } })`), a tool that takes that field gets it
  from the screen: "edit this row" needs no id.
- **The screen's own**, added with the kit's `useAppTool` for what only the screen knows (filter the list, pick a row,
  go to a tab). The Example plugin's list offers `filter`.

Each runs in the screen, as the person, through `call`, through every guard (roles, Share, read-only links); nothing
waits for a yes. The screen reads again after it.

The same tools reach an agent that sees only `search`, `execute` and `show`, in every chat app: the page tells Singular
what it shows and its own tools (`opened`), `search` lists them as `tools.screen.<name>(input)` (with the screen's
title), and a program calls them like any tool; the page picks the call up (`next`, a short wait it repeats while it is
in sight), runs it, and the program gets its answer (at most 20 seconds). An open screen also hears through `next` when
an agent changed something with any tool, and reads again: the person sees the agent's work as it happens. A screen's
plugin tools need no `tools.screen` name: the agent calls `tools.suggestions.done(…)` and the screen shows it.

### Bigger: full screen or a side panel

Each screen has Expand, shown only where the chat app lists `fullscreen` among its display modes. Expand asks for
`fullscreen` straight from the click (a chat app may refuse a request that follows no click of the person's) and the
whole Singular opens with its own navigation. Claude shows it as a side panel beside the chat (about half the chat,
never under 320 pixels) or full screen; both report `fullscreen`, and the page follows the size the chat app gives
(`containerDimensions`) and its safe edges: below 640 pixels the frame takes its phone layout, and below 400 its top
bar keeps to what fits. The page declares `inline` and `fullscreen` (`availableDisplayModes`). It sets no
`preferredDisplayMode` (a Claude-only setting on the page as a whole): screens open in the conversation, and the
person expands one when they want room.

The chat app draws its own frame around the page: it names the app and shows its icon (ChatGPT always, above the
view; Claude in the tool's line and in the side panel's title bar), and it closes the bigger view itself (Claude's
side panel and full screen have their own close and back to the conversation, ChatGPT's full screen its own close).
So the page adds no header, no logo or business name and no Back of its own; Expand stays, at the foot of the
card, as both ask a view to offer it (Claude adds its own expand above only where its side panel is open to the
person, which the page cannot tell). The MCP Apps standard itself has no field that says what a chat app draws.

A screen's code comes with its plugin's words (`messages/<lang>.json`), so it never draws a message's id in place of
its words. The page keeps each screen's code once it ran, and each tool's last answer until something changes: going
back to a tab draws at once and reads again behind it. Once a screen shows bigger, the plugin's other screens come in
one trip (`screen` with `others`), so a move between its tabs asks the chat app for nothing but the tab's own data.

### The whole site inside the chat (a deployed Singular)

A Singular deployed with a real https address (not an IP or a private name) can open its own site inside the
expanded page instead of drawing the screens itself: the page's resource names the site as the one frame it may hold
(`_meta.ui.csp.frameDomains`) and asks for Claude's sandbox host for this connection (`_meta.ui.domain`: the first 32
hex characters of the SHA-256 of `<address>/mcp`, then `.claudemcpcontent.com`). The site's pages then let that host
and `https://claude.ai`, and only them, frame them (`Content-Security-Policy: frame-ancestors`). On Expand the page asks
for a one-time sign-in (`embed`, given to the page in `_meta`, never in the agent's text; a minute, used once), frames
`<address>/_ui/embed` and hands it the sign-in by message to that origin alone; the site trades it for a session of
that chat only (a `Partitioned`, `SameSite=None`, `Secure` cookie, a day) and opens the page that was on show. While it
is open, the screen it shows still offers its tools to the chat's agent, and it hears of every change.

Claude loads such a site only where it allows the connection's origin: a verified directory listing that names it, or
a custom connector in an organization where Claude offers sites in views, after the person allows the origin in the
conversation. Everywhere else (a computer's dev, other chat apps, a chat app that does not allow it) the frame never
answers and the page draws the screens itself, as before.

To try it in Claude: on a deployed Singular with a real https address, add `<address>/mcp` (exactly so: the sandbox
host is worked out from it) as a custom connector (claude.ai, Customize, Connectors, Add custom connector; a Team or
Enterprise owner adds it under Organization settings), sign in once, and ask "show me my plugins". A screen's tools
need Claude on the web with chat and Cowork in one, and a remote connector. On a computer where a business's repo is,
Claude's desktop app can start the connection itself: add `npx --no-install singular mcp`, run in the repo's folder, as
a local tool server (screens show; app tools and the site do not, there).

## Agent apps at launch

Claude and ChatGPT for chat, Claude Code and Codex for coding. Any other agent app connects by the address. Settings,
You picks the app the hand-over button opens.
