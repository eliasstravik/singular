// Members and Share: signing in (with the second step for owners and admins), links, the four roles, who may let in
// whom, and Share enforced on every tool call. Run in the real mode, where everyone signs in.
import assert from "node:assert/strict"
import { test } from "node:test"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { serve } from "../src/dev.ts"
import { Loader } from "../src/loader.ts"
import type { Person } from "../src/types.ts"
import { Browser, notes, repo, rm } from "./helpers.ts"

type People = {
  ownerLink: () => Promise<{ link: string }>
  person: (id: string) => Promise<Person | undefined>
  setMaker: (plugin: string, member: string) => Promise<void>
}

async function real(port: number) {
  const root = repo({ notes: notes() }, { people: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins))
  const server = await serve(loader, port)
  const people = loader.need<People>("people")!
  const close = async () => {
    await server.close()
    await loader.stop()
    rm(root)
  }
  return { root, loader, people, address: server.address, close }
}

const keyOf = (html: string) => /Or type this key: ([A-Z2-7 ]+)</.exec(html)![1]!.replace(/ /g, "")
const PW = "correct horse battery"

/** Become the owner through the owner link, with the second step set up. Returns the browser and the code key. */
async function becomeOwner(s: Awaited<ReturnType<typeof real>>, email = "elias@acme.example") {
  const b = new Browser(s.address)
  const { link } = await s.people.ownerLink()
  const r = await b.go(link, { email, password: PW })
  assert.equal(r.status, 303)
  assert.equal(r.location, "/sign-in/setup")
  const key = keyOf((await b.go("/sign-in/setup")).text)
  assert.equal((await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })).location, "/")
  return { b, key }
}

async function join(s: { address: string }, link: string, name: string, password = PW) {
  const b = new Browser(s.address)
  const r = await b.go(link, { name, password })
  assert.equal(r.status, 303, r.text)
  return { b, r }
}

test("the owner link, the second step, signing in and out", async () => {
  const s = await real(4720)
  try {
    const b = new Browser(s.address)
    // The real one always asks for sign-in; with no owner yet it says how to get one.
    assert.equal((await b.go("/")).location, "/sign-in")
    assert.match((await b.go("/sign-in")).text, /no owner yet.*owner-link command/)

    const { link } = await s.people.ownerLink()
    assert.match(link, new RegExp(`^${s.address}/join/[A-Za-z0-9_-]{43}$`))
    const page = await b.go(link)
    assert.match(page.text, /You are the owner of Acme/)
    assert.match(page.text, /Choose a password\. This link works once\./)
    assert.match((await b.go(link, { email: "elias@acme.example", password: "short" })).text, /at least 12 characters/)
    // A form from another site is refused.
    assert.equal((await b.go(link, { email: "elias@acme.example", password: PW }, { origin: "https://evil.example" })).status, 403)

    const made = await b.go(link, { email: "elias@acme.example", password: PW })
    assert.equal(made.location, "/sign-in/setup")
    const setup = await b.go("/sign-in/setup")
    assert.match(setup.text, /Set up your second step/)
    assert.match(setup.text, /<svg/)
    const key = keyOf(setup.text)
    // Not in yet: the second step is still to do.
    assert.equal((await b.go("/")).location, "/sign-in")
    assert.match((await b.go("/sign-in/setup", { code: "000000" })).text, /That code does not match/)
    assert.equal((await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })).location, "/")
    const home = await b.go("/")
    assert.equal(home.status, 200)
    assert.match(home.text, /id="singular-boot">\{"surface":"web","signedIn":true/)
    assert.deepEqual((await b.call("ui.frame")).result.me, { id: (await b.call("members.me")).result.id, name: "elias", role: "Owner", email: "elias@acme.example" })
    assert.equal((await b.call("members.me")).result.agentAddress, `${s.address}/agent`)
    // The link worked once.
    assert.match((await b.go(link)).text, /This link no longer works/)

    assert.equal((await b.go("/sign-in/out", {})).location, "/sign-in")
    assert.equal((await b.go("/")).location, "/sign-in")
    assert.match((await b.go("/sign-in", { email: "elias@acme.example", password: "wrong password!" })).text, /That email and password do not match/)
    const in1 = await b.go("/sign-in", { email: "Elias@Acme.example", password: PW, next: "/agent/authorize?x=1" })
    assert.equal(in1.location, "/sign-in/second?next=%2Fagent%2Fauthorize%3Fx%3D1")
    assert.match((await b.go("/sign-in/second")).text, /Enter the 6 digits from your code app/)
    // A code works once: the one used at setup is refused, the next one is taken.
    assert.match((await b.go("/sign-in/second", { code: codeAt(key, stepNow()), next: "/agent/authorize?x=1" })).text, /does not match/)
    assert.equal((await b.go("/sign-in/second", { code: codeAt(key, stepNow() + 1), next: "/agent/authorize?x=1" })).location, "/agent/authorize?x=1")
    // Somewhere else is not a place to go next.
    const b2 = new Browser(s.address)
    assert.match((await b2.go("/sign-in?next=//evil.example")).text, /Sign in to Acme/)
    assert.ok(!(await b2.go("/sign-in?next=//evil.example")).text.includes("evil.example"))

    // Too many wrong passwords for one email: it waits.
    for (let i = 0; i < 10; i++) await b2.go("/sign-in", { email: "kaj@acme.example", password: "not the one " + i })
    assert.match((await b2.go("/sign-in", { email: "kaj@acme.example", password: "whatever it is" })).text, /Too many tries/)

    // Nobody locks someone else out: ten wrong tries for the owner from one address stop that address only; the right
    // password from another address still signs in (after a short wait).
    process.env.SINGULAR_TRUST_PROXY = "1"
    try {
      const from = (ip: string) => ({ "x-forwarded-for": ip })
      for (let i = 0; i < 10; i++) await b2.go("/sign-in", { email: "elias@acme.example", password: "not it " + i }, from("10.9.9.1"))
      assert.match((await b2.go("/sign-in", { email: "elias@acme.example", password: PW }, from("10.9.9.1"))).text, /Too many tries/)
      const t = Date.now()
      const other = await new Browser(s.address).go("/sign-in", { email: "elias@acme.example", password: PW }, from("10.9.9.2"))
      assert.match(other.location, /^\/sign-in\/second/, "the right password from a new address goes on")
      assert.ok(Date.now() - t >= 200, "after a growing wait")
    } finally {
      delete process.env.SINGULAR_TRUST_PROXY
    }
  } finally {
    await s.close()
  }
})

test("members: invitations, the four roles, and you can only let in people below you", async () => {
  const s = await real(4730)
  try {
    const { key } = await becomeOwner(s)
    const owner = (await s.people.person("elias@acme.example"))!
    const call = (tool: string, input: unknown, as: Person) => s.loader.call(tool, input, as)

    const inv = (await call("members.invite", { email: "maja@acme.example", role: "Admin" }, owner)) as any
    assert.match(inv.note, /works once, for 7 days/)
    const listed = (await call("members.list", {}, owner)) as any
    assert.deepEqual(listed.invited.map((i: any) => [i.email, i.role, i.daysLeft]), [["maja@acme.example", "Admin", 7]])
    // Copying the invitation again makes a new link; the old one stops.
    const inv2 = (await call("members.invite_link", { email: "maja@acme.example" }, owner)) as any
    assert.match((await new Browser(s.address).go(inv.link)).text, /no longer works/)
    const invitePage = await new Browser(s.address).go(inv2.link)
    assert.match(invitePage.text, /Elias invited you to Acme/)
    assert.match(invitePage.text, /You join as an Admin; that is the role elias picked\./)
    const maja = await join(s, inv2.link, "Maja Lind")
    assert.equal(maja.r.location, "/sign-in/setup", "an admin sets up the second step")
    const majaP = (await s.people.person("maja@acme.example"))!
    assert.equal(majaP.role, "Admin")

    // An admin invites members and guests, never an admin.
    await assert.rejects(call("members.invite", { email: "x@acme.example", role: "Admin" }, majaP), { code: "not_allowed", message: /Only the owner invites or makes an admin/ })
    const kajInv = (await call("members.invite", { email: "kaj@acme.example", role: "Member" }, majaP)) as any
    const kaj = await join(s, kajInv.link, "Kaj Berg")
    assert.equal(kaj.r.location, "/", "a member needs no second step")
    assert.deepEqual((await kaj.b.call("ui.frame")).result.me.role, "Member")
    assert.equal((await kaj.b.call("ui.frame")).result.me.name, "Kaj Berg")
    const petraInv = (await call("members.invite", { email: "petra@acme.example", role: "Guest" }, majaP)) as any
    await join(s, petraInv.link, "Petra Holm")
    const kajP = (await s.people.person("kaj@acme.example"))!
    const petraP = (await s.people.person("petra@acme.example"))!

    // What each role sees of Members.
    const forKaj = (await call("members.list", {}, kajP)) as any
    assert.deepEqual(forKaj.members.map((m: any) => [m.name, m.role]), [["elias", "Owner"], ["Maja Lind", "Admin"], ["Kaj Berg", "Member"], ["Petra Holm", "Guest"]])
    assert.equal(forKaj.members[0].email, undefined, "a member sees a read-only list of names and roles")
    assert.equal(forKaj.invited, undefined)
    await assert.rejects(call("members.list", {}, petraP), { code: "not_allowed" })
    await assert.rejects(call("members.invite", { email: "y@acme.example", role: "Guest" }, kajP), { code: "not_allowed", message: /Only the owner and admins/ })

    // You can only let in people below you.
    await call("members.set_role", { member: "kaj@acme.example", role: "Guest" }, majaP)
    await call("members.set_role", { member: "kaj@acme.example", role: "Member" }, majaP)
    // Raised to admin, they sign in again (with the second step an admin needs); a step down keeps them signed in.
    assert.equal((await kaj.b.call("ui.frame")).ok, true)
    await call("members.set_role", { member: "kaj@acme.example", role: "Admin" }, owner)
    assert.equal((await kaj.b.call("ui.frame")).ok, false, "their sessions ended")
    await call("members.set_role", { member: "kaj@acme.example", role: "Member" }, owner)
    const maja2Inv = (await call("members.invite", { email: "olof@acme.example", role: "Admin" }, owner)) as any
    await join(s, maja2Inv.link, "Olof")
    await assert.rejects(call("members.set_role", { member: "olof@acme.example", role: "Member" }, majaP), { message: "Only the owner can change an admin." })
    await assert.rejects(call("members.reset_link", { member: "olof@acme.example" }, majaP), { message: "Only the owner can change an admin." })
    await assert.rejects(call("members.reset_link", { member: "elias@acme.example" }, majaP), { message: /owner-link command/ })
    await assert.rejects(call("members.set_role", { member: "kaj@acme.example", role: "Admin" }, majaP), { message: /Only the owner/ })

    // A reset link: once, 30 minutes; it sets a new password and signs out the old sessions.
    const reset = (await call("members.reset_link", { member: "kaj@acme.example" }, majaP)) as any
    assert.match(reset.note, /works once, for 30 minutes/)
    const rb = new Browser(s.address)
    assert.match((await rb.go(reset.link)).text, /Choose a new password.*For kaj@acme\.example/s)
    assert.equal((await rb.go(reset.link, { password: "a brand new password" })).location, "/")
    assert.equal((await kaj.b.go("/")).location, "/sign-in", "the old session ended")
    assert.equal((await new Browser(s.address).go("/sign-in", { email: "kaj@acme.example", password: "a brand new password" })).location, "/")

    // Reset of the second step: the admin sets it up again at next sign-in.
    await call("members.reset_second_step", { member: "olof@acme.example" }, owner)
    assert.equal((await new Browser(s.address).go("/sign-in", { email: "olof@acme.example", password: PW })).location, "/sign-in/setup")

    // Changing an email; the owner changes their own.
    await call("members.set_email", { member: "elias@acme.example", email: "boss@acme.example" }, owner)
    await assert.rejects(call("members.set_email", { member: "boss@acme.example", email: "x@acme.example" }, majaP), { message: /owner-link/ })
    await call("members.set_email", { member: "kaj@acme.example", email: "kaj.berg@acme.example" }, majaP)

    // Removing: signs out everywhere and passes their plugins to the owner.
    await s.people.setMaker("notes", kajP.id)
    const removed = (await call("members.remove", { member: "kaj.berg@acme.example" }, majaP)) as any
    assert.deepEqual(removed.pluginsPassedToOwner, ["notes"])
    assert.equal(await s.people.person(kajP.id), undefined)
    assert.equal((await rb.go("/")).location, "/sign-in")

    // Handing over the owner role.
    await assert.rejects(call("members.hand_over", { member: "olof@acme.example" }, majaP), { message: /Only the owner hands over/ })
    await call("members.hand_over", { member: "maja@acme.example" }, owner)
    assert.equal((await s.people.person(majaP.id))!.role, "Owner")
    assert.equal((await s.people.person(owner.id))!.role, "Admin")
    void key
  } finally {
    await s.close()
  }
})

test("Share: named people, the general-access ladder, a member's step up asks an admin once, and Sharing outside", async () => {
  const s = await real(4740)
  try {
    await becomeOwner(s)
    const owner = (await s.people.person("elias@acme.example"))!
    const call = (tool: string, input: unknown, as: Person, opts = {}) => s.loader.call(tool, input, as, opts)
    const make = async (email: string, role: string, name: string) => {
      const i = (await call("members.invite", { email, role }, owner)) as any
      await join(s, i.link, name)
      return (await s.people.person(email))!
    }
    const maja = await make("maja@acme.example", "Admin", "Maja Lind")
    const kaj = await make("kaj@acme.example", "Member", "Kaj Berg")
    const petra = await make("petra@acme.example", "Guest", "Petra Holm")
    const sara = await make("sara@acme.example", "Member", "Sara")

    // A plugin starts private to its maker (the owner, for one already in the repo). Admins are not let in by role.
    await call("notes.list", {}, owner)
    await assert.rejects(call("notes.list", {}, kaj), { code: "not_shared", message: "Notes is not shared with you. Ask elias, who made it." })
    await assert.rejects(call("notes.list", {}, maja), { code: "not_shared" })

    // Named people.
    await call("members.share_add", { plugin: "notes", member: "petra@acme.example" }, owner)
    assert.deepEqual(await call("notes.list", {}, petra), [], "real: no seed data")
    await assert.rejects(call("members.share", { plugin: "notes" }, petra), { message: /A guest does not see Share/ })

    // Anyone at the business: members, never guests by it.
    await call("members.share_general", { plugin: "notes", general: "business" }, owner)
    await call("notes.list", {}, kaj)
    await call("members.share_remove", { plugin: "notes", member: "petra@acme.example" }, owner)
    await assert.rejects(call("notes.list", {}, petra), { code: "not_shared" })

    // A member it is shared with looks, but cannot change.
    const view = (await call("members.share", { plugin: "notes" }, kaj)) as any
    assert.equal(view.canChange, false)
    assert.equal(view.note, "Only its maker and admins can change this.")
    assert.equal(view.generalWords, "Anyone at the business")
    await assert.rejects(call("members.share_general", { plugin: "notes", general: "invited" }, kaj), { message: "Only its maker and admins can change this." })

    // A member who is the maker moves it up: an admin says yes first, once per step.
    await s.people.setMaker("notes", sara.id)
    await call("members.share_general", { plugin: "notes", general: "invited" }, sara)
    const asked = (await call("members.share_general", { plugin: "notes", general: "link" }, sara)) as any
    assert.equal(asked.waitingForApproval, true)
    assert.equal(((await call("members.share", { plugin: "notes" }, sara)) as any).general, "invited", "nothing changed yet")
    const approvals = s.loader.need<any>("approvals")
    assert.deepEqual((await approvals.waiting(maja)).map((a: any) => a.id), [asked.id])
    assert.deepEqual(await approvals.waiting(sara), [], "the asker does not answer it")
    await assert.rejects(approvals.answer(asked.id, sara, true, "test"), /an admin answers it/)
    const done = await approvals.answer(asked.id, maja, true, "approvals")
    assert.equal(done.state, "done")
    assert.equal(done.answeredBy, "Maja Lind")
    assert.equal(((await call("members.share", { plugin: "notes" }, sara)) as any).general, "link")
    // Answered once: a second answer changes nothing.
    assert.equal((await approvals.answer(asked.id, owner, false, "approvals")).state, "done")
    await call("members.share_general", { plugin: "notes", general: "invited" }, sara)
    assert.equal(((await call("members.share_general", { plugin: "notes", general: "link" }, sara)) as any).general, "link", "that step was asked once already")

    // Sharing outside: owner only; off greys out Anyone with the link.
    await assert.rejects(call("members.sharing_outside", { on: false }, maja), { message: "Only the owner can change this." })
    await call("members.sharing_outside", { on: false }, owner)
    const greyed = (await call("members.share", { plugin: "notes" }, sara)) as any
    assert.equal(greyed.ladder[2].greyed, "Sharing outside is switched off by the owner")
    await call("members.share_general", { plugin: "notes", general: "business" }, owner)
    await assert.rejects(call("members.share_general", { plugin: "notes", general: "link" }, owner), { message: "Sharing outside is switched off by the owner." })
    // Base plugins are not shared: every member uses them by role.
    await assert.rejects(call("members.share", { plugin: "members" }, owner), { message: /part of the base/ })
  } finally {
    await s.close()
  }
})

test("a plugin already in the repo when the real one starts is the owner's, once there is an owner", async () => {
  const s = await real(4747)
  try {
    // Share is asked before anyone is the owner (the real one loads its plugins at start).
    const before = await (s.loader.need<{ shareOf: (p: string) => Promise<{ maker?: Person }> }>("people") as any).shareOf("notes")
    assert.equal(before.maker, undefined)
    const { b } = await becomeOwner(s)
    const after = await (s.loader.need("people") as any).shareOf("notes")
    assert.equal(after.maker?.role, "Owner")
    const page = await b.go("/notes")
    assert.equal(page.status, 200)
  } finally {
    await s.close()
  }
})

test("the real one's limits hold across a restart; https gets HSTS; HEAD answers like GET without a body; its log is JSON lines", async () => {
  const root = repo({ notes: notes() }, { people: true })
  const start = async () => {
    const loader = new Loader(root, { mode: "real", log: () => {} })
    await loader.start()
    return { loader, server: await serve(loader, 4790) }
  }
  let s = await start()
  try {
    // Ten wrong passwords for one email: the eleventh waits, and still waits after a restart (counted in the database).
    const b = new Browser(s.server.address)
    for (let i = 0; i < 10; i++) await b.go("/sign-in", { email: "kaj@acme.example", password: "not the password" })
    assert.match((await b.go("/sign-in", { email: "kaj@acme.example", password: "not the password" })).text, /Too many tries/)
    await s.server.close()
    await s.loader.stop()
    s = await start()
    assert.match((await new Browser(s.server.address).go("/sign-in", { email: "kaj@acme.example", password: "not the password" })).text, /Too many tries/, "the count outlived the restart")

    // HEAD: the same status and headers as GET, no body.
    const get = await fetch(`${s.server.address}/sign-in`)
    const head = await fetch(`${s.server.address}/sign-in`, { method: "HEAD" })
    assert.equal(head.status, get.status)
    assert.equal(head.headers.get("content-type"), get.headers.get("content-type"))
    assert.equal((await head.arrayBuffer()).byteLength, 0)
    assert.equal(head.headers.get("strict-transport-security"), null, "plain http on 127.0.0.1: no HSTS")
    // On its https address, browsers are told to keep to https.
    s.loader.address = "https://acme.example.ts.net"
    const onHttps = await fetch(`${s.server.address}/sign-in`, { headers: { host: "acme.example.ts.net" } })
    assert.equal(onHttps.headers.get("strict-transport-security"), "max-age=31536000")
  } finally {
    await s.server.close()
    await s.loader.stop()
    rm(root)
  }
  // The real one's log: one JSON object a line, with the plugin that said it.
  const { realLog } = await import("../src/logline.ts")
  const recorded: string[] = []
  realLog((line) => recorded.push(line), "singular")("the backup failed: disk full", "warn", { plugin: "hosting" })
  realLog((line) => recorded.push(line), "vault")("the vault listens on 4300")
  const { time, ...line } = JSON.parse(recorded[0]!)
  assert.ok(Number.isFinite(Date.parse(time)))
  assert.deepEqual(line, { level: "warn", source: "singular", plugin: "hosting", msg: "the backup failed: disk full" })
  assert.equal(JSON.parse(recorded[1]!).level, "info")
})
