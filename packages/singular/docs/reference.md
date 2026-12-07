# Reference: what a tool and a trigger get

The second argument of a tool's `run(input, ctx)`, and of a trigger's `run(job, ctx)`, is `ctx`. A trigger's first is
`job`. Every field is here; `src/types.ts` (`ToolCtx`, `Job`) is the source, and a test keeps this page complete.

## ctx

| Field | What it is |
| --- | --- |
| `person` | Who is acting: `{ id, name, role, kind }`. `kind` is `"member"` (works at the business; the default), `"user"` (someone the business serves, signed in on its Site) or `"device"` (a station on site acting as itself, through a client: its name, the role Guest, and its place). Only a member's role (Owner, Admin, Member or Guest) means anything. A trigger's job acts as the member who started it from a tool (`triggers.run`, or an event their call told), else as its maker. |
| `plugin` | This plugin's name. |
| `mode` | `"dev"` or `"real"`. |
| `via` | How the call came in: `"person"`, `"agent"` (their agent app) or `"public"` (someone outside, from a public page). |
| `approved` | Set when the call runs from an approval: `{ id, by }` (the approval and who said yes, also when a standing yes let it run at once). It already has its yes. |
| `trigger` | Set when a trigger's job made the call (`plugin.trigger`): it runs on its maker's yes to the code, with the rights of the member who started the job, or of its maker when it started on its own. |
| `link` | Set when someone outside called from a public page opened with a private link: what the plugin kept with it. |
| `need` | `need(name)`: what another plugin offers by name (Members offers `"people"`), or undefined when it is not here. Only the base pack's plugins get anything: a repo's own plugin always gets undefined and reaches others through their tools. |
| `db` | This plugin's own tables: `query(sql, params)` (rows), `one(sql, params)` (a row or undefined), `tx(fn)` (several statements, all or nothing). One statement at a time. In a user's call the row rules of `"tables"` hold (only their own rows); `asPlugin.query`/`asPlugin.one` (also on the `tx` handle) step outside them on purpose, and `singular check` lists each use. |
| `user` | Set when a user (someone the business serves) makes the call: `{ id, name, email, language, ids, groups, consents }`. `ids`: the users they may act for (themselves first); `groups`: the groups they are in; `consents.has("news")`. Never take a user's id from a tool's input. From Users. |
| `live` | `live.send(channel, event, data)`: tell every open page listening on this plugin's channel (`"table.7"`) that something happened. From Live. |
| `mail` | `mail.send(to, { kind, subject, text, html })`: queue an email to a user (`{ user: id }`) or an address. `kind` is `"needed"` (a code, a receipt) or `"news"` (needs the user's consent and carries an unsubscribe). Only from a tool that says Send or a trigger its maker said yes to; at most 200 an hour per plugin (`SINGULAR_MAIL_HOURLY`). From Mail. |
| `device` | When a station calls: `{ id, name, client, place }`. Undefined for a person. From Clients. |
| `devices` | Orders to a device: `devices.send(device, power, input, { within: "10 seconds" })` sends one to the named station and answers its answer, or fails at its time (it never happens late). The plugin lists `"device:<power>"` in its `permissions`, the owner said yes, and the device's client offers the power. `devices.list()` the devices that offer powers, online or not. From Clients. |
| `notify` | `notify(user, { title, body, link })`: tell a user something: a nudge on their installed app when they have one, else an email. From Users. |
| `files` | This plugin's own files, on the disk or in object storage: `save(data, { name, type })` gives `{ handle, name, type, size, at }`; `read(handle)` (with `data`), `info`, `remove`, `list`; `link(handle, { seconds })` an address a browser fetches it from (signed, for minutes); `uploadLink({ name, type, maxBytes, seconds })` gives `{ handle, url, method: "PUT", headers }` for a browser to send a big file straight there, then `done(handle)` keeps it (its size checked). |
| `ask` | `ask({ question, fields })`: ask the person something small and go on with the answer (`{ field: value }`). The call stops and runs again from the start with the answer, so do nothing that cannot run twice before asking. |
| `emit` | `emit(event, data)`: tell this plugin's event triggers (and other plugins' that listen) that something happened. From Triggers. |
| `accounts` | Requests with an account's key, sent by the vault: `fetch(account, url, init)` and `ready(account)`. Only accounts named in `plugin.json`. From Accounts. |
| `limits` | `limits.wait(name)`: take a turn of a shared rate limit named in `plugin.json` and wait until it comes; answers the ms it waited. Every job and box on the database shares the turns. See [Shared rate limits](#shared-rate-limits). From Storage. |
| `sandbox` | Run a program the plugin keeps (a saved workflow) with only the functions it gives: `sandbox.run({ code, input, functions, id, limits })`. Given an `id`, the run is kept: run again with the same id (after a restart, a step tried again), it gets the answers its calls had and makes none twice; finished, it gives its answer again. `sandbox.get(id)`, `sandbox.forget(id)`. See [agents.md](agents.md), "A plugin's programs". From the Agent connection. |

Other plugins of the base pack may give more fields; each is said in its own docs.

## A key people add in Accounts

A plugin that needs a pasted key says how it is added, beside its name in `accounts`:

```json
"accounts": ["blitz"],
"keys": { "blitz": { "title": "BlitzAPI", "address": "https://api.blitz-api.ai", "header": "x-api-key: {key}", "from": "https://blitz-api.ai/dashboard" } }
```

`header` is where the key goes (`Authorization: Bearer {key}` when left out), `addresses` the hosts it may go to (the
address's own host when left out), `from` the service's page where a key is made. Its screen then shows the kit's
`AddKey` where the key is missing: one button to the key's own page in Settings, Accounts
(`/settings/accounts/key?name=blitz`), with a password field and Save, and a back link to the screen. Accounts lists
every such key that is still missing, with the same Add key. The key is one account, for every plugin that names it.

- An owner or admin saves it at once: the field posts straight to the vault's one-time form (30 minutes), never
  through a tool, an agent or the chat, and the page hears only "saved" and the key's last four.
- A member's press asks the admins (an approval); an admin then adds it the same way.
- Where the key may go is what `plugin.json` says, never the caller. Through an agent (a chat app's view is one) a
  missing key is added, never a working one replaced: that is the web app.
- In a chat app that lets the view reach the site (a deployed Singular with a real https name), the field posts there;
  else the vault's own page opens through the chat app, and "I added it" reads again. The Accounts page opens inside
  the chat's view too.

## Shared rate limits

An outside service allows so many calls a second or a minute. Name that in `plugin.json`, once per service:

```json
"accounts": ["blitz"],
"limits": { "blitz": { "calls": 10, "per": "second" }, "ai": { "calls": 500, "per": "minute" } }
```

`per` is `second`, `minute`, `hour` or `day`; `calls` a whole number from 1 to 10,000. Then:

- A limit named like an account holds by itself: every `ctx.accounts.fetch("blitz", …)` and every tool its `wraps/`
  file makes waits its turn before the request goes.
- Any other limit: `await ctx.limits.wait("ai")` before each call it counts. A name `plugin.json` does not give is
  refused, saying how to add it.
- At most `calls` start in any `per`, counted together for every person, agent, trigger's job and box on the same
  database (the turns are kept in it, under its own clock). A burst up to `calls` goes at once; the rest wait, in
  order, and none fails. A wait is a wait: a job of 1,000 rows at 10 a second takes 100 seconds.
- Each plugin's limits are its own: two plugins that name `blitz` each get their own turns.
- The service counts what arrives, after the network: name a limit a little under its own (9 for its 10) when it is
  strict. A long wait holds the call open; for big batches, a trigger's job of steps (one step per row) keeps its place
  across a restart.

## job

| Field | What it is |
| --- | --- |
| `id` | This run's id. |
| `input` | What started it: the event's data, or a webhook's `{ body, headers }`; null for a schedule. |
| `step` | `step(name, fn)`: a named step. Its answer is kept, so a finished step is not run again, also after a restart; a failed one is tried again with growing waits, five times. |
| `wait` | `wait(name, howLong)`: wait for a time (`"10 minutes"`, `"2 hours"`, `"1 day"`, milliseconds, or a date). Nothing runs meanwhile. |
| `waitForYes` | `waitForYes(name, { title, about, from })`: wait for a person's yes on their Approvals page (the job's person, or with `from: "admins"` the owner and admins). True for yes. |
| `slices` | `slices(name, fn)`: work through something big (10,000 rows) a slice at a time. `fn(at)` gets where the last slice stopped (null the first time), does one slice and answers where the next starts (the last id it did, a page number: at most 10 KB), or null when there is no more. Each slice's end is kept, so a failed slice, a restart or new code goes on from there. About every half minute the job steps aside between two slices, back on the queue behind what waits, so long jobs never hold every place (four run at once) and none comes near the queue's 15 minutes. Keep a slice under a minute. Answers how many slices ran. |
| `each` | `each(name, items, fn, { size })`: every item of a list, `size` at a time (100 by default), as slices: `fn(slice, from)`. The list must be the same each run (`job.input`, or a step's answer; a step keeps at most 1 MB); for more, page through the rows with `slices`. Answers how many items. |
| `call` | `call(tool, input)`: run a tool as the job's person, with their rights: the member who started it from a tool (a run by hand, or an event their call told), else the trigger's maker (a schedule, a webhook, an event outside anyone's call, or one a user or a device set off). A starter who left, or may no longer use the plugin, stops the job: it never runs as someone else. `triggers.jobs` says who started each run and who it ran as. A send, spend or delete only when the trigger's `does` names it (one kind, or a list like `["Spend", "Send"]`). Put it in a step so it does not run twice. |

A long job, paged by id:

```ts
export default trigger({ title: "Score leads", on: { schedule: "0 2 * * *" }, does: "Edit",
  async run(job, ctx) {
    const n = await job.slices("leads", async (after) => {
      const rows = await ctx.db.query("select id from leads where id > $1 order by id limit 500", [after ?? 0])
      if (!rows.length) return null
      for (const r of rows) await job.call("leads.score", { id: r.id })
      return rows[rows.length - 1].id
    })
    return `${n} slices`
  } })
```

`triggers.jobs` shows a long step as `partway`, with its slices so far (and for a list, how far through it is).
