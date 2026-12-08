---
name: singular
description: "Set up, build, use and look after a business's own app with Singular: a repo per business, everything a plugin. Use when asked to set up Singular for a business, to build or change a Singular plugin, to put it live, back it up, restore or update it, or when working in a folder that holds a singular.json."
---

# Singular

Start compatible extensions with `npx singular plugin new <name>` (portable-v1). Review and pin application-v1 files and the deployment lockfile in singular.json before activation. Legacy Node plugins require Linux isolation in production. Read docs/plugin-runtimes for the contract and upgrade steps.


Singular is a framework for a business's own software: one repo per business, everything in it a plugin, one
program that stays on with one database. You, the agent, are the developer. Singular has no agent, chat or model
inside. The person is the client: ask them what they want and decide the rest yourself; ask before anything costs
money or goes public.

This skill is served by each Singular through its connection (`search({ read: "singular" })`), from the version it
runs, so it is never stale. The docs come the same way: `search deploy` finds them by a name and one line, and
`search({ read: "docs/deploy" })` gives one's whole text (`docs/security`, `docs/kit`).

## Set up

The framework comes from the public npm registry. From this skill's own folder in the agent plugin it is
also at `../../packages/singular`:

```
node ../../packages/singular/bin/singular.js new acme      # from the agent plugin's folder
npx @eliasstravik/singular new acme                       # anywhere
cd acme && npx singular dev
```

`new <name>` makes `<name>/` (or `.` for an empty folder you are in): `singular.json` (the plugins that are on),
`singular.lock` (every plugin added from outside, pinned), `package.json` (the framework's version, from the public npm registry), an empty `plugins/`, `AGENTS.md`,
the `Dockerfile` and its checks workflow, a git repository, and the framework installed. Users and Live are off
unless `--with users,live`. Dev runs on 127.0.0.1 only, with test data in `.singular/`, and the
person is the owner without signing in. Tell them the address and what to ask for next. When they open it from
another device (their own private network), `npx singular dev --address https://…` makes every link use that address.

## Build

Read the repo's `AGENTS.md` first: it shows every part of a plugin with code. In short:

- `plugins/<name>/plugin.json` (its JSON Schema: `node_modules/@eliasstravik/singular/plugin.schema.json`) and one file
  in `views/` are all a plugin needs; take the next rung only when needed:
  a table (`migrations/NNN-name.sql`, numbered, only adding), tools (`tools/<tool>.ts`, each View, Edit, Send, Spend or Delete),
  triggers (`triggers/`), Site pages (`public/` for anyone, `users/` for signed-in users), live channels
  (`channels/`), its own checks (`checks/`), seed data, skills for agents.
- A small recurring job needs no code: `triggers.save_program` runs a saved program on a schedule (with a time zone)
  or when its webhook address is called, as you under your pass (`docs/agents`, Saved programs). Lasting work goes in
  the repo, as a trigger.
- Members work at the business; users are the people it serves (`places.users.tools`, own rows through `"tables"`).
  `search` with `{ "read": "docs/outside" }` has Users, the Site, Live and users' agents.
- The private Singular source includes a full example in `examples/suggestions/`. With access, copy it into
  the project’s `plugins/`. The project’s own `AGENTS.md` also includes code for each part.
- A screen is one React file drawn with the kit (`@eliasstravik/singular/kit`), reaching data only through tools.
  Dates, numbers and money go through `useFormat()` (each person's language and region; English is built in, another language is a pack), a
  plugin's own words through `messages/en.json` (a pack adds `messages/<tag>.json`); dates are picked with `DatePicker`, shown with the kit's charts.
- No pop-ups: no dialogs, sheets or drawers. A form or a question gets a page of its own with a back link (another
  tab, or a view like `views/new.tsx`; `SubPage`, `ConfirmCard` for a remove). Menus, popovers and toasts are fine.
- A service's rate limit: `"limits": { "blitz": { "calls": 10, "per": "second" } }` in `plugin.json`; requests
  through the account of the same name wait their turn, across every job and box; `ctx.limits.wait(name)` for others.
- Programs a plugin keeps as data (a saved workflow, a person's rule) run in the sandbox with only the functions the
  plugin gives: `ctx.sandbox.run({ code, input, functions, id, limits })`; with an id, a run taken up again makes no
  call twice (`search({ read: "docs/agents" })`, "A plugin's programs").
- Every change: `npx singular check`, then look at it in dev and `npx singular call <plugin.tool> '<json>'`.
- Someone else's plugin: `npx singular add owner/repo[/folder][@ref]` (pinned; `--dry-run` first). Never edit one.
- Change plugin code in the team’s GitHub repository.

## Apps, stations and other clients

The installed web app already works from a phone's home screen. For an outside app or on-site station, use
one folder `clients/<name>/` with a `client.json` (`search({ read: "docs/clients" })`).

- `npx singular app new desktop staff-desk --plugins bookings` copies a desktop starter (or choose `phone`
  or `station`). A connector or system starts with its `client.json`. Desktop and phone sign in as team members.
- `npx singular client types` writes its `singular.d.ts` from the plugins' tool files; call tools through the client
  package (`createClient<Tools>`), typed. A tool may say what it answers with `output`.
- A power: `npx singular client offer front-desk open-door`, and `"device:open-door"` in the plugin's `permissions`;
  its tool sends `ctx.devices.send("<station>", "open-door", input, { within: "10 seconds" })`. A station calls only
  tools a plugin opens to devices (`places.devices.tools`).
- `npx singular check`, then `npx singular client dev <name>` against dev. The client's file and the plugin's
  permissions in the repo are what lets them in: nothing waits for a yes. Stations pair with a code on `/pair`.
- `npx singular client build <name>` builds it here, unsigned; CI builds the rest (`.github/workflows/clients.yml`).
- Another program calls `POST /api/v1/tools/<plugin>/<tool>` with a key from a system client; the description is
  `/api/v1/openapi.json`. A Singular elsewhere: `npx singular login <address>`, then `npx singular call --at <address> …`.

## Use

Each Singular serves its connection at `<address>/mcp`. A chat app adds it as a remote tool server: the person says
yes once in the browser, and the agent is that person from then on. A coding agent in the repo uses `npx singular mcp`:
it goes through the running dev, or starts dev itself, so the repo's files and every connection stay one copy.

- Three tools, the Code Mode way. `search({ words })`: tools as typed functions (`tools.notes.add(input: { text:
  string })`), skills, docs and screens. `execute({ code })`: a short JavaScript program, as the person, in a sandbox
  (no network or files; 5 minutes, 1,000 tool calls): `async () => tools.notes.add({ text: "Hi" })`, or several calls
  chained and filtered, returning only what you need. Longer work: `execute({ code, background: true })` answers
  `{ job }` at once; `job(id)` in a later program reads how it went. `show({ view })`: Plugins, a Settings section or a
  plugin's screen in the chat, with Expand (a wrong name lists what can be shown).
- An open screen offers tools for what is on it: `search` lists them as `tools.screen.<name>(input)`; they run in that
  screen as the person, and the person sees it there. Open screens read again after any change you make.
- Every tool runs at once, as the person: a send, spend or delete does not wait for a yes, so check with the person
  before one they did not ask for. A tool that asks something throws `needs_answer` (`detail.question`): ask your
  person and call again with `answers`.
- Share and groups change through Members' tools. Who gets in (`members.invite`, roles) is
  the person's own browser or `npx singular call` on their machine, never an agent link. The Mail plugin sends invitations and sign-in mail when a sender is configured.
- Keys: never in the chat. A plugin that needs a pasted key names it in `plugin.json`'s `keys` and shows the kit's
  `AddKey` where it is missing: it leads to the key's page in Settings, Accounts, where the person types it, straight
  to the vault (Accounts lists every missing one too). Else `accounts.add` gives a one-time link; the person types the key on the vault's own page.

## Put it live

The real one always asks for sign-in and starts with the plugins and no data. Before deploying, ask the person three
things: where (a machine they own: this one or another over SSH), who reaches it (private: their own network; public: a domain), and a
backup passphrase they keep themselves. Never ask for the passphrase in the chat: they type it into the terminal, or
it goes on standard input from somewhere they control.

```
# A machine you own (this one, or another over SSH; Linux or Mac). Installs the container runtime if missing.
npx singular deploy --where this --reach private --backups /mnt/backup --time-zone Europe/Stockholm --passphrase-stdin
npx singular deploy --where ssh:me@box --reach public:acme.example --backups ~/backups --passphrase-stdin

```

Deploy prints the address and a one-time owner link (30 minutes): give it to the owner. Code changes happen in the team’s GitHub repository. Protect main. Keep the backup passphrase,
code host sign-in and owner sign-in in a password manager.

## Look after

```
npx singular backup               a locked backup now: database and files (also nightly, or the host's own)
npx singular restore <file>       put one back; every stored sign-in then reads "sign in again"
npx singular update [version]     the newest from the npm registry into package.json, its changelog printed, committed
npx singular owner-link           a new one-time owner link
npx singular safe [--off]         start with only the base pack, after a bad plugin
npx singular enable users|live|services    the people the business serves (Users, with Live), live pages, or Services in an older repo
npx singular enable skills        the business's own skills for agents, kept in the app (docs/agents.md)
npx singular skills sync          pointer skills in ~/.claude/skills (--to, --at <address>), so they start by themselves
npx singular rollback [--resume]  the real one back on the version before the last update
npx singular revoke               wipe every stored sign-in; prints where to change each key
npx singular audit [--json]       who and what can reach what, and what is worth a second look
npx singular key new <link> --name ci   a key for a script, tied to one named agent link (key list, key revoke)
npx singular key vm <vm>                a pass for one exe.dev VM, kept in exe.dev, never on the VM (docs/exe-dev)
```

An agent link lets a person sign in and use their installed plugins and settings. They can end the connection in Settings.

A change to plugins reaches the real one by a merge to main: CI checks it and builds the box, and the real one switches
to it only once it answers (one that does not start is never switched to, and Activity says why). Every command takes `--json`; `new`, `enable`, `call`, `add`, `remove`, `deploy`, `update`, `rollback`, `revoke` and `vault rotate` take `--dry-run`.
