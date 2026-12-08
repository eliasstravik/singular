# {{title}}'s Singular

Start compatible extensions with `npx singular plugin new <name>` (portable-v1). The repo's own application-v1 code is listed as "application-v1" in singular.json (its pull request is its review; the pin is taken at start); code added from outside keeps a reviewed sha256- pin. Legacy Node plugins require Linux isolation in production. Read docs/plugin-runtimes for the contract and upgrade steps.


This repo is {{title}}'s own app, built on Singular. Everything in it is a plugin, in `plugins/<name>/`.
`{{config}}` lists the plugins that are on, in order: `base:<name>` for the base pack, `./plugins/<name>` for this
repo's own.

## Run it

```
npx {{command}} dev                         run on this computer with test data; a saved plugin reloads in seconds
                                            (--address https://… : where people reach it from another device; links use it)
npx {{command}} check [plugin…]             every plugin's manifest against its code, then its own checks
npx {{command}} call <plugin.tool> '<json>' run one tool as you (with no tool: list them)
npx {{command}} add <owner/repo[/folder][@ref]>  add a plugin made outside, pinned in {{lock}}; its checks run first
npx {{command}} remove <plugin> [--data]    take a plugin out of the repo (its data stays unless --data)
npx {{command}} mcp                         the agent connection on standard input and output, as you: through the
                                            running dev, or it starts dev itself; every connection sees the same data
npx {{command}} deploy                      make the real one: this machine or another over SSH
npx {{command}} backup                      a locked backup of the real one now: database and files
npx {{command}} restore <file>              put a backup back on the real one (backup --check: try one first)
npx {{command}} rollback [--resume]         the real one back on the version before the last update
npx {{command}} update [version|next]       a newer Singular in package.json, committed; next: main's newest build
npx {{command}} owner-link                  on the real one's machine: a new one-time owner link
npx {{command}} owner new <name>            a new owner's Singular in one go on Railway: repo, project, skills, first
                                            sign-in link (run outside this repo; docs/new-owner)
npx {{command}} safe [--off]                start with only the base pack, after a bad plugin
npx {{command}} revoke                      wipe every stored sign-in from the vault; prints where to change each key
npx {{command}} enable users|live|services  add Users (with Live) or Live (both off in a new repo), or Services to an older repo
npx {{command}} enable skills               add Skills: the business's own skills for agents, kept in the app
npx {{command}} skills sync [--at <address>] pointer skills in ~/.claude/skills (--to), so an agent app starts them
npx {{command}} audit                       who and what can reach what, and what is worth a second look
npx {{command}} key new <link> --name <n>   a key for a script, tied to one agent link (key list, key revoke)
npx {{command}} key vm <vm>                 a pass for one exe.dev VM, kept in exe.dev, never on the VM (docs/exe-dev)
```

The real one runs one box (the `Dockerfile`) built from the repo's main branch. A merge to main is the deploy: CI runs
the checks and builds the box, and the real one switches to it only once it answers; a version that does not start is
never switched to, one that crashes in its first minutes goes back to the old one, and a line in Activity says why. The
box starts from Singular's prebuilt base image, so a build takes about a minute. The "Update Singular" workflow takes
each new Singular (by default every merge to Singular's main) as a pull request that merges by itself once its checks
pass. Merge your work and let it go live: never release or deploy by hand. The running one never fetches or builds code. Dev data never moves to the real one. Before deploying, ask the person where
it should run, who should reach it, where backups go, and for a backup passphrase they keep themselves (they type it;
it goes to `deploy` on standard input with `--passphrase-stdin`, never as a flag or in the chat).

Every command takes `--json`; `new`, `enable`, `call`, `add`, `remove`, `deploy`, `update`, `rollback` and `revoke` take `--dry-run`. In dev you are the owner without signing in, the
data is test data in `{{dir}}/` (ignored by git), and nothing is reachable from another computer.

## A plugin

```
plugins/<name>/
  plugin.json    the manifest: plain data (name, title, about; and what it reaches, uses and needs)
  views/         screens, one file each
  migrations/    its own tables: plain SQL files, numbered (001-notes.sql), run once each, in number order
  tools/         one file per tool; each says View, Edit, Send, Spend or Delete
  triggers/      work that runs unwatched: a schedule, a webhook or an event, as a job of steps (below)
  checks/        its own tests (*.test.ts)
  seed/          made-up data for dev: plain SQL files
  wraps/         an outside service as tools: one small file per service (below)
```

Only `plugin.json` and one view are needed (its schema: `"$schema": "../../node_modules/@eliasstravik/singular/plugin.schema.json"`). While `{{command}} dev` runs, a new folder is added to `{{config}}` as
`"./plugins/<name>"` as soon as its `plugin.json` is saved; otherwise add that line yourself.

Plugins made outside come in with `{{command}} add owner/repo` (or from the Plugins page): they are copied into
`plugins/<name>/` and pinned in `{{lock}}` to their exact commit. Do not edit them: `check` says when their files no
longer match, and a change comes from their repo (add it again at a newer version). To make one your own instead,
take its line out of `{{lock}}`. A pack is one repo with a `pack.json` (`{ "title": "…", "about": "…", "plugins":
["leads", "outreach"] }`) listing its plugin folders.

### Screens

A view is one React file in `views/`, drawn with the kit: the frame's own parts (Vercel's UI SDK in shadcn's look), so it looks and
behaves like the rest. It reaches the plugin's data only through its tools, as the person looking. Tailwind classes
work; React and the kit are the frame's own, so import nothing else for drawing.

```tsx
// views/list.tsx  →  the page /notes (a plugin's first screen; others are /notes/<view>)
import { Button, call, Table, TableBody, TableCell, TableRow, toast, useTool } from "{{package}}/kit"

export default function List() {
  const notes = useTool<{ text: string }[]>("notes.list") // { data, error, loading, reload }; read again after any change
  return (
    <div className="flex flex-col gap-4">
      <Button size="sm" className="self-start" onClick={async () => (await call("notes.add", { text: "Hi" }), toast.success("Added."))}>
        Add one
      </Button>
      <Table>
        <TableBody>
          {(notes.data ?? []).map((n) => (
            <TableRow key={n.text}>
              <TableCell>{n.text}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
```

In a chat, a screen offers its plugin's tools to the chat's agent by itself, scoped to the record its input names
(`{ id: 7 }` fills in tools that take an `id`). For what only the screen can do (filter the list, pick a row), add a
tool with `useAppTool(name, { description, input }, run)`: it runs in the screen, as the person; agents call it as
`tools.screen.<name>(…)`. `useHost()` says how a chat shows the screen and how much room it has.

The kit also has `useScreen()` (`{ plugin, view, input, inChat, expanded }`), `Link` (to another page, like
`/notes/archive`), `Rows` (a list), `icons`, and these parts (the whole list, with a form on a page of its own:
`search({ read: "docs/kit" })`, or `node_modules/{{package}}/docs/kit.md`):

- Form: `Field`, `FieldGroup`, `FieldLabel`, `FieldDescription`, `FieldError`, `Label`, `Input`, `Textarea`,
  `Checkbox`, `Switch`, `RadioGroup`; pick one: `Select`, `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`
- A page of its own: `SubPage` (back link, title, body), `PageFooter` (its buttons), `ConfirmCard` (asking before
  something that can't be undone); `DropdownMenu`, `Popover`, `Tooltip`
- `Table` and its rows, `Badge`, `Avatar`, `Alert`, `Empty`, `Separator`, `Skeleton`, `Spinner`, `ViewTabs`, `Segmented`
- Dates and charts: `DatePicker`, `DateRangePicker` ("YYYY-MM-DD" in and out), `Calendar`; `ChartContainer` with
  `BarChart`, `LineChart`, `AreaChart`, `PieChart` and their parts, `ChartTooltip`, `ChartLegend`
- Words and formats: `useFormat()` (`f.date`, `f.money(120, "SEK")`, `f.ago`, in the person's language and region),
  `usePluginFormat(plugin)` with the plugin's own `messages/en.json` (ICU messages): every word a screen shows, never
  text in the code. Never write a date, a number or money with a fixed locale. Another language is a pack:
  `languages/<tag>.json` (the frame's words) and `messages/<tag>.json` per plugin, translated from English's.

```tsx
<Field>
  <FieldLabel>Stage</FieldLabel>
  <Select items={{ lead: "Lead", won: "Won" }} value={stage} onValueChange={(v) => setStage(String(v))}>
    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
    <SelectContent>
      <SelectItem value="lead">Lead</SelectItem>
      <SelectItem value="won">Won</SelectItem>
    </SelectContent>
  </Select>
</Field>
```

No pop-ups: no dialogs, sheets or drawers (they look wrong in a chat and on a phone; `{{command}} check` refuses
them). A form or a question gets a page of its own with a back link: another tab where the page has tabs, else a view
of its own (`views/new.tsx` at `/notes/new`). A remove or delete asks with a `ConfirmCard` on its own page. Menus,
selects, popovers that pick something, tooltips and toasts are fine.

A trigger takes its look with `render`: `<DropdownMenuTrigger render={<Button size="sm" />}>Add</DropdownMenuTrigger>`. A saved
view shows on the next load. `{{command}} check` builds every view and says what does not.

The frame puts Share and a menu around the page; a plugin never draws them. The named places a
plugin adds to, in `plugin.json`:

```json
"places": {
  "sidebar": { "view": "list", "count": "late" },
  "settings": { "title": "Notes", "view": "settings" },
  "chat": { "list": "list" }
}
```

- `sidebar`: its page in the sidebar (on by default for a plugin with a view; `false` leaves it out), with an
  optional count: one of its own tools that answers with a number.
- `settings`: a section of its own in Settings.
- `chat`: when an agent calls the tool `notes.list`, the chat shows the screen `list` with the tool's answer as
  `input.result`. In a chat a screen shows at most five rows of a `TableBody` or `Rows`, then "Show all".
- `public`: pages anyone with the address may open (below).
- `app`: the page its own installed app opens on (`{ "view": "list" }`), or `false` for none. Every plugin page
  installs as its own app from its menu by default, with its own icon; the whole Singular installs too.

Two more fields in `plugin.json` place it in the sidebar: `"category"` (a word or two, like `"Sales"`: the group it
starts in; each person can move it to another group or hide it) and `"icon"` (one of the kit's icons by name, like
`"Calendar"`).

### Public pages

Pages anyone may open, without signing in: a form, a booking page, a small site. Each is one file in `public/`,
drawn with the same kit: `public/index.tsx` answers at `/p/notes`, `public/<page>.tsx` at `/p/notes/<page>`. They
open only when the plugin's General access is "Anyone with the link" and the owner's Sharing outside is on; otherwise
they read "This page is not available." Someone outside has no member's rights: a public page calls only the tools
named for it, as "Someone outside" (`ctx.via` is `"public"`), at most 60 calls a minute from one address, and uses
only the accounts named for it.

```json
"places": { "public": { "tools": ["slots", "book"], "accounts": ["mail"], "front": true } }
```

`front: true` makes `public/index.tsx` the address's own front page for people who are not signed in (one plugin
only). A private link is a public page with a long random part only it has, made in a tool:
`await ctx.links.make("pay", { data: { invoice: 12 }, ends: "2027-01-31" })` gives `{ link }`; the tools that page
calls get `ctx.link.data`. `ctx.links.end(link)` stops it. `{{command}} check` builds every public page and checks
what `places.public` names.

### Users, Site pages and Live

Members work at the business; **users** are the people it serves. A plugin opens tools to users with
`"places": { "users": { "tools": ["book", "mine"] } }` and holds each to their own rows with
`"tables": { "bookings": { "users": "own", "onErase": "delete" } }` (a `user_id` column; the database itself checks it).
A tool reads `ctx.user.id`, never a user's id from its input. The team's rows follow the same rule:
`{ "members": "own" }` (a `member_id` column: a member reaches only their own rows) or `{ "members": "place" }` (a
`place_id` column holding a group's id: a member reaches only the rows of the places they are in, groups an admin
marked as places in Settings, Members); owners and admins reach every row. Pages for signed-in users go in `users/`, drawn on the
server like `public/` ones, with `export async function load({ call })` for their data, `export const meta` for the
title, and `public/_layout.tsx` as the Site's frame. A channel in `channels/<name>.ts` (`channel({ who, join })`)
carries live events: a tool sends `ctx.live.send("table.7", "moved", data)`, a page hears with `useChannel`. All of it, with code: `npx {{command}} mcp` then `search` with
`{ "read": "docs/outside" }`.

A plugin grows on a ladder of four optional steps: just a screen; a table; tools; triggers. Take the next step only
when it needs it. The Singular source repo includes a suggestion box with one of every part in `examples/suggestions/`.
With access to the private repo, copy that folder into `plugins/` to try it.

```json
{ "name": "notes", "title": "Notes", "about": "Short notes the team keeps." }
```

Names are lower case letters, digits and dashes. These are kept for the frame: plugins, settings, sign-in, join,
agent, mcp, p, screen, account, api, live.

### Tables

A plugin's tables live in its own walled corner of the database: its own schema and role. It cannot see another
plugin's tables; other plugins reach its data through its tools. Migrations only ever add (tables, columns,
indexes). A step that removes or renames goes in its own, later file that starts with `-- second step`. Never edit a
migration that has run (`check` fails on one changed since main): add a new file, numbered after the last (one that comes before a file already run is
refused). A plugin's SQL may not make functions, triggers or temporary tables, and a statement runs at most 30 s.

```sql
-- migrations/001-notes.sql
create table notes (id bigint generated always as identity primary key, text text not null, at timestamptz not null default now());
```

A `date` column reads as the day itself (`"2026-12-01"`), a `timestamptz` as a moment.

### Tools

```ts
// tools/add.ts  →  the tool "notes.add"
import { tool } from "{{package}}"

export default tool({
  does: "Edit", // View, Edit, Send, Spend or Delete
  about: "Add a note.",
  input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  async run(input: { text: string }, ctx) {
    return ctx.db.one("insert into notes (text) values ($1) returning *", [input.text])
  },
})
```

A tool with no input leaves `input` out (or gives `{ type: "object", properties: {} }`); called with none, it gets
`{}`. A field that may be cleared takes a list of types: `{ "type": ["number", "null"] }`. `input` is JSON Schema,
checked before the tool runs (`pattern`, `format` like `email` or `date`, `oneOf`, lengths and ranges all work), with
one rule of Singular's: an object takes only the fields it names unless it says `additionalProperties: true`.

`ctx.person` is who is acting. `ctx.db` runs one SQL statement at a time as this plugin (`query`, `one`, and `tx`
for several, all or nothing). `ctx.files` keeps files: `save(data, { name, type })` gives a handle; `read`, `info`,
`remove` and `list` take it; `link(handle)` is an address a browser fetches it from, and `uploadLink({ type, maxBytes })`
one a browser sends a big file to with PUT (then `done(handle)` keeps it). A plugin only ever sees its own files. A tool that returns what `save` gave hands an
agent the file: a picture or a sound it can take in, any other file as a link for 15 minutes.

A tool can ask its person something small mid-call and go on with the answer:
`const { size } = await ctx.ask({ question: "Which size?", fields: [{ name: "size", label: "Size", kind: "choice", options: ["S", "M", "L"] }] })`
(no fields: one text answer, `{ answer }`). On a page the question shows as a small form and the call goes on with
the answer. An agent's call stops there with `needs_answer` (`detail.question` is `{ key, question, fields }`): where
the chat can ask, Singular asks there; else the agent asks its person and calls again with `answers`. Either way the
call runs again from the start, so ask before doing anything that cannot run twice.

### Outside services

Keys live in the vault beside the app, never in the repo, the database or the chat. Never ask a person for a key in
the chat: call `accounts.add` (`{ "title": "Bookkeeping", "kind": "key", "address": "https://api.bookkeeping.example" }`;
kind `server` for a tool server with its own sign-in, `app` for the business's own app entry at a service)) and give the person the link it answers with; they open it in the browser
(once, 30 minutes) and type the key on the vault's own page. Owners and admins add one for everyone; anyone adds their own (`"for": "me"`).

A plugin names the accounts it uses in `plugin.json` (`"accounts": ["bookkeeping"]`) and calls out through the vault:

```ts
const r = await ctx.accounts.fetch("bookkeeping", "https://api.bookkeeping.example/v1/invoices")
const invoices = await r.json()
```

The person's own account of that name is used, else everyone's; the vault adds the key and sends it only toward that
account's addresses. Not signed in: the call is refused with `needs_sign_in` and where to sign in.

Several accounts of one kind (five Google accounts) each get a label when added (`"label": "work"`). A call picks one
by it: `ctx.accounts.fetch("google:work", url)` or `fetch("google", url, { as: "work" })`; a wrapped tool takes
`as: "work"`; an agent link can say which one its calls run as. A limited pass can lock one instead: its calls use
only that login, and a call that picks another is refused (`not_allowed`, `detail.locked`), so a plugin's code never
needs to know which pass called it. With several there and none picked, the call is refused with the labels there are. Several of kind `app` share one app entry: its client ID and secret are typed on
the first one's page, and every other one's link goes straight to the service's sign-in.

Who controls the logins. Owners and admins set two switches per service in Settings, Accounts, Services
(`accounts.set_service`): **own logins only** (a member's call uses only their own login of that name, never the shared
one; with none of their own it is refused with `needs_sign_in`) and **cut off** (no login of it is used, for anyone,
until it is turned on again). One switch cuts off a member at once (Settings, Members, their menu; `accounts.cut`): none
of their calls uses a login, no login of theirs is used, and every agent link, app sign-in and key of theirs ends; a
member may cut themselves off, and only an owner or admin turns them on again. Each member sees their own logins in
Settings, Accounts, Your logins (`accounts.mine`): which agents and passes used each one and when, which agent links
are set to use it, and Remove. Every use is a line in Activity naming whose login it was (theirs, someone's, or the
shared one), its label and the agent pass it came through. A refused use (cut off) is a line too. These switches are
changed in the person's own browser, never through an agent.

A Node plugin's code runs in its own process: `fetch` there reaches only the addresses in its `reaches` (and an account's
own addresses through `ctx.accounts`), with no settings and no files outside its folder. An address on this machine
or a private network needs `"permissions": ["local-network"]` in `plugin.json` and the owner's yes, once.

For a service people only need the tools of (any tool server, API or GraphQL API), no plugin is needed: Singular
names no outside service itself, so `services.add` adds it at runtime by its address
(`{ "server": "https://mcp.example.com/mcp", "title": "Bookkeeping" }`, `{ "api": ".../openapi.json" }`, or a GraphQL
API, `{ "graphql": "https://api.example.com/graphql" }`), and answers with the sign-in link to give the person. An API
takes a key, or the business's own app entry there: add its sign-in and token addresses (`"authorize"`, `"token"`,
`"scope"`); the vault renews the sign-in. Its tools are then `services.<name>_<tool>` (several accounts of one
service: `as: "work"`). See the docs' services page.

Or make a service's tools the plugin's own, with one file in `wraps/`:

```
wraps/books.json   { "account": "books", "server": "https://mcp.books.example/mcp" }
wraps/bank.json    { "account": "bank", "api": "./openapi.json", "labels": { "pay": "Spend" } }
```

Each tool says what it does: a GET or a read-only hint is View, a DELETE or a destructive hint Delete, and everything
else Send. The label shows in Activity and keeps read-only links to View; it never makes a call wait. `labels` sets one (`"note_invoice": "Edit"`); `singular
check` lists every tool nobody labelled, so set them once. `prefix` keeps two services' tools apart. `check` names an
address that says who the account is signed in as (`"check": "https://api.books.example/whoami"`): `accounts.check`
reads it with the key and answers the email, name or login, never the key.

A tool server that lets no client sign up by itself: make the business's own app at the service once, add
the account as kind `app` with the tool server's address, and type the app's client ID and secret on the vault's page.
The sign-in names the tool server it is for, and the vault renews it. A key may go to a private address (another
machine on your own network) when it is in the account's addresses.

### Triggers

Work that runs unwatched: one file per trigger in `triggers/`. What starts it, the most it does, and its work as a
job of named steps.

```ts
// triggers/remind.ts  →  the trigger "notes.remind"
import { trigger } from "{{package}}"

export default trigger({
  title: "Remind about old notes",
  on: { schedule: "0 9 * * 1-5" }, // every weekday at 09:00, in the business's time zone
  does: "Send", // the most it does; it may always look and change data. Several: ["Spend", "Send"]
  about: "sends a reminder",
  async run(job, ctx) {
    const old = await job.step("find", () => ctx.db.query("select id, text from notes where at < now() - interval '30 days'"))
    if (!old.length) return "nothing old"
    await job.step("send", () => ctx.mail.send("owner@example.com", { kind: "needed", subject: `${old.length} old notes`, text: "Open Notes to review them." }))
    return `${old.length} found`
  },
})
```

- `on`: `{ schedule: "<minute hour day month weekday>" }`; `{ webhook: "standard" }` (signed the open Standard
  Webhooks way) or `{ webhook: { header: "x-signature", prefix: "sha256=", encoding: "hex" } }` (an HMAC of the body
  in a header of the sender's own; add `timestamp: "x-timestamp", signed: "{timestamp}.{body}"` when the sender signs a
  time too, so an old one is refused); or `{ event: "added" }` for this plugin's own event, `{ event: "invoices.paid" }`
  for another plugin's. A tool tells an event with `await ctx.emit("added", { id })`.
- A webhook answers at `<address>/_hook/<plugin>/<trigger>` and checks the signature before anything else.
  `triggers.list` gives its maker and admins the address. The secret is the vault's and no tool shows it: the person
  opens `triggers.secret_page` in the browser, which shows the secret Singular made once, or takes the sender's own. The job gets `{ body, headers }` as `job.input`; a delivery that came before (the same webhook id, or the same signed body) runs once.
- `job.step(name, fn)`: a finished step is not run again, also after a restart; a step that throws is tried again
  with growing waits, five times, then the trigger stops and a line in Activity says why. Keep each step small and
  give each its own name. `job.wait(name, "1 day")` waits. `job.call(tool, input)` runs a tool as the maker: put it in
  a step. What `run` answers in words shows as its last run.
- It runs as its maker, with their rights, as soon as its code is in the repo: the merged code is the yes, and
  nothing waits. A trigger that says it does Edit may not call a Send, Spend or Delete tool. One that does more than
  one of those lists them all, `does: ["Spend", "Send"]` for paid lookups whose answers it emails, and it may call
  only those.
- Its plugin's Details page lists it: what starts it, what it does, who said yes, its last run, and On, Stopped or
  Needs a yes. `triggers.jobs` shows its latest runs and why one failed; `triggers.run` runs it once now;
  `triggers.start` starts it again after it stopped.
- In a check, `await s.loader.need("triggers").settle({ at: new Date(...), hurry: true })` runs what is due (schedules at
  that time; every wait over) to its end.
- A small job that recurs needs no file: an agent saves a program with `triggers.save_program` (a schedule with a
  time zone, or a webhook), and it runs as its person under the pass it was saved through (search
  `{ "read": "docs/agents" }`, Saved programs). Build anything lasting here, as a trigger, so it is in the repo.

Every change, send, spend and delete is one line in Activity (Settings, Activity, for owners and admins): who, or whose
agent, or which trigger. A tool may say its own line after who did it: ``activity: (input, result) => `sent ${result.n} invoices` ``.
Every call an agent makes through `/mcp` (views and failures too) is also a row in the call history, kept 30 days and
never with the contents: the tool, service, pass, logins used, ok or failed with the error, and how long. Each person
reads their own in Settings, Calls; an agent reads its own with `tools.agent.calls({ failed: true, service, pass,
since })`; owners and admins read everyone's.

### Checks

```ts
// checks/notes.test.ts
import assert from "node:assert/strict"
import { test } from "node:test"
import { boot } from "{{package}}/check"

test("a note is kept", async () => {
  const s = await boot(import.meta.dirname) // a throwaway copy: fresh database, seed data, you as the owner
  const note = await s.call("notes.add", { text: "Hi" })
  assert.equal(note.text, "Hi")
  await s.stop()
})
```

## Clients: apps, stations and other programs

Everything that uses this app from outside is a client: `clients/<name>/client.json` (a desktop or phone app, a
station on site, a connector, a system). Most businesses need none: the installed web app is on the phone already.
`{{command}} client new <desktop|phone|station|…> <name> --plugins a,b` makes one from its starter; once its file is
in the repo it may connect. `{{command}} client types` types its calls; `{{command}} client build` builds it unsigned. A station
calls only tools a plugin opens to devices:

```json
{ "places": { "devices": { "tools": ["check_in"] } }, "permissions": ["device:open-door"] }
```

and a tool orders it: `await ctx.devices.send("Front door", "open-door", { door: 1 }, { within: "10 seconds" })`.
Other programs call `POST /api/v1/tools/<plugin>/<tool>` (described at `/api/v1/openapi.json`). The whole story is the
docs' `clients` page.

## People, Share and agents

The base's Members plugin keeps the people: four roles (Owner, Admin, Member, Guest), and Share on every plugin: its
maker, the people named, the groups named, and General access ("invited", "business", "link"). A group is a named set
of members, like Sales (`members.groups`, `group_make`, `group_add`, `group_remove`, `group_rename`, `group_delete`;
owners and admins); `members.share_group({ plugin, group })` shares a plugin with each of its members. A plugin's tools answer only the people
it is shared with; a refusal says whom to ask. Inside a tool, `ctx.person` is who is acting (an agent is its person)
and `ctx.via` says whether it came from the person or their agent: decide which rows they may see there.

A tool that says Send, Spend or Delete runs at once, for a person's click and for their agent's call alike: Singular
signs the person in and leaves the rest to them and their agent. Roles and Share still refuse what someone may not do,
and every call leaves a line in Activity.

Agents reach this Singular at `<its address>/mcp`: the agent app registers itself and the person says yes once in
the browser. `search`, `execute` and `show` are the three tools there (the Code Mode way). `search` finds tools as
typed functions (`tools.notes.add(input: { text: string })`), skills and docs by a name and one line (`search({ read:
"<name>" })` gives one's whole text) and screens. `execute` runs a short JavaScript program as the person, in a
sandbox with no network or files: `async () => tools.notes.add({ text: "Hi" })`, or several calls chained and
filtered. Where the chat app shows screens, `show` puts a plugin's screen (or Plugins, a Settings section)
in the chat with Expand. Plugin code changes go through the team’s GitHub repository.

Put
know-how for agents using a plugin in its
`skills/` folder, in the shared format agent apps use: `skills/<name>/SKILL.md`, starting with a header
(`---`, `name: pricing`, `description: When quoting a price.`, `---`), and any other files beside it
(`skills/pricing/reference/tiers.md`) that it points to. `search` lists each skill by its own name and description
(as `<plugin>/<name>`, with its files) and reads it or one of its files (`search({ read: "sales/pricing/reference/tiers.md" })`);
apps that read skills as resources find them there too. The people the plugin is shared with see it; `check` says
when a skill's folder has no `SKILL.md` or its header no description.
Know-how that belongs to no plugin goes in Skills (`base:skills`, `enable skills`): kept in the app, edited in
Settings, Skills or with `tools.skills.save({ name, description, body, files })` (owner and admins), found by every
member's agent by its own name (`search({ read: "weekly-report" })`, `skill://weekly-report`). Skills can also come
from GitHub repos, read every hour (`tools.skills.add_source({ repo, folder, ref, account })`). See docs/agents.md.

People sign in with email and password (owners and admins add a code app, with recovery codes in Settings, You), a
passkey (made in Settings, You, once fully signed in: a password still waiting for its code makes none; a passkey
needs a name, so none on a bare address like 127.0.0.1: localhost or a domain), or with a work account once the owner
switches one on in Settings, Members: Google, Microsoft (the business's own directory) or a company login. The owner
makes the business's own app entry at that service, with `<its address>/sign-in/work/back` as the address to send
people back to, and types its client ID and secret on the vault's page (Settings, Members, Work accounts gives the link in
the owner's own browser, never through an agent; never ask for a secret in the chat). A work account signs in only someone who is a member, or has an open invitation, with
that email; it skips the code app step. A forgotten password: the sign-in page's reset link by mail
(`/sign-in/forgot`), or a reset link from an admin.

The web app installs from the browser with its own icon (Settings, You), and each plugin page installs as its own app
from its menu. Installed apps on a phone need the public way (a domain), as phones only install from one.
