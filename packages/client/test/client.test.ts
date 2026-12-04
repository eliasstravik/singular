// The client package against a real Singular on its own port: a station signs in by code and holds its key, calls a
// typed tool, hears Live, keeps a call made with no connection and sends it once when back, and answers an order. A
// desktop app signs in in the browser; a system with a key; and a wrong input fails the type check.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { start } from "../../singular/test/client-helpers.ts"
import { walk } from "../../singular/test/helpers.ts"
import { createClient, memoryStorage, SingularError } from "../src/index.ts"

type Tools = {
  notes: {
    add(input: { text: string }): Promise<{ text: string }>
    list(input?: Record<string, never>): Promise<{ text: string }[]>
  }
}

test("a station: code, its own key, a typed call, Live, a queue for no signal, orders; then a desktop app and a key", async () => {
  const s = await start(4861)
  try {
    await s.approveAll()
    let offline = false
    const net: typeof fetch = (u, i) => (offline ? Promise.reject(new TypeError("fetch failed")) : fetch(u, i))
    const storage = memoryStorage()
    const station = createClient<Tools>({ address: s.address, client: "front-desk", dpop: true, insecure: true, storage, fetch: net })
    let shown = ""
    await station.signIn({
      code: async (c) => {
        shown = c.userCode
        assert.match(c.verificationUri, /\/pair$/)
        // A person types it on the pairing page and names the station.
        const yes = await s.browser.go("/pair", { code: c.userCode, step: "answer", name: "Till 1", answer: "yes" })
        assert.equal(yes.status, 200, yes.text.slice(0, 400))
      },
    })
    assert.match(shown, /^[A-Z0-9-]+$/)
    assert.equal(await station.signedIn(), true)
    // Its key stays in its own storage; the token is useless without it.
    assert.ok(await storage.get("singular:front-desk:key"))

    const added = await station.tools.notes.add({ text: "Typed" })
    assert.equal(added.text, "Typed")
    await assert.rejects(station.call("notes.clear"), (e: SingularError) => e instanceof SingularError && e.code === "not_shared" && e.status === 403)

    // Live: a change made in the web app reaches the station at once.
    const heard: unknown[] = []
    station.live("notes.board", (event, data) => heard.push([event, data]))
    const me = await station.whoami()
    assert.equal(me.kind, "device")
    await new Promise((r) => setTimeout(r, 200))
    await s.browser.call("notes.add", { text: "From the web" })
    for (let i = 0; i < 100 && !heard.length; i++) await new Promise((r) => setTimeout(r, 30))
    assert.deepEqual(heard[0], ["added", { text: "From the web" }])

    // No connection: kept, then sent once when back (the same Idempotency-Key, so a retry never runs twice).
    offline = true
    const q: any = await station.tools.notes.add({ text: "While cut" }, { queue: true })
    assert.equal(q.queued, true)
    assert.equal(await station.waiting(), 1)
    // A view keeps its last answer to show meanwhile.
    offline = false
    await station.tools.notes.list(undefined, { kept: true })
    offline = true
    assert.ok(Array.isArray(await station.tools.notes.list(undefined, { kept: true })))
    offline = false
    assert.equal(await station.flush(), 1)
    assert.equal(await station.flush(), 0)
    const texts = ((await s.browser.call("notes.list")).result as { text: string }[]).map((n) => n.text)
    assert.equal(texts.filter((t) => t === "While cut").length, 1)

    // Orders: a plugin's tool opens the door on this station, and the answer comes back to it.
    const stop = await station.orders({ "open-door": async (input: { door: number }) => ({ opened: input.door }) })
    const door = await s.browser.call("notes.open_door", { device: "Till 1" })
    assert.equal(door.ok, true, JSON.stringify(door))
    assert.deepEqual(door.result, { opened: 1 })
    stop()
    station.close()

    // A desktop app: the system's browser with PKCE; open() hands back the address it came back to.
    const desk = createClient<Tools>({ address: s.address, client: "staff-desk", insecure: true })
    await desk.signIn({
      browser: {
        returnTo: "http://127.0.0.1:41235/callback",
        open: async (url) => {
          const page = await walk(s.browser, url)
          const yes = await s.browser.go("/agent/consent", { oauth_query: page.at.search.slice(1), answer: "allow" })
          return yes.location
        },
      },
    })
    assert.equal((await desk.tools.notes.add({ text: "From the desk" })).text, "From the desk")
    // A desktop app hears Live with its token too.
    const deskHeard: unknown[] = []
    desk.live("notes.board", (e) => deskHeard.push(e))
    await desk.whoami()
    await new Promise((r) => setTimeout(r, 200))
    await s.browser.call("notes.add", { text: "Again" })
    for (let i = 0; i < 100 && !deskHeard.length; i++) await new Promise((r) => setTimeout(r, 30))
    assert.deepEqual(deskHeard, ["added"])
    desk.close()

    // A system with a key: a delete waits for a person's yes.
    const made = (await s.browser.call("clients.make_key", { client: "webshop", name: "Shop" })).result
    const shop = createClient<Tools>({ address: s.address, client: "webshop", key: made.key })
    await shop.signIn()
    const w: any = await shop.call("notes.clear")
    assert.equal(w.waitingForApproval, true)
    assert.equal((await shop.approval(w.id)).state, "waiting")
    const doc: any = await shop.description()
    assert.equal(doc.openapi, "3.1.0")
  } finally {
    await s.close()
  }
})

test("types: a wrong input fails the type check", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-client-types-"))
  try {
    const src = path.resolve(import.meta.dirname, "../src/index.ts")
    fs.writeFileSync(
      path.join(dir, "bad.ts"),
      `import { createClient } from ${JSON.stringify(src)}
type Tools = { notes: { add(input: { text: string }): Promise<{ text: string }> } }
const c = createClient<Tools>({ address: "http://x", client: "x" })
export const good = c.tools.notes.add({ text: "ok" })
export const bad = c.tools.notes.add({ txt: 1 })
`,
    )
    fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: { target: "es2024", module: "nodenext", moduleResolution: "nodenext", allowImportingTsExtensions: true, noEmit: true, strict: true, skipLibCheck: true, types: [], lib: ["es2024", "dom"] }, files: ["bad.ts"] }))
    const tsc = path.resolve(import.meta.dirname, "../../../node_modules/typescript/bin/tsc")
    const r = spawnSync(process.execPath, [tsc, "-p", dir], { encoding: "utf8" })
    assert.equal(r.status, 2, r.stdout)
    assert.match(r.stdout, /bad\.ts\(5,.*'txt' does not exist/)
    assert.doesNotMatch(r.stdout, /bad\.ts\(4,/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("the browser build is made from the source (npm run build -w packages/client)", () => {
  const root = path.resolve(import.meta.dirname, "..")
  const r = spawnSync(path.resolve(root, "../../node_modules/.bin/esbuild"), ["src/index.ts", "--format=esm", "--target=es2022"], { cwd: root, encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(fs.readFileSync(path.join(root, "dist/index.js"), "utf8"), r.stdout)
})
