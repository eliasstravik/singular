// Users: the people a business serves. Signing up and in by email code (Better Auth), the same answer for unknown
// emails, the limits, never reaching the team's app, closed unless opened, their data rights, groups and acting for,
// and the team's tools. Run in the real mode, where everyone signs in.
import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import fs from "node:fs"
import { test } from "node:test"
import type { MailApi } from "../base/mail/index.ts"
import type { UsersApi } from "../base/users/index.ts"
import { serve } from "../src/dev.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import type { Person } from "../src/types.ts"
import { Browser, codeFor, manifest, notes, repo, rm, VIEW } from "./helpers.ts"

/** A small bookings plugin: classes anyone signed in may read, bookings each user owns, a group's notes. */
export const booking = (): Record<string, string> => ({
  "plugin.json": manifest("bookings", {
    places: { users: { tools: ["classes", "book", "mine", "cancel", "note", "notes"] } },
    tables: { bookings: { users: "own", onErase: "delete" }, classes: { users: "read" }, group_notes: { users: "group", onErase: "keep" }, receipts: { users: "own", onErase: { clear: ["name"] } } },
  }),
  "views/list.tsx": VIEW,
  "migrations/001.sql": `create table classes (id bigint generated always as identity primary key, name text not null, spots int not null, taken int not null default 0);
create table bookings (id bigint generated always as identity primary key, user_id text not null, class bigint not null references classes (id), made_at timestamptz not null default now());
create table group_notes (id bigint generated always as identity primary key, group_id text not null, text text not null);
create table receipts (id bigint generated always as identity primary key, user_id text not null, name text, amount int not null);
insert into classes (name, spots) values ('Yoga', 10), ('Spin', 1);
`,
  "tools/classes.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Every class.", run: (_i, ctx) => ctx.db.query("select id, name, spots - taken as free from classes order by id") })
`,
  "tools/book.ts": `import { tool, Refusal } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Book a class for yourself, or for someone you act for.", input: { type: "object", properties: { id: { type: "number" }, for: { type: "string" } }, required: ["id"] },
  run: (i: { id: number; for?: string }, ctx) => ctx.db.tx(async (db) => {
    const spot = await db.asPlugin.one("update classes set taken = taken + 1 where id = $1 and taken < spots returning id", [i.id])
    if (!spot) throw new Refusal("declined", "That class is full.")
    const who = i.for ?? ctx.user!.id
    const b = await db.one("insert into bookings (user_id, class) values ($1, $2) returning id", [who, i.id])
    await db.query("insert into receipts (user_id, name, amount) values ($1, $2, 100)", [who, ctx.user!.name])
    return b
  }) })
`,
  "tools/mine.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Your bookings.", run: (_i, ctx) => ctx.db.query("select b.id, b.user_id, c.name from bookings b join classes c on c.id = b.class order by b.id") })
`,
  "tools/cancel.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Delete", about: "Cancel one of your bookings.", input: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
  run: async (i: { id: number }, ctx) => ({ cancelled: (await ctx.db.query("delete from bookings where id = $1 returning id", [i.id])).length }) })
`,
  "tools/note.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "A note for your group.", input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  run: (i: { text: string }, ctx) => ctx.db.one("insert into group_notes (group_id, text) values ($1, $2) returning id", [ctx.user!.groups[0], i.text]) })
`,
  "tools/notes.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Your groups' notes.", run: (_i, ctx) => ctx.db.query("select text from group_notes order by id") })
`,
  "tools/all.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Every booking (the team).", run: (_i, ctx) => ctx.db.query("select user_id from bookings order by id") })
`,
})

export async function realUsers(port: number, plugins: Record<string, Record<string, string>> = { bookings: booking(), notes: notes() }) {
  const root = repo(plugins, { people: true, users: true, triggers: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins.filter((p) => p.state !== "running")))
  const server = await serve(loader, port)
  const users = loader.need<UsersApi>("users")!
  const mail = loader.need<MailApi>("mail")!
  const close = async () => {
    await server.close()
    await loader.stop()
    rm(root)
  }
  return { root, loader, users, mail, address: server.address, close }
}

/** Sign a new user up by email code on the Site, all the way through the welcome page. */
export async function signUp(s: { address: string; mail: MailApi }, email: string, name: string) {
  const b = new Browser(s.address)
  const r1 = await b.go("/account/sign-in", { email, next: "/account" })
  assert.equal(r1.status, 303)
  assert.match(r1.location, /^\/account\/sign-in\/code\?email=/)
  const code = await codeFor(s.mail, email)
  const r2 = await b.go("/account/sign-in/code", { email, code, next: "/account" })
  assert.equal(r2.status, 303, r2.text)
  assert.equal(r2.location, "/account/welcome")
  const r3 = await b.go("/account/welcome", { name, terms: "yes", next: "/account" })
  assert.equal(r3.status, 303, r3.text)
  assert.equal(r3.location, "/account/passkey/add")
  return b
}

const userOf = async (s: { users: UsersApi; loader: Loader }, email: string): Promise<Person> => {
  const list: any = await s.loader.call("users.list", { search: email }, DEV_OWNER)
  return (await s.users.person(list.users[0].id))!
}

test("a user signs up by email code, names themselves, and lands on their account; the same answer for an unknown email", async () => {
  const s = await realUsers(4791)
  try {
    const b = await signUp(s, "anna@example.com", "Anna")
    const acc = await b.go("/account")
    assert.equal(acc.status, 200)
    assert.match(acc.text, /Anna/)
    assert.match(acc.text, /anna@example\.com/)
    // The passkey offer: a page, with the standard library's ceremony as its script.
    const pk = await b.go("/account/passkey/add")
    assert.match(pk.text, /Next time, use your fingerprint or face/)
    const js = await b.go("/account/passkey.js")
    assert.equal(js.status, 200)
    assert.match(js.text, /generate-register-options/)
    // The engine answers the passkey's own address for a signed-in user.
    const opts = await b.go("/account/api/passkey/generate-register-options", undefined, { accept: "application/json" })
    assert.equal(opts.status, 200, opts.text)
    assert.equal(JSON.parse(opts.text).rp.id, "127.0.0.1")

    // Sign-up closed: an unknown email gets the very same page, and no mail goes out.
    await s.loader.call("users.set", { signUp: "nobody" }, DEV_OWNER)
    const stranger = new Browser(s.address)
    const r = await stranger.go("/account/sign-in", { email: "nobody@example.com" })
    assert.equal(r.status, 303)
    const page = await stranger.go(r.location)
    assert.match(page.text, /If nobody@example\.com can sign in here, a 6-digit code is on its way/)
    assert.equal((await s.mail.caught("nobody@example.com")).length, 0)
    // A known user still signs in.
    const again = new Browser(s.address)
    await again.go("/account/sign-in", { email: "anna@example.com" })
    const code = await codeFor(s.mail, "anna@example.com")
    const r2 = await again.go("/account/sign-in/code", { email: "anna@example.com", code })
    assert.equal(r2.status, 303)
    assert.equal(r2.location, "/account/passkey/add")
  } finally {
    await s.close()
  }
})

test("limits: three codes per email in 15 minutes, five tries per code, ten wrong codes per email", async () => {
  const s = await realUsers(4796)
  try {
    const b = new Browser(s.address)
    for (let i = 0; i < 3; i++) assert.equal((await b.go("/account/sign-in", { email: "bo@example.com" })).status, 303)
    const fourth = await b.go("/account/sign-in", { email: "bo@example.com" })
    assert.equal(fourth.status, 429)
    assert.match(fourth.text, /Too many codes/)
    const code = await codeFor(s.mail, "bo@example.com")
    const wrongCode = code === "000000" ? "111111" : "000000"
    for (let i = 0; i < 5; i++) assert.equal((await b.go("/account/sign-in/code", { email: "bo@example.com", code: wrongCode })).status, 400)
    // Five wrong tries used the code up: even the right one no longer works.
    assert.equal((await b.go("/account/sign-in/code", { email: "bo@example.com", code })).status, 400)
    for (let i = 0; i < 4; i++) await b.go("/account/sign-in/code", { email: "bo@example.com", code: wrongCode })
    const waits = await b.go("/account/sign-in/code", { email: "bo@example.com", code })
    assert.equal(waits.status, 429)
  } finally {
    await s.close()
  }
})

test("a user's cookie never reaches the team's app, and a user runs only tools opened to users, on their own rows", async () => {
  const s = await realUsers(4801)
  try {
    const anna = await signUp(s, "anna@example.com", "Anna")
    // The team's app, its calls and its agent door know nothing of a user's cookie.
    assert.equal((await anna.go("/")).location, "/sign-in")
    assert.equal((await anna.go("/settings")).location.startsWith("/sign-in"), true)
    assert.equal((await anna.call("notes.list")).error, "needs_sign_in")
    assert.equal((await anna.call("users.list")).error, "needs_sign_in")

    const a = await userOf(s, "anna@example.com")
    assert.equal(a.kind, "user")
    await signUp(s, "bo@example.com", "Bo")
    const bo = await userOf(s, "bo@example.com")
    // Every tool not opened to users refuses, base tools included.
    for (const t of s.loader.tools()) {
      const open = ["bookings.classes", "bookings.book", "bookings.mine", "bookings.cancel", "bookings.note", "bookings.notes", "users.me", "users.my_data", "users.rename"]
      if (open.includes(t.name)) continue
      // A tool hidden from users is not there for them at all.
      const hidden = ["agent.calls"].includes(t.name)
      await assert.rejects(s.loader.call(t.name, {}, a), (e: any) => e.code === (hidden ? "no_such_tool" : "not_shared"), t.name)
    }
    await s.loader.call("bookings.book", { id: 1 }, a)
    await s.loader.call("bookings.book", { id: 1 }, bo)
    assert.deepEqual(((await s.loader.call("bookings.mine", {}, a)) as any[]).map((r) => r.user_id), [a.id])
    assert.deepEqual(((await s.loader.call("bookings.mine", {}, bo)) as any[]).map((r) => r.user_id), [bo.id])
    // Cancelling someone else's booking finds nothing.
    const boBooking = ((await s.loader.call("bookings.mine", {}, bo)) as any[])[0].id
    assert.deepEqual(await s.loader.call("bookings.cancel", { id: boBooking }, a), { cancelled: 0 })
    // Booking for someone else is refused by the database.
    await assert.rejects(s.loader.call("bookings.book", { id: 1, for: bo.id }, a), /row-level security/)
    // The team sees every row.
    assert.equal(((await s.loader.call("bookings.all", {}, DEV_OWNER)) as any[]).length, 2)
    // A full class says so.
    await s.loader.call("bookings.book", { id: 2 }, a)
    await assert.rejects(s.loader.call("bookings.book", { id: 2 }, bo), /That class is full/)
  } finally {
    await s.close()
  }
})

test("users who belong together: a group shares its rows, a parent acts for a child", async () => {
  const s = await realUsers(4806)
  try {
    for (const [e, n] of [["mum@example.com", "Mum"], ["kid@example.com", "Kid"], ["other@example.com", "Other"]]) await signUp(s, e!, n!)
    const mum = await userOf(s, "mum@example.com")
    const kid = await userOf(s, "kid@example.com")
    const other = await userOf(s, "other@example.com")
    const g: any = await s.loader.call("users.group_make", { name: "The Smiths", users: ["mum@example.com", "kid@example.com"] }, DEV_OWNER)
    assert.ok(g.id)
    // Rows of a group are its members'.
    await s.loader.call("bookings.note", { text: "Pick up at 5" }, (await s.users.person(mum.id))!)
    assert.deepEqual(await s.loader.call("bookings.notes", {}, (await s.users.person(kid.id))!), [{ text: "Pick up at 5" }])
    assert.deepEqual(await s.loader.call("bookings.notes", {}, (await s.users.person(other.id))!), [])
    // Acting for: the parent books for the child and sees the child's bookings; the child does not see the parent's.
    await assert.rejects(s.loader.call("bookings.book", { id: 1, for: kid.id }, mum), /row-level security/)
    await s.loader.call("users.act_for", { user: "mum@example.com", for: "kid@example.com" }, DEV_OWNER)
    const mumNow = (await s.users.person(mum.id))!
    await s.loader.call("bookings.book", { id: 1, for: kid.id }, mumNow)
    await s.loader.call("bookings.book", { id: 1 }, mumNow)
    assert.equal(((await s.loader.call("bookings.mine", {}, mumNow)) as any[]).length, 2)
    assert.deepEqual(((await s.loader.call("bookings.mine", {}, (await s.users.person(kid.id))!)) as any[]).map((r) => r.user_id), [kid.id])
    const me: any = await s.loader.call("users.me", {}, mumNow)
    assert.equal(me.groups[0].name, "The Smiths")
    assert.equal(me.actsFor[0].email, "kid@example.com")
  } finally {
    await s.close()
  }
})

test("data rights: a copy holds every owned row, erasing follows each table's rule, and stays erased after a restore", async () => {
  const s = await realUsers(4811)
  try {
    const b = await signUp(s, "anna@example.com", "Anna")
    const a = await userOf(s, "anna@example.com")
    await s.loader.call("bookings.book", { id: 1 }, a)
    // A copy, on the data page, right after signing in.
    const copy = await b.go("/account/data/copy", {})
    assert.equal(copy.status, 200, copy.text)
    const data = JSON.parse(copy.text)
    assert.equal(data.you.email, "anna@example.com")
    assert.deepEqual(data.rows.map((r: any) => `${r.plugin}.${r.table}`).sort(), ["bookings.bookings", "bookings.receipts"])
    assert.equal(data.consents[0].what, "terms")
    // The same through the user's own tool (for their agent).
    assert.equal(((await s.loader.call("users.my_data", {}, a)) as any).you.id, a.id)
    // Asking to be erased: signed out, blocked, erased after the wait.
    const ask = await b.go("/account/data/erase", {})
    assert.equal(ask.status, 200)
    assert.match(ask.text, /will be erased/)
    assert.equal(await s.users.person(a.id), undefined)
    // The team runs it now: bookings deleted, the receipt kept without the name.
    const r: any = await s.loader.call("users.erase", { user: a.id, now: true }, DEV_OWNER)
    assert.deepEqual(r.rows.find((x: any) => x.table === "bookings"), { plugin: "bookings", table: "bookings", deleted: 1, cleared: 0, kept: 0 })
    assert.deepEqual(r.rows.find((x: any) => x.table === "receipts"), { plugin: "bookings", table: "receipts", deleted: 0, cleared: 1, kept: 0 })
    assert.equal(((await s.loader.call("bookings.all", {}, DEV_OWNER)) as any[]).length, 0)
    // A restore from an older backup brings the user back: the next start erases them again (the vault kept the id).
    await s.loader.stop()
    const { PGlite } = await import("@electric-sql/pglite")
    const pg = new PGlite(`${s.root}/.singular/db`)
    await pg.query(`insert into plugin_users."user" (id, name, email, "emailVerified", "createdAt", "updatedAt", state) values ($1, 'Anna', 'anna@example.com', true, now(), now(), 'active')`, [a.id])
    await pg.close()
    const again = new Loader(s.root, { mode: "real", log: () => {} })
    await again.start()
    try {
      for (let i = 0; i < 50 && (await again.need<UsersApi>("users")!.person(a.id)); i++) await new Promise((r) => setTimeout(r, 100))
      assert.equal(await again.need<UsersApi>("users")!.person(a.id), undefined)
      await assert.rejects(again.call("users.get", { user: a.id }, DEV_OWNER), /There is no user/)
    } finally {
      await again.stop()
    }
  } finally {
    await s.close()
  }
})

test("the team's side: add a user who claims the account with a code, import thousands, block, settings, the word", async () => {
  const s = await realUsers(4816)
  try {
    const added: any = await s.loader.call("users.add", { email: "eva@example.com", name: "Eva" }, DEV_OWNER)
    assert.equal(added.user.state, "invited")
    // Sign-up closed to strangers, the added user still claims their account.
    await s.loader.call("users.set", { signUp: "invited", word: { one: "Player", many: "Players" } }, DEV_OWNER)
    const b = new Browser(s.address)
    await b.go("/account/sign-in", { email: "eva@example.com" })
    const r = await b.go("/account/sign-in/code", { email: "eva@example.com", code: await codeFor(s.mail, "eva@example.com") })
    assert.equal(r.location, "/account/welcome")
    assert.equal(((await s.loader.call("users.get", { user: "eva@example.com" }, DEV_OWNER)) as any).state, "active")
    assert.deepEqual((await s.loader.call("users.list", {}, DEV_OWNER) as any).word, { one: "Player", many: "Players" })
    // Five thousand at once.
    const t = Date.now()
    const rows = Array.from({ length: 5000 }, (_, i) => ({ email: `p${i}@example.com`, name: `P ${i}` }))
    const imp: any = await s.loader.call("users.import", { rows: [...rows, { email: "not an email" }, { email: "eva@example.com" }] }, DEV_OWNER)
    assert.equal(imp.made, 5000)
    assert.equal(imp.alreadyThere, 1)
    assert.deepEqual(imp.notEmails, ["not an email"])
    assert.ok(Date.now() - t < 30_000, `import took ${Date.now() - t} ms`)
    assert.equal(((await s.loader.call("users.list", {}, DEV_OWNER)) as any).total, 5001)
    // Block: signed out at once, no more sign-in.
    await s.loader.call("users.block", { user: "eva@example.com" }, DEV_OWNER)
    assert.equal((await b.go("/account")).location, "/account/sign-in")
    // Export, import and erase run at once for an owner or admin: their labels say what they do (Activity names them).
    assert.ok(!s.loader.tools().some((x) => (x as any).asks), "no tool asks first")
    const erase = s.loader.tools().find((x) => x.name === "users.erase")!
    assert.equal(erase.does, "Delete")
    // A member who is not an admin may look, not change.
    const sam: Person = { id: "m_sam", name: "Sam", role: "Member" }
    await assert.rejects(s.loader.call("users.block", { user: "p1@example.com" }, sam), /owner and admins/)
  } finally {
    await s.close()
  }
})

test("mail: news needs consent and carries a one-click unsubscribe; a signed bounce stops mail to that address", async () => {
  const s = await realUsers(4821)
  try {
    const b = new Browser(s.address)
    await b.go("/account/sign-in", { email: "news@example.com" })
    await b.go("/account/sign-in/code", { email: "news@example.com", code: await codeFor(s.mail, "news@example.com") })
    await b.go("/account/welcome", { name: "Nina", terms: "yes", news: "yes" })
    const nina = await userOf(s, "news@example.com")
    await signUp(s, "quiet@example.com", "Quiet")
    const quiet = await userOf(s, "quiet@example.com")
    assert.equal((await s.mail.send({ user: quiet.id }, { kind: "news", subject: "Hello", text: "News!" })).queued, false)
    assert.equal((await s.mail.send({ user: nina.id }, { kind: "news", subject: "Spring news", text: "News!" })).queued, true)
    let m: any
    for (let i = 0; i < 50 && !m; i++) {
      m = (await s.mail.caught("news@example.com")).find((x) => x.subject === "Spring news")
      await new Promise((r) => setTimeout(r, 100))
    }
    const link = /(http:\/\/127\.0\.0\.1:\d+\/account\/unsubscribe\?\S+)/.exec(m.text)![1]!
    const one = await fetch(link, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } })
    assert.equal(one.status, 200)
    assert.equal((await s.mail.send({ user: nina.id }, { kind: "news", subject: "More", text: "News!" })).queued, false)
    // A forged link does nothing.
    assert.equal((await fetch(link.replace(/t=[^&]+/, "t=forged"))).status, 400)
    // A bounce without the sender's signature is refused; signed, the address goes on the do-not-send list.
    const unsigned = await fetch(`${s.address}/_mail/events`, { method: "POST", body: JSON.stringify({ type: "email.bounced", email: "quiet@example.com" }), headers: { "content-type": "application/json" } })
    assert.equal(unsigned.status, 401)
    await s.loader.call("mail.events_secret", {}, DEV_OWNER)
    // No vault in this test: the secret sits in the data folder's small-secrets file, which the sending service would hold.
    const secret = JSON.parse(fs.readFileSync(`${s.root}/.singular/small-secrets.json`, "utf8"))["hook:mail/events"].value as string
    const body = JSON.stringify({ type: "email.bounced", email: "quiet@example.com" })
    const id = "msg_1"
    const ts = String(Math.floor(Date.now() / 1000))
    const sig = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${body}`).digest("base64")
    const signed = await fetch(`${s.address}/_mail/events`, { method: "POST", body, headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` } })
    assert.equal(signed.status, 200, await signed.text())
    const no = await s.mail.send("quiet@example.com", { kind: "needed", subject: "Receipt", text: "Thanks" })
    assert.equal(no.queued, false)
    assert.match(no.why!, /do-not-send/)
  } finally {
    await s.close()
  }
})

test("mail's named senders shape each mail the service's way; members' invitations and reset links go out through Mail", async () => {
  const { SENDERS } = await import("../base/mail/senders/index.ts")
  const out = { from: "Acme <hej@acme.example>", to: "kaj@example.com", subject: "Hej", text: "Text", html: "<p>Text</p>", headers: { "List-Unsubscribe": "<https://x>" } }
  assert.deepEqual(SENDERS.postmark!.body(out), { From: out.from, To: out.to, Subject: "Hej", TextBody: "Text", HtmlBody: "<p>Text</p>", Headers: [{ Name: "List-Unsubscribe", Value: "<https://x>" }], MessageStream: "outbound" })
  assert.deepEqual(SENDERS.resend!.body(out), { from: out.from, to: [out.to], subject: "Hej", text: "Text", html: "<p>Text</p>", headers: out.headers })
  assert.equal(SENDERS.postmark!.header, "X-Postmark-Server-Token: {key}")
  const s = await realUsers(4822)
  try {
    const owner = (await s.loader.need<any>("people").admins())[0] ?? DEV_OWNER
    // Picking a sender by name fills in its address; the status lists them with the header for the key.
    const set = (await s.loader.call("mail.set", { sender: "postmark", from: "Acme <hej@acme.example>" }, DEV_OWNER)) as any
    assert.equal(set.api, "https://api.postmarkapp.com/email")
    const st = (await s.loader.call("mail.status", {}, DEV_OWNER)) as any
    assert.equal(st.sender, "postmark")
    assert.deepEqual(st.senders.map((x: any) => x.id), ["json", "resend", "postmark"])
    await assert.rejects(s.loader.call("mail.set", { sender: "pigeon" }, DEV_OWNER), /must be one of "json", "resend", "postmark"/)
    // No sending account yet: an invitation is caught in the mailbox, and the link is given to copy too.
    const inv = (await s.loader.call("members.invite", { email: "kaj@example.com", role: "Member" }, owner)) as any
    assert.equal(inv.mailed, "caught")
    assert.match(inv.note, /mailbox/)
    let m: any
    for (let i = 0; i < 50 && !m; i++) {
      m = (await s.mail.caught("kaj@example.com"))[0]
      if (!m) await new Promise((r) => setTimeout(r, 100))
    }
    assert.match(m.subject, /invited you to Acme/)
    assert.ok(m.text.includes(inv.link), "the mail holds the link")
  } finally {
    await s.close()
  }
})

test("a plugin's mail is a Send: never from a View or Edit tool, and at most its hourly limit", async () => {
  const t = (does: string, name: string): string => `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "${does}", about: "${name}.", run: async (_i, ctx: any) => ctx.mail.send("someone@example.com", { kind: "needed", subject: "${name}", text: "Hello" }) })\n`
  const root = repo({ shop: { "plugin.json": manifest("shop"), "views/list.tsx": VIEW, "tools/peek.ts": t("View", "Peek"), "tools/change.ts": t("Edit", "Change"), "tools/receipt.ts": t("Send", "Receipt") } }, { people: true, users: true })
  const had = process.env.SINGULAR_MAIL_HOURLY
  process.env.SINGULAR_MAIL_HOURLY = "2"
  const l = new Loader(root, { mode: "dev", log: () => {} })
  await l.start()
  try {
    for (const tool of ["shop.peek", "shop.change"]) await assert.rejects(l.call(tool, {}, DEV_OWNER), /may send mail only from a tool that says it Sends/)
    assert.equal(((await l.call("shop.receipt", {}, DEV_OWNER)) as any).queued, true)
    assert.equal(((await l.call("shop.receipt", {}, DEV_OWNER)) as any).queued, true)
    await assert.rejects(l.call("shop.receipt", {}, DEV_OWNER), /sent 2 mails in the last hour, its limit/)
    // The base's own mail (a sign-in code) is not counted.
    assert.equal((await l.need<MailApi>("mail")!.send("someone@example.com", { kind: "needed", subject: "Code", text: "123456" })).queued, true)
  } finally {
    if (had === undefined) delete process.env.SINGULAR_MAIL_HOURLY
    else process.env.SINGULAR_MAIL_HOURLY = had
    await l.stop()
    rm(root)
  }
})
