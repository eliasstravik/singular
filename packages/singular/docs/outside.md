# Users, Site and Live: the business's outside

Members are the people who work at the business (staff). **Users** are the people it serves: customers, players,
patients. Each business may call them what it likes on its own pages. Users sign in on the **Site** (the business's
own pages), hear changes on the **Live** line and may connect their own agent. All three are base plugins:
`base:users` (with `base:mail`) and `base:live` are off in a new repo: `singular new acme --with users,live` adds them, and `singular enable users` adds them to a repo made without them (Users brings Live along).

## Users

- Sign-in is an email code, then the offer of a passkey. Passwords are a switch per business (`users.set`). Two-step
  codes, Google and Apple come from the same sign-in engine (Better Auth).
- A plugin opens a tool to users in `plugin.json`; nothing else is open to them:
  `"places": { "users": { "tools": ["book", "mine"] } }`. A tool sees `ctx.user` (`{ id, name, email, language, ids,
  groups, consents }`); never take a user's id from a tool's input.
- Own rows: `"tables": { "bookings": { "users": "own", "onErase": "delete" }, "classes": { "users": "read" } }`.
- The team's rows, by the same rule: `{ "members": "own" }` (column `member_id`, or `"member"` names it) or
  `{ "members": "place" }` (column `place_id`, or `"place"` names it, holding a group's id): a member reaches only the
  rows of the places they are in (groups marked as places: `members.group_place`, or the group's page in Settings,
  Members). Owners and admins reach every row; plugin code outside a call reaches every row.
  The database itself (Postgres row-level security) holds a user to rows whose `user_id` is theirs (or a group's they
  are in, or someone's they may act for); `"read"` lets every user read a table. `ctx.db.asPlugin` steps outside on
  purpose, and `singular check` lists each use.
- Data rights: `/account` shows a user their data, a download and erasing (after 14 days). The team's tools:
  `users.list`, `get`, `add`, `import`, `block`, `unblock`, `export`, `erase`, `consents`, `groups`, `act_for`. The
  same on a page: Settings, Users (the list with search, one user's page, erasing on its own page, the settings).
- Limits: 3 codes per address per 15 minutes, 10 per network address per hour, and
  `SINGULAR_USERS_CODES_PER_HOUR` for all of them together.

## Mail

- `ctx.mail.send(to, { kind: "needed" | "news", subject, text, html })` queues a mail; news needs the user's
  consent and carries a one-click unsubscribe. A plugin sends only from a tool that says Send or a trigger its
  maker said yes to, at most 200 an hour (`SINGULAR_MAIL_HOURLY`). A queue with steady retries, and a do-not-send list fed by bounces.
- Until a sending service is set up, mails are caught in the mailbox (always in dev). Settings, Mail (owners and admins)
  shows how mail is sent, the last mails, the mailbox and the do-not-send list (the mailbox holds reset links and
  invitations, so it and the events secret are for the person's own browser, never an agent); `mail.set` picks the service by name:
  `json` (any service that takes Mail's own JSON), `resend` or `postmark`, each a small file in `base/mail/senders/`
  that shapes the mail the service's way. Its key is the account named `mail`, with the header `mail.status` names.
- Members' invitations and reset links go out through Mail, and are given to copy too.

## Site

A plugin's pages for the outside are files: `public/` for anyone, `users/` for signed-in users (others are sent to
sign in). Folders nest, `[id].tsx` takes a part of the address, files starting with `_` are not pages
(`public/_layout.tsx` is the Site's frame: header, menu, footer; it gets `{ nav, business, user, children }`).

```tsx
// public/classes/[id].tsx
export const revalidate = 60                       // keep the drawn page for 60 seconds (opt-in)
export const sitemap = { tool: "classes", id: "id" } // list every class in /sitemap.xml
export async function load({ params, call }) { return call("class", { id: params.id }) } // as the visitor
export function meta({ data }) { return { title: data.name, description: data.about } }
export default function Class({ data }) { return <h1>{data.name}</h1> }
```

- Pages are drawn on the server (search engines and slow phones see the page at once), then the kit takes over.
  `load` calls tools as the visitor (a user, or someone outside), so their rules and own rows hold. A `not_found`
  refusal gives a 404. `users/` pages are never kept or indexed.
- Where they answer, in `singular.json`: `"site": { "domain": "acme.com", "mount": { "/": "website", "/book":
  "bookings" }, "apps": { "bookings": { "name": "Acme Gym" } } }`. Deployed, the Site is on the domain, the team's app
  on `app.<domain>`, each installable app on its own sub-address. In dev everything is one address, the Site under
  `/p`.
- A Site page may use its own fonts and libraries. A pop-up there is only a warning from `singular check`.
- Files beside the pages in `public/` (pictures, fonts, a favicon, `.txt`, `.pdf`, video, sound) answer at their own
  address while the pages are open: `public/og.png` is `/og.png` on the Site, `/p/<plugin>/og.png` on the team's.
  Names starting with `_` or a dot, and code, are never served.
- A page that needs an outside service widens the Site's policy for itself only, with https addresses:
  `export const csp = { "frame-src": ["https://app.cal.com"], "script-src": ["https://app.cal.com"] }` (also
  `style-src`, `img-src`, `font-src`, `media-src`, `connect-src`, `form-action`).
- With `site.domain` set, `www.<domain>` answers too and sends people on to the domain itself.
- `places.site.nav` adds a plugin's links to the Site's menu. `/robots.txt` and `/sitemap.xml` are made for you.

## Live

One line per open page carries channels. A plugin names a channel in `channels/<name>.ts` with who may join:

```ts
import { channel } from "@eliasstravik/singular"
export default channel({
  who: ["members", "users"],                       // also "public"
  join: async ({ id }, ctx) => ctx.person.kind !== "user" || !!(await ctx.db.one("select 1 from seats where table_id = $1", [Number(id)])),
  presence: (ctx) => ({ name: ctx.person.name }),  // who is there, optional
})
```

A tool sends with `await ctx.live.send("table.7", "moved", { to: "e4" })`; a page hears with
`useChannel("tables.table.7", (event, data) => …)` from the kit. `join` runs as the person asking, so own rows hold.
A member hears a plugin's channels only while the plugin is shared with them (Share), as with its tools.
An event carries at most 7000 bytes: send what changed, and let the page call a tool for the rest. The team's own
screens read again by themselves when anyone changes something. Between several boxes events go through Postgres.

## A user's own agent

A user connects their agent app to `https://<site>/account/mcp`. The app finds how to sign in by itself
(OAuth 2.1 with PKCE, as MCP asks), the user signs in with their code and says yes on a page, and the agent gets the
same three tools as a member's (`search`, `execute`, `show`) with only the tools opened to users, as that user, on
their own rows. Blocking or erasing the user ends it at once.
