// Members on the sign-in engine (Better Auth): a
// browser signed in before stays signed in; recovery codes; a reset by mail lands in the mailbox; the passkey
// ceremony's addresses answer. Run in the real mode, where everyone signs in.
import assert from "node:assert/strict"
import { createHash, randomBytes, scryptSync } from "node:crypto"
import { test } from "node:test"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { serve } from "../src/dev.ts"
import { Loader } from "../src/loader.ts"
import type { Db, Person } from "../src/types.ts"
import { Browser, notes, repo, rm } from "./helpers.ts"

const PW = "correct horse battery"

async function real(port: number) {
  const root = repo({ notes: notes() }, { people: true, extra: ["base:mail"] })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins))
  const server = await serve(loader, port)
  const people = loader.need<any>("people")!
  const mail = loader.need<any>("mail")!
  const owner: Person = { id: "system", name: "Test", role: "Owner" }
  // Members' own corner of the database, as Members itself reaches it.
  const db = (): Db => (loader as any).toolCtx((loader as any).entries.get("members"), owner, {}).db
  const close = async () => {
    await server.close()
    await loader.stop()
    rm(root)
  }
  return { root, loader, people, mail, db, address: server.address, close }
}

const keyOf = (html: string) => /Or type this key: ([A-Z2-7 ]+)</.exec(html)![1]!.replace(/ /g, "")

/** A password hash as Singular made them before the engine: scrypt, N 32768, r 8, p 1. */
const oldHash = (pw: string) => {
  const salt = randomBytes(16)
  return `scrypt$32768$${salt.toString("base64url")}$${scryptSync(pw.normalize("NFKC"), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString("base64url")}`
}

async function caught(mail: any, to: string) {
  for (let i = 0; i < 50; i++) {
    const m = (await mail.caught(to))[0]
    if (m) return m
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`No mail to ${to}`)
}

test("a browser signed in before stays in; obsolete password hashes are refused", async () => {
  const s = await real(4840)
  try {
    // The owner, as anyone becomes it.
    const b = new Browser(s.address)
    const { link } = await s.people.ownerLink()
    await b.go(link, { email: "elias@acme.example", password: PW })
    const key = keyOf((await b.go("/sign-in/setup")).text)
    assert.equal((await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })).location, "/")

    // Kaj was a member before the move: his password an old scrypt hash, a browser of his signed in, in the old table.
    const db = s.db()
    const hash = oldHash("kajs own long password")
    await db.query("insert into members (id, email, name, role, password) values ('m_kaj', 'Kaj@Acme.example', 'Kaj', 'Member', $1)", [hash])
    // What the move does to every row (migrations/005): the email in lower case, the hash to the engine's account.
    await db.query("update members set email = lower(email) where id = 'm_kaj'")
    await db.query(`insert into "account" ("id", "accountId", "providerId", "userId", "password", "createdAt", "updatedAt") values ('pw_m_kaj', 'm_kaj', 'credential', 'm_kaj', $1, now(), now())`, [hash])
    const token = randomBytes(32).toString("base64url")
    await db.query("insert into sessions (id, member, stage, device, ends_at) values ($1, 'm_kaj', 'in', 'Firefox on a computer', now() + interval '20 days')", [createHash("sha256").update(token).digest("base64url")])

    // The browser from before: still in, and on the first page its session moves to the engine.
    const before = new Browser(s.address)
    before.jar.set("singular_session", token)
    assert.equal((await before.call("members.me")).result.name, "Kaj")
    const home = await before.go("/")
    assert.equal(home.status, 200)
    assert.ok(before.jar.has("singular-member.session_token"), "it now holds the engine's cookie")
    assert.ok(!before.jar.get("singular_session"), "and the old one is cleared")
    assert.equal((await db.query("select 1 from sessions where member = 'm_kaj'")).length, 0, "the old row is gone")
    assert.equal((await before.call("members.me")).result.name, "Kaj")
    assert.deepEqual((await before.call("members.me")).result.signedIn.map((x: any) => x.device), ["Firefox on a computer"])

    const fresh = new Browser(s.address)
    assert.match((await fresh.go("/sign-in", { email: "kaj@acme.example", password: "kajs own long password" })).text, /do not match/)
  } finally {
    await s.close()
  }
})

test("recovery codes: the engine's backup codes, made from the browser with the password, each signs in once (even two at once), stored encrypted", async () => {
  const s = await real(4842)
  try {
    const b = new Browser(s.address)
    const { link } = await s.people.ownerLink()
    await b.go(link, { email: "elias@acme.example", password: PW })
    const key = keyOf((await b.go("/sign-in/setup")).text)
    assert.equal((await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })).location, "/")
    assert.equal((await b.call("members.me")).result.recoveryCodesLeft, 0)

    assert.match((await b.go("/sign-in/recovery")).text, /New recovery codes/)
    // The password first.
    assert.match((await b.go("/sign-in/recovery", { password: "not my password at all" })).text, /password does not match/)
    const page = await b.go("/sign-in/recovery", { password: PW })
    const codes = [...page.text.matchAll(/\b([A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5})\b/g)].map((m) => m[1]!)
    assert.equal(new Set(codes).size, 10, page.text.slice(0, 400))
    assert.equal((await b.call("members.me")).result.recoveryCodesLeft, 10)
    // Kept encrypted by the engine, never as written.
    const row = (await s.db().query(`select "backupCodes" from "twoFactor"`))[0] as any
    assert.ok(row && !codes.some((c) => row.backupCodes.includes(c)))
    // Not through an agent: no tool makes them.
    assert.ok(!s.loader.tools().some((t: any) => /recovery/.test(t.name)))

    const c = new Browser(s.address)
    assert.match((await c.go("/sign-in", { email: "elias@acme.example", password: PW })).location!, /^\/sign-in\/second/)
    assert.equal((await c.go("/sign-in/second", { code: codes[0]!.toLowerCase() })).location, "/")
    assert.equal((await c.call("members.me")).result.recoveryCodesLeft, 9)
    // Each works once.
    const d = new Browser(s.address)
    await d.go("/sign-in", { email: "elias@acme.example", password: PW })
    assert.match((await d.go("/sign-in/second", { code: codes[0]! })).text, /does not match/)
    assert.equal((await d.go("/sign-in/second", { code: codes[1]! })).location, "/")
    // Two browsers with one code at the same moment: one gets in.
    const [x, y] = [new Browser(s.address), new Browser(s.address)]
    await x.go("/sign-in", { email: "elias@acme.example", password: PW })
    await y.go("/sign-in", { email: "elias@acme.example", password: PW })
    const both = await Promise.all([x.go("/sign-in/second", { code: codes[3]! }), y.go("/sign-in/second", { code: codes[3]! })])
    assert.equal(both.filter((r) => r.location === "/").length, 1, "a code works once")
    // Making new ones ends the old.
    await b.go("/sign-in/recovery", { password: PW })
    const e = new Browser(s.address)
    await e.go("/sign-in", { email: "elias@acme.example", password: PW })
    assert.match((await e.go("/sign-in/second", { code: codes[2]! })).text, /does not match/)
  } finally {
    await s.close()
  }
})

test("forgot the password: a reset link by mail lands in the mailbox, works once, and signs out the old sessions", async () => {
  const s = await real(4844)
  try {
    const b = new Browser(s.address)
    const { link } = await s.people.ownerLink()
    await b.go(link, { email: "elias@acme.example", password: PW })
    const key = keyOf((await b.go("/sign-in/setup")).text)
    await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })
    const owner = (await s.people.person("elias@acme.example"))!
    const inv = await s.loader.call("members.invite", { email: "maja@acme.example", role: "Member" }, owner)
    const maja = new Browser(s.address)
    assert.equal((await maja.go((inv as any).link, { name: "Maja", password: PW })).location, "/")
    assert.equal((await maja.call("members.me")).result.name, "Maja")

    const x = new Browser(s.address)
    assert.match((await x.go("/sign-in")).text, /sign-in\/forgot/)
    assert.match((await x.go("/sign-in/forgot")).text, /Choose a new password/)
    // The same answer whether or not the email is a member's.
    assert.match((await x.go("/sign-in/forgot", { email: "nobody@acme.example" })).text, /If nobody@acme\.example is a member of Acme, a link is on its way/)
    assert.match((await x.go("/sign-in/forgot", { email: "maja@acme.example" })).text, /a link is on its way/)
    const m = await caught(s.mail, "maja@acme.example")
    assert.match(m.subject, /Choose a new password for Acme/)
    const url = /(http:\/\/\S+\/sign-in\/reset\?token=\S+)/.exec(m.text)![1]!
    assert.equal((await s.mail.caught("nobody@acme.example")).length, 0)

    assert.match((await x.go(url)).text, /Choose a new password/)
    const token = new URL(url).searchParams.get("token")!
    assert.match((await x.go("/sign-in/reset", { token, password: "short" })).text, /at least 12 characters/)
    assert.match((await x.go("/sign-in/reset", { token, password: "a brand new password" })).text, /Your new password is saved/)
    assert.match((await x.go("/sign-in/reset", { token, password: "another new password" })).text, /no longer works/, "once")
    assert.equal((await maja.call("members.me")).ok, false, "signed out everywhere")
    assert.match((await x.go("/sign-in", { email: "maja@acme.example", password: PW })).text, /do not match/)
    assert.equal((await x.go("/sign-in", { email: "maja@acme.example", password: "a brand new password" })).location, "/")
  } finally {
    await s.close()
  }
})

test("passkeys: the ceremony's addresses answer for a signed-in member, and sign-in offers one", async () => {
  const s = await real(4846)
  try {
    const b = new Browser(s.address)
    const { link } = await s.people.ownerLink()
    await b.go(link, { email: "elias@acme.example", password: PW })
    const key = keyOf((await b.go("/sign-in/setup")).text)
    await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })
    // On a bare address browsers refuse passkeys: none is offered. At localhost (or a domain) they are.
    assert.doesNotMatch((await new Browser(s.address).go("/sign-in")).text, /Use a passkey/)
    assert.match((await new Browser(s.address).go("/sign-in/passkey")).text, /Passkeys need a name/)
    assert.equal((await b.call("members.me")).result.passkeysHere, false)
    s.loader.address = s.address.replace("127.0.0.1", "localhost")
    assert.equal((await b.call("members.me")).result.passkeysHere, true)
    assert.match((await new Browser(s.address).go("/sign-in")).text, /Use a passkey/)
    assert.match((await new Browser(s.address).go("/sign-in/passkey")).text, /Sign in with a passkey/)
    const js = await fetch(`${s.address}/sign-in/passkey.js`)
    assert.equal(js.status, 200)
    assert.match(await js.text(), /\/sign-in\/api/)
    assert.match((await b.go("/sign-in/passkey/add")).text, /Make a passkey/)
    const o = await fetch(`${s.address}/sign-in/api/passkey/generate-register-options`, { headers: { cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join("; ") } })
    assert.equal(o.status, 200)
    const opts = (await o.json()) as any
    assert.equal(opts.rp.id, "localhost")
    assert.equal(opts.user.name, "elias@acme.example")
    // Not signed in: no options to make one.
    assert.equal((await fetch(`${s.address}/sign-in/api/passkey/generate-register-options`)).status, 401)
    // Only the passkey part of the engine answers here.
    assert.equal((await fetch(`${s.address}/sign-in/api/sign-up/email`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 404)
  } finally {
    await s.close()
  }
})
