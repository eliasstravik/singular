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

## The connection

`<address>/agent`, the standard MCP connection (Streamable HTTP; `singular mcp` on standard input and output), built on
the official MCP SDK. The agent app registers itself, or names itself by its client ID document (an https address
whose small JSON page gives its name and return addresses; the sign-in page shows that host beside the name), and its
person says yes once in the browser (OAuth 2.1 with PKCE);
the sign-in engine (Better Auth's OAuth provider, the same one Members and Users sign in with) is the authorization
server at `<address>/sign-in/api` (its metadata also at `<address>/.well-known/oauth-authorization-server`), and
`/agent` is the protected resource. Tokens are opaque and kept only as hashes; each sign-in's consent names its agent
link, so every token carries what it may reach. A script's key (`tools.agent.make_key`) is the engine's API key, tied
to one link. The older addresses `/agent/register`, `/agent/authorize` and `/agent/token` still answer, from the engine;
from then on the agent is that person: same role, shares and approvals. An agent sees three tools, the Code Mode
way: `search`, `execute` and `show`. Every other tool is a plugin's, found with `search` (as a typed function:
`tools.notes.add(input: { text: string })`) and called from a program in `execute`. A send, spend or delete waits for the person's
yes, every time; no tool answers an approval. The one exception is a standing yes the person gave themselves.

## Standing yeses

A paid tool can say the most one call may spend, in US dollars, from its `asks` (`asks: (i) => ({ spend: i.cap })`).
Its approval card then shows "Most it spends" and, for the person's own agent's call, "Don't ask again for this tool"
with two amounts: the most a run may spend (at least this call's) and the most a month may (at least a run's). The
same click approves this call and keeps the standing yes. From then on a call of that tool by any of the person's
agents whose spend fits under both runs at once, as if they had clicked Approve: the agent gets its answer straight
away, the approval reads "Approved by you in advance", and its spend counts toward the month. Above either amount it
asks as before. The check and the count are one step in the database, so two calls at once never both take the
month's last dollars.

Only the person's own click makes one, in the web app or the chat's card: no tool does, and never for someone
else's approval, a question or a call that says nothing about money. One live standing yes per person and tool; a
new one replaces it. `tools.approvals.standing()` lists them with what they spent this month (calls not declined, in
the calendar month); `tools.approvals.revoke({ id })` takes one back, and Approvals shows them under Allowed without
asking, each with Revoke. A call counts what it said it may spend; base code that learns the real cost lowers it with
Approvals' `settle(id, spent)` (only ever down).

## Agent links

The person signs in to the running app and allows the connection to use it as them. Their current role,
shared plugins and record permissions apply to searches, calls and screens. Human approvals remain part of the action.
Old grants keep their existing limits. Code changes go through the team’s GitHub repository.

A named link for a machine can be made with `tools.agent.make_link({ name, days })`. Its address is
`<address>/agent/l/<id>`. The person using it signs in with their own account.

`tools.agent.connections()` lists each agent app signed in (its link, what it reaches, its last use) and the links
made ahead; `tools.agent.revoke({ connection })` ends one app's sign-in at once, `tools.agent.revoke({ link })` a link
and every agent through it. Settings, You shows the same, with Revoke.

## Keys for scripts and devices

A script, a CI job, a phone app or a headset that cannot sign in in a browser uses a key. A key is always tied to one
link made ahead and acts as its person through that link only: `tools.agent.make_key({ link, name, days })` (it asks
first when an agent does it), or on the machine `singular key new <link id> --name CI [--days 30]`. On a real server
the machine command uses the server's signed-up owner. It is shown once,
kept only as a hash, and ends (90 days unless set, at most a year). Send it as `Authorization: Bearer <key>` to the
link's address. Keys show among the agents signed in (`singular key list`, Settings, You); `singular key revoke <id>`
or `tools.agent.revoke({ connection: <id> })` ends one at once. A key without a link is refused.

## execute: the sandbox

`execute({ code })` takes a JavaScript async function, like `async () => tools.notes.add({ text: "Hi" })` (a bare
expression or a body with `return` works too), and runs it in QuickJS, a JavaScript engine compiled to WebAssembly:
its own engine and memory, a fresh one for every run, with nothing of Singular's process inside it. The program
sees only `tools.<plugin>.<tool>(input)` (and `call("plugin.tool", input)`), `approval(id)` and `console.log`: no
network, no files, no modules, no timers, no `process`. Each tool call leaves the sandbox and runs on Singular's side
as the person, through every guard (Share, role, the input's schema), and a send, spend or delete answers
`{ waitingForApproval, id }` instead of running, as anywhere else. Limits per run: 5 minutes, 64 MB of memory, 1,000
tool calls, a program of 50,000 characters, and an answer of 24,000 characters (past it, the answer is cut and says
so). A refusal is an error the program can catch (`e.code`, `e.detail`); uncaught, it is `execute`'s answer.

A tool can ask the person something small mid-call (`ctx.ask`): the agent hears `{ waitingForAnswer, id, question,
fields }`, the person answers on the card in the chat or on Approvals (a skip answers no), and Singular runs the call
again with the answer. A send asks for its yes first, then its question; the answer runs it with that yes. An agent
app that can ask in the chat itself (MCP elicitation) gets the question there instead, and the call goes on with the
answer in the same `execute`; declined there, the card waits as before.

Feedback on Singular itself: the person writes it in Settings, You, and presses Hand to my agent; or an agent calls
`tools.agent.feedback({ text, kind })` itself. It answers a prompt for the agent, which files an issue in the repo
`singular.json` names as `"feedback": "owner/repo"` (by default, Singular's maker's), with the code host's own tool
as the person. Nothing is sent from Singular; the issue holds only the words, the version and the person's role.

Pictures and files come back too: when a program returns a file a tool saved (what `ctx.files.save` gives), a picture
or a sound up to 1 MB comes to the agent as itself, beside the text, and any other file as a link that works for 15
minutes.

An agent can hear what happens instead of asking again and again (the protocol's draft events extension, in
`capabilities.experimental.events`): `events/list` names what it may hear (`approval.answered`, `job.done`, and each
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
  engine's own), and `console.log`; not `tools`, `call`, `approval` or `job`, no network, files, modules, timers or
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
  Error (a trigger's `wait` or `waitForYes` inside a function) and Singular stopping (`not_running`); in a trigger, put
  the run in a `job.step` and it is taken up when the job runs again.
- **What is made again.** Only a call that failed, or one still going when the run stopped: make a function safe to
  call twice (a paid lookup checks what it already has), or let it end the run before it spends. A program that, taken
  up again, calls something else where it called before (a clock or a random number in what it sends) fails rather
  than make a call twice.
- Kept runs and their calls go after 30 days.

## Screens in the chat

Where the chat app shows screens (an MCP App), `show` and `execute` name one page, `ui://singular/app`
(`text/html;profile=mcp-app`). `show` puts a screen there: `"approvals"`, `"plugins"`, a Settings section (`"members"`,
`"accounts"`, `"system"`, `"activity"`, `"settings"`), or a plugin's (`"notes"`, `"notes.list"`, opening on the same
first screen as its page in the web app). The page's own tools, `call` (the person's clicks), `screen`, `answer`,
`opened`, `next` and `embed`, are marked for the page only (`visibility: ["app"]`) and listed only to an agent app that
says it shows MCP Apps when it connects (the `io.modelcontextprotocol/ui` extension), so an agent never sees them. The
person's clicks in it run as them through the connection; an approval there (the card, or the Approvals page shown in
the chat) answers only with a key that page alone gets, never the agent. Where it cannot show screens, the answer is a
short text with the whole address to open.

### A screen's own tools (app tools)

An open screen offers tools for what is on it, the MCP Apps way (the page answers the chat app's `tools/list` and
`tools/call`, and says when the list changes, as the screen does):

- **Its plugin's tools, scoped to it**, with no work from the plugin's maker: `suggestions.done`, `notes.add` and so
  on. Opened on one record (`show({ view: "deals.card", input: { id: 7 } })`), a tool that takes that field gets it
  from the screen: "edit this row" needs no id.
- **The screen's own**, added with the kit's `useAppTool` for what only the screen knows (filter the list, pick a row,
  go to a tab). The Example plugin's list offers `filter`.

Each runs in the screen, as the person, through `call`: every guard, and a send, spend or delete still waits for the
person's yes (the approval card shows under the screen). The screen reads again after it.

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
hex characters of the SHA-256 of `<address>/agent`, then `.claudemcpcontent.com`). The site's pages then let that host
and `https://claude.ai`, and only them, frame them (`Content-Security-Policy: frame-ancestors`). On Expand the page asks
for a one-time sign-in (`embed`, given to the page in `_meta`, never in the agent's text; a minute, used once), frames
`<address>/_ui/embed` and hands it the sign-in by message to that origin alone; the site trades it for a session of
that chat only (a `Partitioned`, `SameSite=None`, `Secure` cookie, a day) and opens the page that was on show. While it
is open, the screen it shows still offers its tools to the chat's agent, and it hears of every change.

Claude loads such a site only where it allows the connection's origin: a verified directory listing that names it, or
a custom connector in an organization where Claude offers sites in views, after the person allows the origin in the
conversation. Everywhere else (a computer's dev, other chat apps, a chat app that does not allow it) the frame never
answers and the page draws the screens itself, as before.

To try it in Claude: on a deployed Singular with a real https address, add `<address>/agent` (exactly so: the sandbox
host is worked out from it) as a custom connector (claude.ai, Customize, Connectors, Add custom connector; a Team or
Enterprise owner adds it under Organization settings), sign in once, and ask "show me my approvals". A screen's tools
need Claude on the web with chat and Cowork in one, and a remote connector. On a computer where a business's repo is,
Claude's desktop app can start the connection itself: add `npx --no-install singular mcp`, run in the repo's folder, as
a local tool server (screens show; app tools and the site do not, there).

## Agent apps at launch

Claude and ChatGPT for chat, Claude Code and Codex for coding. Any other agent app connects by the address. Settings,
You picks the app the hand-over button opens.
