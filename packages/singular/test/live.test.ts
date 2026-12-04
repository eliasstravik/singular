// Live: a channel lets in only who its rule allows (as them, their own rows applying), an event reaches every open
// page within a second, presence says who is there, the team's screens hear changes, and the limits hold. With
// SINGULAR_TEST_DATABASE_URL set, an event sent on one box reaches a page open on another, through Postgres.
import assert from "node:assert/strict"
import fs from "node:fs"
import { test } from "node:test"
import WebSocket from "ws"
import type { MailApi } from "../base/mail/index.ts"
import { serve } from "../src/dev.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { Browser, codeFor, freshDb, manifest, notes, repo, rm, VIEW } from "./helpers.ts"

export const tables = (): Record<string, string> => ({
  "plugin.json": manifest("tables", { places: { users: { tools: ["mine"] } }, tables: { seats: { users: "own", onErase: "delete" } } }),
  "views/list.tsx": VIEW,
  "migrations/001.sql": "create table seats (id bigint generated always as identity primary key, user_id text not null, table_id int not null);\n",
  "channels/table.ts": `import { channel } from "@eliasstravik/singular"
export default channel({
  who: ["members", "users"],
  // Own rows apply: a user sees only their own seats, so they join only a table they sit at. The team joins any.
  join: async ({ id }, ctx) => ctx.person.kind !== "user" || !!(await ctx.db.one("select 1 from seats where table_id = $1", [Number(id)])),
  presence: (ctx) => ({ name: ctx.person.name }),
})
`,
  "channels/board.ts": `import { channel } from "@eliasstravik/singular"
export default channel({ who: ["public"] })
`,
  "tools/seat.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Seat a user at a table.", input: { type: "object", properties: { user: { type: "string" }, table: { type: "number" } }, required: ["user", "table"] },
  run: (i: { user: string; table: number }, ctx) => ctx.db.one("insert into seats (user_id, table_id) values ($1, $2) returning id", [i.user, i.table]) })
`,
  "tools/mine.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Your seats.", run: (_i, ctx) => ctx.db.query("select table_id from seats") })
`,
  "tools/move.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Move a table's game on.", input: { type: "object", properties: { table: { type: "number" }, to: { type: "string" }, big: { type: "boolean" } }, required: ["table", "to"] },
  run: async (i: { table: number; to: string; big?: boolean }, ctx) => { await ctx.live!.send("table." + i.table, "moved", { to: i.to, by: ctx.person.name, ...(i.big ? { pad: "x".repeat(9000) } : {}) }); return { sent: true } } })
`,
  "tools/shout.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Say something on the public board.", input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  run: async (i: { text: string }, ctx) => { await ctx.live!.send("board", "said", { text: i.text }); return {} } })
`,
})

/** A page's live line: its socket, everything it heard, and a way to wait for one message. */
export async function line(address: string, cookie = "", origin = address) {
  const ws = new WebSocket(`${address.replace(/^http/, "ws")}/_live`, { headers: { origin, cookie } })
  const heard: any[] = []
  const waiters: { want: (m: any) => boolean; ok: (m: any) => void }[] = []
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw))
    heard.push(m)
    for (const w of [...waiters]) if (w.want(m)) (waiters.splice(waiters.indexOf(w), 1), w.ok(m))
  })
  const opened = await new Promise<{ ok: boolean; status?: number }>((r) => {
    ws.once("open", () => r({ ok: true }))
    ws.once("unexpected-response", (_q, res) => r({ ok: false, status: res.statusCode }))
    ws.once("error", () => r({ ok: false }))
  })
  const next = (want: (m: any) => boolean, ms = 2000, from = 0) =>
    new Promise<any>((ok, no) => {
      const had = heard.slice(from).find(want)
      if (had) return ok(had)
      const t = setTimeout(() => no(new Error(`Nothing heard in ${ms} ms; heard: ${JSON.stringify(heard).slice(0, 400)}`)), ms)
      waiters.push({ want, ok: (m) => (clearTimeout(t), ok(m)) })
    })
  const join = (ch: string) => {
    const from = heard.length
    ws.send(JSON.stringify({ t: "join", ch }))
    return next((m) => m.ch === ch && (m.t === "joined" || m.t === "refused"), 2000, from)
  }
  return { ws, opened, heard, next, join, close: () => ws.close() }
}

const cookieOf = (b: Browser) => [...b.jar].map(([k, v]) => `${k}=${v}`).join("; ")

async function realLive(port: number) {
  const root = repo({ tables: tables(), notes: notes() }, { people: true, users: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins.filter((p) => p.state !== "running")))
  const server = await serve(loader, port)
  const mail = loader.need<MailApi>("mail")!
  const signUp = async (email: string, name: string) => {
    const b = new Browser(server.address)
    await b.go("/account/sign-in", { email })
    await b.go("/account/sign-in/code", { email, code: await codeFor(mail, email) })
    await b.go("/account/welcome", { name, terms: "yes" })
    const list: any = await loader.call("users.list", { search: email }, DEV_OWNER)
    return { b, id: list.users[0].id as string }
  }
  return {
    loader,
    address: server.address,
    signUp,
    close: async () => {
      await server.close()
      await loader.stop()
      rm(root)
    },
  }
}

test("a user joins only the tables they sit at, hears every move within a second, and sees who is there", async () => {
  const s = await realLive(4841)
  const open: { close: () => void }[] = []
  try {
    const anna = await s.signUp("anna@example.com", "Anna")
    const bo = await s.signUp("bo@example.com", "Bo")
    await s.loader.call("tables.seat", { user: anna.id, table: 1 }, DEV_OWNER)
    await s.loader.call("tables.seat", { user: bo.id, table: 2 }, DEV_OWNER)
    const a = await line(s.address, cookieOf(anna.b))
    const b = await line(s.address, cookieOf(bo.b))
    open.push(a, b)
    assert.ok(a.opened.ok && b.opened.ok)
    assert.equal((await a.next((m) => m.t === "hello")).who.kind, "user")
    const j = await a.join("tables.table.1")
    assert.equal(j.t, "joined")
    assert.deepEqual(j.present.map((p: any) => p.name), ["Anna"])
    // Bo does not sit at table 1: his own rows say so, and he is refused.
    assert.equal((await b.join("tables.table.1")).t, "refused")
    const j2 = await b.join("tables.table.2")
    assert.equal(j2.t, "joined", JSON.stringify(j2))
    // The team's channel and other plugins' channels are not a user's.
    assert.match((await b.join("singular.changes")).message, /the team's/)
    assert.match((await b.join("notes.anything")).message, /There is no channel/)

    // A move on table 1 reaches Anna within a second; Bo, on table 2, hears nothing of it.
    const t = Date.now()
    await s.loader.call("tables.move", { table: 1, to: "e4" }, DEV_OWNER)
    const ev = await a.next((m) => m.t === "event" && m.event === "moved", 1000)
    assert.deepEqual(ev.data, { to: "e4", by: "You" })
    assert.ok(Date.now() - t < 1000)
    assert.equal(b.heard.filter((m) => m.t === "event").length, 0)
    // Presence: the team joins table 1 too (from a script with no cookie, it is someone outside: refused).
    const stranger = await line(s.address)
    open.push(stranger)
    assert.match((await stranger.join("tables.table.1")).message, /Sign in to hear this/)
    // Anyone may hear the public board.
    assert.equal((await stranger.join("tables.board")).t, "joined")
    await s.loader.call("tables.shout", { text: "Doors open" }, DEV_OWNER)
    assert.deepEqual((await stranger.next((m) => m.t === "event" && m.ch === "tables.board")).data, { text: "Doors open" })
    // An event is small: the rest is read with a tool.
    await assert.rejects(s.loader.call("tables.move", { table: 1, to: "x", big: true }, DEV_OWNER), /at most 7000 bytes/)

    // Bo sits down at table 1 and joins: Anna hears who is there now.
    await s.loader.call("tables.seat", { user: bo.id, table: 1 }, DEV_OWNER)
    assert.equal((await b.join("tables.table.1")).t, "joined")
    const p = await a.next((m) => m.t === "presence" && m.present.length === 2)
    assert.deepEqual(p.present.map((x: any) => x.name).sort(), ["Anna", "Bo"])
    b.close()
    const after = await a.next((m) => m.t === "presence" && m.present.length === 1 && m.present[0].name === "Anna" && a.heard.indexOf(m) > a.heard.indexOf(p))
    assert.ok(after)
  } finally {
    for (const o of open) o.close()
    await s.close()
  }
})

test("the line opens only from this Singular's own pages, and its limits hold", async () => {
  const s = await realLive(4846)
  const open: { close: () => void }[] = []
  try {
    const anna = await s.signUp("anna@example.com", "Anna")
    // From another site's page: refused before it opens.
    const foreign = await line(s.address, cookieOf(anna.b), "http://evil.example")
    assert.deepEqual(foreign.opened, { ok: false, status: 403 })
    // At most 10 open pages per person.
    for (let i = 0; i < 10; i++) {
      const l = await line(s.address, cookieOf(anna.b))
      open.push(l)
      assert.ok(l.opened.ok)
    }
    assert.deepEqual((await line(s.address, cookieOf(anna.b))).opened, { ok: false, status: 429 })
    // At most 20 messages a second from one page: past it, the line closes.
    const flood = await line(s.address)
    const closed = new Promise<number>((r) => flood.ws.on("close", (code) => r(code)))
    for (let i = 0; i < 30; i++) flood.ws.send(JSON.stringify({ t: "ping" }))
    assert.equal(await closed, 1008)
  } finally {
    for (const o of open) o.close()
    await s.close()
  }
})

test("the team's screens hear that something changed, from anyone's change", async () => {
  const root = repo({ notes: notes(), tables: tables() }, { people: true, users: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  const server = await serve(loader, 4851)
  const l = await line(server.address)
  try {
    // In dev, you are the owner: you hear the team's channel.
    assert.equal((await l.join("singular.changes")).t, "joined")
    assert.equal((await l.join("tables.table.9")).t, "joined")
    await loader.call("notes.add", { text: "Hi" }, DEV_OWNER)
    assert.deepEqual((await l.next((m) => m.t === "event" && m.ch === "singular.changes")).data, { plugin: "notes" })
    // Reading changes nothing: no event.
    const before = l.heard.length
    await loader.call("notes.list", {}, DEV_OWNER)
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(l.heard.length, before)
  } finally {
    l.close()
    await server.close()
    await loader.stop()
    rm(root)
  }
})

test("two boxes on one Postgres: an event sent on one reaches a page open on the other", { skip: process.env.SINGULAR_TEST_DATABASE_URL ? false : "SINGULAR_TEST_DATABASE_URL is not set" }, async () => {
  const db = await freshDb()
  const root = repo({ tables: tables() }, { people: true, users: true })
  const old = process.env.DATABASE_URL
  process.env.DATABASE_URL = db.url
  const one = new Loader(root, { mode: "real", dataDir: fs.mkdtempSync(root + "-1-"), log: () => {} })
  const two = new Loader(root, { mode: "real", dataDir: fs.mkdtempSync(root + "-2-"), log: () => {} })
  try {
    await one.start()
    await two.start()
    const s1 = await serve(one, 4856)
    const s2 = await serve(two, 4861)
    const l = await line(s2.address)
    assert.equal((await l.join("tables.board")).t, "joined")
    await one.call("tables.shout", { text: "From box one" }, DEV_OWNER)
    assert.deepEqual((await l.next((m) => m.t === "event")).data, { text: "From box one" })
    l.close()
    await s1.close()
    await s2.close()
  } finally {
    await one.stop()
    await two.stop()
    if (old === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = old
    await db.drop()
    rm(root)
  }
})
