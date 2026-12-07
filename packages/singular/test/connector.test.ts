import fs from "node:fs"
// Singular as a full interactive connector (MCP Apps): an open screen's own tools (app tools) reach an agent through
// search and execute too, and the screen hears when an agent changed what it shows; the tools a screen offers are
// worked out from its plugin's tools, scoped to the record it shows; and a deployed Singular's whole site opens
// inside the chat's page, signed in with a one-time sign-in, framed only by the chat app's sandbox for it.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { Screens } from "../base/agent/screens.ts"
import { serve } from "../src/dev.ts"
import { claudeDomain, claudeHost, embedOrigin, frameAncestors } from "../src/embed.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { boundFrom, inputFor, screenTools } from "../ui/src/lib/screen-tools.ts"
import { Browser, notesWithDelete, repo, rm } from "./helpers.ts"

async function dev() {
  const root = repo({ notes: notesWithDelete() }, { people: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  loader.address = "http://127.0.0.1:4998"
  const c = loader.need<any>("connection")
  let id = 0
  const rpc = async (method: string, params: unknown = {}, apps = true) => (await c.rpc({ jsonrpc: "2.0", id: ++id, method, params }, DEV_OWNER, { apps })) as any
  const tool = async (name: string, args: unknown) => (await rpc("tools/call", { name, arguments: args })).result
  return { loader, rpc, tool, stop: async () => (await loader.stop(), rm(root)) }
}

test("the page's own helpers stay hidden from agents: they see search, execute and show", async () => {
  const s = await dev()
  try {
    const tools = (await s.rpc("tools/list")).result.tools
    for (const n of ["opened", "next", "embed"]) assert.deepEqual(tools.find((t: any) => t.name === n)._meta.ui.visibility, ["app"], n)
    assert.deepEqual((await s.rpc("tools/list", {}, false)).result.tools.map((t: any) => t.name), ["search", "execute", "show"])
  } finally {
    await s.stop()
  }
})

test("an open screen's own tool: search finds it, execute calls it, the screen runs it and answers", async () => {
  const s = await dev()
  try {
    const none = await s.tool("execute", { code: "tools.screen.pick({ row: 2 })" })
    assert.equal(none.isError, true)
    assert.match(none.content[0].text, /No screen is open in a chat now: show one first/)

    const id = "view-0001-abcd"
    await s.tool("opened", { id, title: "Notes", plugin: "notes", view: "list", tools: [{ name: "pick", description: "Select a row on the screen.\nIt scrolls to it.", inputSchema: { type: "object", properties: { row: { type: "number" } }, required: ["row"] } }] })
    const found = (await s.tool("search", { words: "select row" })).structuredContent.tools
    const pick = found.find((t: any) => t.name === "screen.pick")
    assert.ok(pick, JSON.stringify(found))
    assert.equal(pick.use, "tools.screen.pick(input: { row: number })")
    assert.match(pick.about, /^Select a row on the screen\. \(on the open screen Notes/)

    // The agent's program waits; the screen picks the call up, runs it and answers on its next ask.
    const ran = s.tool("execute", { code: "async () => { const r = await tools.screen.pick({ row: 2 }); return { picked: r.picked } }" })
    let got: any
    for (let i = 0; i < 50 && !got?.calls?.length; i++) got = (await s.tool("next", { id, wait: 200 })).structuredContent
    assert.deepEqual(got.calls.map((c: any) => [c.name, c.arguments]), [["pick", { row: 2 }]])
    const after = s.tool("next", { id, wait: 50, replies: [{ call: got.calls[0].call, ok: true, value: { picked: 2 } }] })
    assert.deepEqual((await ran).structuredContent.result, { picked: 2 })
    await after

    // A screen's no comes back as the call's error.
    const no = s.tool("execute", { code: "tools.screen.pick({ row: 99 })" })
    got = undefined
    for (let i = 0; i < 50 && !got?.calls?.length; i++) got = (await s.tool("next", { id, wait: 200 })).structuredContent
    await s.tool("next", { id, wait: 0, replies: [{ call: got.calls[0].call, ok: false, message: "There is no row 99." }] })
    const refused = await no
    assert.equal(refused.isError, true)
    assert.match(refused.content[0].text, /There is no row 99\./)

    // Closed: its tools are gone.
    await s.tool("opened", { id, closed: true })
    assert.equal((await s.tool("search", { words: "select row" })).structuredContent.tools.some((t: any) => t.name === "screen.pick"), false)
  } finally {
    await s.stop()
  }
})

test("an open screen hears that an agent changed something, and reads again", async () => {
  const s = await dev()
  try {
    const id = "view-0002-abcd"
    await s.tool("opened", { id, title: "Notes", plugin: "notes", view: "list", tools: [] })
    assert.equal((await s.tool("next", { id, wait: 0 })).structuredContent.changed, false)
    // A long ask wakes up as soon as the agent adds a note.
    const waiting = s.tool("next", { id, wait: 10_000 })
    const t0 = Date.now()
    await s.tool("execute", { code: 'tools.notes.add({ text: "Buy oat milk" })' })
    const r = (await waiting).structuredContent
    assert.equal(r.changed, true)
    assert.ok(Date.now() - t0 < 5000)
    // Reading changes nothing.
    await s.tool("execute", { code: "tools.notes.list()" })
    assert.equal((await s.tool("next", { id, wait: 0 })).structuredContent.changed, false)
    // A screen Singular does not know (it restarted) says so, and the page tells it again.
    assert.equal((await s.tool("next", { id: "view-unknown-123", wait: 0 })).structuredContent.known, false)
  } finally {
    await s.stop()
  }
})

test("a screen shown in the chat comes with its plugin's tools, which it offers scoped to its record", async () => {
  const s = await dev()
  try {
    const shown = await s.tool("show", { view: "notes", input: { id: 7 } })
    const tools = shown._meta.singular.screen.tools
    assert.deepEqual(tools.map((t: any) => t.name).sort(), ["notes.add", "notes.clear", "notes.list"])
    assert.doesNotMatch(JSON.stringify(shown.structuredContent), /notes\.add/, "the agent's part stays short")

    const app = screenTools({ title: "Notes", input: { id: 7, result: [1, 2] } }, [
      { name: "notes.edit", does: "Edit", about: "Change a note's text.", input: { type: "object", properties: { id: { type: "number" }, text: { type: "string" } }, required: ["id", "text"] } },
      { name: "notes.clear", does: "Delete", about: "Delete every note." },
      { name: "bad name!", does: "View", about: "Never offered." },
    ])
    assert.deepEqual(app.map((t) => t.name), ["notes.edit", "notes.clear"])
    const edit = app[0]!
    assert.deepEqual(edit.inputSchema.required, ["text"], "the record on the screen fills in id")
    assert.match(edit.inputSchema.properties.id.description, /Left out: the one on the screen \(7\)/)
    assert.match(edit.description.split("\n")[0]!, /^Change a note's text\.$/, "the first line is what a chat's agent sees first")
    assert.deepEqual(inputFor(edit, { text: "Hi" }), { id: 7, text: "Hi" })
    assert.deepEqual(inputFor(edit, { id: 8, text: "Hi" }), { id: 8, text: "Hi" })
    const clear = app[1]!
    assert.match(clear.description, /It deletes, so the person says yes first/)
    assert.equal(clear.annotations!.destructiveHint, true)
    assert.deepEqual(clear.inputSchema, { type: "object", properties: {} })
    assert.deepEqual(boundFrom({ id: 7, result: { a: 1 }, tags: ["x"], name: "Ada" }), { id: 7, name: "Ada" })
  } finally {
    await s.stop()
  }
})

test("a screen's calls run as the person, through approvals: a delete from a screen tool waits for a yes", async () => {
  const s = await dev()
  try {
    const r = await s.tool("call", { tool: "notes.clear", input: {} })
    assert.equal(r.structuredContent.waitingForApproval, true)
    assert.ok(r._meta.singular.key, "the page gets the card's key, to show the approval card")
    assert.doesNotMatch(JSON.stringify(r.content), new RegExp(r._meta.singular.key))
  } finally {
    await s.stop()
  }
})

test("the screens Singular remembers across copies deliver calls, replies, and changes", async () => {
  const { PGlite } = await import("@electric-sql/pglite")
  const pg = new PGlite()
  try {
    await pg.exec(fs.readFileSync(new URL("../base/agent/migrations/012-shared-screens.sql", import.meta.url), "utf8"))
    await pg.exec("alter table chat_screens add column plugin text")
    const adapter = (conn: { query: typeof pg.query }) => ({
      query: async (sql: string, params?: unknown[]) => (await conn.query(sql, params)).rows,
      one: async (sql: string, params?: unknown[]) => (await conn.query(sql, params)).rows[0],
    })
    const db = { ...adapter(pg), tx: (fn: any) => pg.transaction((tx) => fn(adapter(tx))) } as import("../src/types.ts").Db
    const limits = { wait: 150, gone: 600, answer: 450, perPerson: 2, tools: 2 }
    const screens = new Screens(() => db, limits)
    const other = new Screens(() => db, limits)
    const first = { id: "aaaaaaaa", title: "A", tools: [{ name: "x" }, { name: "y" }, { name: "z" }, { name: "no good" }] }
    await screens.opened("m1", first)
    assert.deepEqual((await other.list("m1"))[0]!.tools.map((t) => t.name), ["x", "y"])
    await assert.rejects(other.opened("m2", first), /someone else's/)
    const result = other.call("m1", "x", { key: 42 })
    let calls = (await screens.next("m1", first)).calls
    if (!calls.length) calls = (await screens.next("m1", first)).calls
    assert.deepEqual(calls.map(({ name, arguments: args }) => ({ name, args })), [{ name: "x", args: { key: 42 } }])
    await screens.next("m1", { ...first, replies: [{ call: calls[0]!.call, ok: true, value: "answer" }], wait: 0 })
    assert.equal(await result, "answer")
    await other.changed("m1")
    assert.equal((await screens.next("m1", first)).changed, true)
    await assert.rejects(other.call("m1", "x", {}), /did not answer/)
    await screens.opened("m1", { id: "bbbbbbbb", title: "B" })
    await other.opened("m1", { id: "cccccccc", title: "C" })
    assert.deepEqual((await screens.list("m1")).map((o) => o.title).sort(), ["B", "C"])
    await pg.query("update chat_screens set seen = now() - interval '1 minute'")
    assert.deepEqual(await other.list("m1"), [])
    assert.deepEqual(await other.list("m2"), [])
  } finally {
    await pg.close()
  }
})

test("a site opens inside a chat only from a deployed Singular with a real https address, on Claude's sandbox host", () => {
  // Claude's own example: the first 32 hex of the SHA-256 of the connection's address.
  assert.equal(claudeHost("https://example.com/mcp"), "c3d80a4ed901ee05b21755a88273b4a4.claudemcpcontent.com")
  assert.equal(claudeDomain("https://acme.example.com"), createHash("sha256").update("https://acme.example.com/agent").digest("hex").slice(0, 32) + ".claudemcpcontent.com")
  assert.equal(embedOrigin("real", "https://acme.example.com"), "https://acme.example.com")
  for (const [mode, address] of [
    ["dev", "https://acme.example.com"],
    ["real", "http://acme.example.com"],
    ["real", "https://127.0.0.1:4100"],
    ["real", "https://100.64.1.2"],
    ["real", "https://box.internal"],
    ["real", "https://singular.local"],
    ["real", "https://localhost:4100"],
  ])
    assert.equal(embedOrigin(mode!, address!), undefined, `${mode} ${address}`)
  assert.deepEqual(frameAncestors("real", "https://acme.example.com"), [`https://${claudeDomain("https://acme.example.com")}`, "https://claude.ai"])
  assert.deepEqual(frameAncestors("dev", "http://127.0.0.1:4100"), [])
})

test("on a computer (dev) the page draws the screens itself: no site, no frame allowed", async () => {
  const s = await dev()
  try {
    const read = (await s.rpc("resources/read", { uri: "ui://singular/app" })).result.contents[0]
    assert.deepEqual(read._meta.ui, { prefersBorder: true })
    const e = await s.tool("embed", { path: "/notes" })
    assert.equal(e.structuredContent.available, false)
    assert.equal(e._meta, undefined)
  } finally {
    await s.stop()
  }
})

test("deployed screens stay on the connector and never exchange its credential for a browser session", async () => {
  const PW = "correct horse battery"
  const root = repo({ notes: notesWithDelete() }, { people: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  await loader.start()
  const server = await serve(loader, 4791)
  try {
    const people = loader.need<any>("people")
    const b = new Browser(server.address)
    const { link } = await people.ownerLink()
    await b.go(link, { email: "elias@acme.example", password: PW })
    const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })
    const owner = (await people.admins())[0]

    // Before: on its address on this computer, no frame at all.
    assert.match(String((await b.go("/notes")).headers.get("content-security-policy")), /frame-ancestors 'none'/)
    assert.equal((await fetch(`${server.address}/_ui/embed`, { headers: { accept: "text/html" } })).status, 404)

    // Deployed with a real address (the requests still go to this computer).
    const site = "https://acme.example.com"
    loader.address = site
    const c = loader.need<any>("connection")
    const rpc = async (method: string, params: unknown) => (await c.rpc({ jsonrpc: "2.0", id: 1, method, params }, owner, { apps: true })) as any
    const read = (await rpc("resources/read", { uri: "ui://singular/app" })).result.contents[0]
    // The site may be reached too: a screen's Add key posts the key straight to the vault's form there (no cookie goes).
    assert.deepEqual(read._meta.ui, { prefersBorder: true, domain: claudeDomain(site), csp: { frameDomains: [site], connectDomains: [site] } })

    const page = await b.go("/notes")
    const csp = String(page.headers.get("content-security-policy"))
    assert.match(csp, new RegExp(`frame-ancestors 'self' https://${claudeDomain(site)} https://claude\\.ai;`))
    assert.doesNotMatch(csp, /\*\.claudemcpcontent/, "never every connector's sandbox")
    assert.equal(page.headers.get("x-frame-options"), null)

    const e = (await rpc("tools/call", { name: "embed", arguments: { path: "/notes" } })).result
    assert.equal(e.structuredContent.available, false)
    const old = await fetch(`${server.address}/_ui/embed`, { method: "POST" })
    assert.equal(old.status, 404)
    assert.equal(old.headers.get("set-cookie"), null)
    const shown = (await rpc("tools/call", { name: "show", arguments: { view: "notes" } })).result
    assert.equal(shown._meta.singular.screen.plugin, "notes")
  } finally {
    loader.address = server.address
    await server.close()
    await loader.stop()
    rm(root)
  }
})
