// The singular command, run as a person runs it: new, dev, check, call. Every command takes --json; new and call
// take --dry-run.
import { sandbox } from "../src/isolate.ts"
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import type { Db } from "../src/types.ts"
import { BIN, codeHost, gitInit, manifest, notes, notesWithDelete, PKG, repo, rm, VIEW, write } from "./helpers.ts"

const run = (cwd: string, ...args: string[]) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }
  } catch (e: any) {
    return { code: e.status as number, out: String(e.stdout) + String(e.stderr) }
  }
}

test("new: a dry run writes nothing; a real one makes the repo with git, the framework from the public npm registry; it refuses a folder in use", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-new-"))
  try {
    const dry = JSON.parse(run(dir, "new", "acme-bakery", "--dry-run", "--json").out)
    assert.equal(dry.ok, true)
    assert.ok(dry.files.includes("singular.json") && dry.files.includes("AGENTS.md"))
    assert.equal(fs.existsSync(path.join(dir, "acme-bakery")), false)

    const r = JSON.parse(run(dir, "new", "acme-bakery", "--no-install", "--json").out)
    assert.equal(r.ok, true, r.message)
    assert.equal(r.git, true)
    const repoDir = path.join(dir, "acme-bakery")
    // Users and Live are off unless asked for.
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(repoDir, "singular.json"), "utf8")), { name: "Acme Bakery", runtimes: {}, plugins: ["base:storage", "base:members", "base:approvals", "base:accounts", "base:mail", "base:triggers", "base:activity", "base:ui", "base:agent", "base:plugins", "base:hosting"] })
    // One flag adds them, in their places; enable adds them later.
    const withUsers = JSON.parse(run(dir, "new", "acme-shop", "--no-install", "--with", "users,live", "--json").out)
    assert.equal(withUsers.ok, true, withUsers.message)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "acme-shop", "singular.json"), "utf8")).plugins.slice(4, 7), ["base:mail", "base:users", "base:live"])
    assert.match(run(dir, "new", "acme-x", "--with", "shop", "--dry-run").out, /"shop" is not something to add: users or live/)
    assert.match(run(repoDir, "enable", "live", "--dry-run").out, /Would add base:live/)
    assert.match(run(repoDir, "enable", "users").out, /Added base:users, base:live/)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(repoDir, "singular.json"), "utf8")).plugins.slice(4, 7), ["base:mail", "base:users", "base:live"])
    assert.match(run(repoDir, "enable", "live").out, /on already/)
    fs.writeFileSync(path.join(repoDir, "singular.json"), JSON.stringify({ name: "Acme Bakery", runtimes: {}, plugins: ["base:storage", "base:members", "base:approvals", "base:accounts", "base:mail", "base:triggers", "base:activity", "base:ui", "base:agent", "base:plugins", "base:hosting"] }, null, 2) + "\n")
    // One place for the version: package.json, from the public npm registry with no token; no packed copy in vendor/.
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(repoDir, "singular.lock"), "utf8")), { plugins: {} })
    const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, "package.json"), "utf8"))
    assert.equal(pkg.dependencies["@eliasstravik/singular"], r.framework)
    assert.ok(!fs.existsSync(path.join(repoDir, "vendor")))
    assert.equal(fs.existsSync(path.join(repoDir, ".npmrc")), false, "the public registry needs no .npmrc")
    assert.doesNotMatch(fs.readFileSync(path.join(repoDir, "Dockerfile"), "utf8"), /--mount=type=secret/, "and no registry token in the build")
    assert.equal(fs.readFileSync(path.join(repoDir, "CLAUDE.md"), "utf8"), "@AGENTS.md\n")
    assert.match(fs.readFileSync(path.join(repoDir, "AGENTS.md"), "utf8"), /^# Acme Bakery's Singular/)
    assert.match(fs.readFileSync(path.join(repoDir, ".gitignore"), "utf8"), /^\.singular\/$/m)
    // Checks on every pull request from the first commit: singular check, the framework from the public registry.
    const ci = fs.readFileSync(path.join(repoDir, ".github/workflows/checks.yml"), "utf8")
    assert.match(ci, /pull_request:/)
    assert.match(ci, /npx singular check/)
    assert.doesNotMatch(ci, /NODE_AUTH_TOKEN/)
    assert.match(ci, /packages: write/)
    // Each new Singular arrives as a pull request whose checks already ran in the job that opened it.
    assert.match(fs.readFileSync(path.join(repoDir, ".github/workflows/singular-update.yml"), "utf8"), /types: \[singular-released, singular-next\]/)
    assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: repoDir, encoding: "utf8" }), "")

    const again = run(dir, "new", "acme-bakery", "--no-install")
    assert.equal(again.code, 1)
    assert.match(again.out, /holds a Singular repo already/)
    fs.mkdirSync(path.join(dir, "busy"))
    fs.writeFileSync(path.join(dir, "busy", "notes.txt"), "mine")
    assert.match(run(path.join(dir, "busy"), "new", ".", "--no-install").out, /not empty/)
    assert.match(run(dir, "new", "Acme").out, /lower case/)
  } finally {
    rm(dir)
  }
})

test("check: passes a good plugin with its own checks; names each problem and fails on a bad one", () => {
  const root = repo({
    notes: {
      ...notes(),
      "checks/notes.test.ts": `import assert from "node:assert/strict"
import { test } from "node:test"
import { boot } from "@eliasstravik/singular/check"
test("a note is kept", async () => {
  const s = await boot(import.meta.dirname)
  await s.call("notes.add", { text: "Hi" })
  assert.deepEqual(await s.call("notes.list"), [{ text: "Order more flour" }, { text: "Hi" }])
  await s.stop()
})
`,
    },
  })
  try {
    const ok = run(root, "check")
    if (sandbox().ok) {
      assert.equal(ok.code, 0, ok.out)
      assert.match(ok.out, /✓ notes · manifest matches its code · its own checks passed \(1 file\)/)
    } else {
      assert.equal(ok.code, 1, ok.out)
      assert.match(ok.out, /Plugin checks need the Linux sandbox/)
    }
    assert.equal(fs.existsSync(path.join(root, ".singular", "db")), false, "check leaves the dev data alone")

    write(root, "plugins/notes", { "checks/notes.test.ts": `import { test } from "node:test"\ntest("fails", () => { throw new Error("nope") })\n` })
    const own = JSON.parse(run(root, "check", "notes", "--json").out)
    assert.equal(own.ok, false)
    assert.equal(own.plugins[0].checks.ok, false)

    write(root, "plugins/notes", { "checks/notes.test.ts": "", "migrations/002.sql": "drop table notes;\n" })
    fs.rmSync(path.join(root, "plugins/notes/views"), { recursive: true })
    const bad = run(root, "check")
    assert.equal(bad.code, 1)
    assert.match(bad.out, /✗ notes/)
    assert.match(bad.out, /migrations\/002\.sql: Table changes only ever add/)
    assert.match(bad.out, /It needs at least one screen/)
    assert.match(run(root, "check", "nothing").out, /nothing: not in singular\.json/)
  } finally {
    rm(root)
  }
})

test("call: runs a tool as you; lists tools with none named; refuses with a reason; --dry-run runs nothing", () => {
  const root = repo({ notes: notes() })
  try {
    assert.match(run(root, "call").out, /notes\.add\s+Edit\s+Add a note\./)
    assert.deepEqual(JSON.parse(run(root, "call", "notes.add", '{"text":"Hi"}', "--json").out), { ok: true, result: { id: 2, text: "Hi" } })
    const dry = JSON.parse(run(root, "call", "notes.add", '{"text":"No"}', "--dry-run", "--json").out)
    assert.equal(dry.result.wouldRun, "notes.add")
    const list = JSON.parse(run(root, "call", "notes.list", "--json").out)
    assert.deepEqual(list.result, [{ text: "Order more flour" }, { text: "Hi" }])
    const no = run(root, "call", "notes.lst")
    assert.equal(no.code, 1)
    assert.match(no.out, /✗ no_such_tool: There is no tool "notes\.lst"\. Did you mean notes\.list/)
    assert.match(run(root, "call", "notes.add", "{bad").out, /must be JSON/)
    assert.match(run(root, "launch").out, /not a singular command/)
  } finally {
    rm(root)
  }
})

test("dev: runs on 127.0.0.1 only, call goes through it while it runs, a saved file reloads its plugin, and it stops cleanly", async () => {
  const root = repo({ notes: notes() })
  const child = spawn(process.execPath, [BIN, "dev", "--json", "--port", "4710"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] })
  const events: any[] = []
  let buf = ""
  child.stdout.on("data", (d) => {
    buf += d
    let i: number
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      if (line.trim()) events.push(JSON.parse(line))
    }
  })
  let err = ""
  child.stderr.on("data", (d) => (err += d))
  const until = async (fn: () => boolean, what: string) => {
    for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 100))
    assert.ok(fn(), `${what}; stderr: ${err}; events: ${JSON.stringify(events)}`)
  }
  try {
    await until(() => events.some((e) => e.event === "ready"), "dev did not start")
    const ready = events.find((e) => e.event === "ready")
    assert.match(ready.address, /^http:\/\/127\.0\.0\.1:\d+$/)
    assert.equal(ready.as, "owner")
    const port = Number(new URL(ready.address).port)
    // Listening on 127.0.0.1 only.
    const ss = execFileSync("ss", ["-ltn"], { encoding: "utf8" })
    assert.ok(ss.split("\n").some((l) => l.includes(`127.0.0.1:${port} `)), ss)
    assert.ok(!ss.split("\n").some((l) => l.includes(`0.0.0.0:${port} `) || l.includes(`*:${port} `)), ss)
    const status = await (await fetch(`${ready.address}/_singular/status`)).json()
    assert.deepEqual(status, { ok: true })
    // The command's way in needs the key in .singular/dev.json.
    assert.equal((await fetch(`${ready.address}/_singular/call`, { method: "POST", body: "{}" })).status, 403)

    // While dev holds the database, call goes through it.
    assert.deepEqual(JSON.parse(run(root, "call", "notes.add", '{"text":"Through dev"}', "--json").out).result.text, "Through dev")
    write(root, "plugins/notes", { "tools/count.ts": `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "How many.", run: async (_i, ctx) => (await ctx.db.one("select count(*)::int as n from notes")).n })\n` })
    await until(() => events.some((e) => e.event === "reloaded" && e.plugin.name === "notes"), "notes did not reload")
    assert.equal(JSON.parse(run(root, "call", "notes.count", "--json").out).result, 2)
    // Building in dev: a new plugins/<name>/ with a plugin.json is listed in the config and loaded, no restart.
    write(root, "plugins/rooms", { "views/list.tsx": "export default function List() { return null }\n", "tools/free.ts": `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "Free rooms.", run: () => 2 })\n` })
    write(root, "plugins/rooms", { "plugin.json": JSON.stringify({ name: "rooms", title: "Rooms", about: "Rooms." }) })
    await until(() => events.some((e) => e.event === "reloaded" && e.added && e.plugin.name === "rooms"), "rooms was not added")
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "singular.json"), "utf8")).plugins, ["base:storage", "./plugins/notes", "./plugins/rooms"])
    assert.equal(JSON.parse(run(root, "call", "rooms.free", "--json").out).result, 2)
    assert.ok(!events.some((e) => e.event === "restarted"), "nothing else restarted")
    // Running twice for one repo is refused.
    assert.match(run(root, "dev").out, /already running in dev/)
  } finally {
    child.kill("SIGINT")
    await new Promise((r) => child.once("close", r))
  }
  assert.equal(fs.existsSync(path.join(root, ".singular", "dev.json")), false)
  // Dev data stays for next time.
  assert.equal(JSON.parse(run(root, "call", "notes.count", "--json").out).result, 2)
  rm(root)
})

test("mcp: the agent connection on standard input and output, as you; a delete waits for call approve", async () => {
  const root = repo({ notes: notesWithDelete() }, { people: true })
  try {
    const child = spawn(process.execPath, [BIN, "mcp", "--port", "4290"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] })
    const lines: any[] = []
    let buf = ""
    child.stdout.on("data", (d) => {
      buf += d
      let i: number
      while ((i = buf.indexOf("\n")) >= 0) {
        lines.push(JSON.parse(buf.slice(0, i)))
        buf = buf.slice(i + 1)
      }
    })
    const send = (m: unknown) => child.stdin.write(JSON.stringify(m) + "\n")
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } })
    send({ jsonrpc: "2.0", method: "notifications/initialized" })
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "call", arguments: { tool: "notes.clear" } } })
    child.stdin.end()
    await new Promise((r) => child.once("close", r))
    assert.deepEqual(lines.map((l) => l.id), [1, 2], "one answer per request, none for the notification")
    const waiting = lines[1].result.structuredContent
    assert.equal(waiting.waitingForApproval, true)

    // The person on the machine answers it; then Singular runs it.
    assert.match(run(root, "call").out, new RegExp(`Waiting for a yes[\\s\\S]*${waiting.id}.*Your agent asks: Delete every note`))
    const yes = JSON.parse(run(root, "call", "approve", waiting.id, "--json").out)
    assert.equal(yes.result.state, "done")
    assert.deepEqual(yes.result.outcome, { ok: true, result: { deleted: 1 } })
    assert.match(run(root, "call", "approve", "a_nothing").out, /There is no approval/)
  } finally {
    rm(root)
  }
})

/** An agent app's side of `singular mcp`: send a request, wait for its answer. */
function mcpApp(root: string, ...args: string[]) {
  const child = spawn(process.execPath, [BIN, "mcp", ...args], { cwd: root, stdio: ["pipe", "pipe", "pipe"] })
  const waiting = new Map<number, (m: any) => void>()
  let buf = ""
  let id = 0
  child.stdout.on("data", (d) => {
    buf += d
    let i: number
    while ((i = buf.indexOf("\n")) >= 0) {
      const m = JSON.parse(buf.slice(0, i))
      buf = buf.slice(i + 1)
      waiting.get(m.id)?.(m)
    }
  })
  const ask = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve) => {
      const n = ++id
      waiting.set(n, resolve)
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n")
    })
  const tool = async (name: string, args: unknown) => (await ask("tools/call", { name, arguments: args })).result
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()))
  return { ask, tool, end: () => { if (!child.stdin.writableEnded) child.stdin.end(); return closed } }
}

test("mcp: every connection to a repo is one copy: shared notes, it follows the repo, and its links are whole", async () => {
  const root = repo({ notes: notesWithDelete() }, { people: true })
  const { setOutsideAddress } = await import("../src/dev.ts")
  const clients: ReturnType<typeof mcpApp>[] = []
  try {
    // The first connection finds no dev running, so it starts one (on its own port here).
    const a = mcpApp(root, "--port", "4291")
    clients.push(a)
    await a.ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "a", version: "1" } })
    const running = JSON.parse(fs.readFileSync(path.join(root, ".singular", "dev.json"), "utf8"))
    assert.equal(running.by, "mcp")
    assert.equal(running.port, 4291)
    const status = await (await fetch("http://127.0.0.1:4291/_singular/status")).json()
    assert.deepEqual(status, { ok: true })
    assert.deepEqual((await a.ask("tools/list")).result.tools.map((t: any) => t.name), ["search", "execute", "show"], "a coding agent sees three tools")
    const blocked = await a.tool("execute", { code: 'tools.plugins.write_file({plugin:"crm",path:"plugin.json",text:"{}"})' })
    assert.equal(blocked.structuredContent.error, "not_allowed")
    assert.equal((await a.tool("execute", { code: 'tools.notes.add({text:"Shared note"})' })).isError, false)

    const b = mcpApp(root)
    clients.push(b)
    const read = await b.tool("execute", { code: "tools.notes.list()" })
    assert.deepEqual(read.structuredContent.result, [{ text: "Order more flour" }, { text: "Shared note" }])
    const hidden = await b.tool("execute", { code: 'tools.plugins.read_file({plugin:"crm",path:"plugin.json"})' })
    assert.equal(hidden.structuredContent.error, "not_allowed")
    // A chat app that shows MCP Apps gets the page's own tools, through the same dev.
    await b.ask("initialize", { protocolVersion: "2025-11-25", capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } }, clientInfo: { name: "chat", version: "1" } })
    assert.deepEqual((await b.ask("tools/list")).result.tools.map((t: any) => t.name), ["search", "execute", "show", "call", "screen", "answer", "opened", "next", "embed"])

    // A tool written straight into the repo is there for the connection, as it is for dev.
    write(root, "plugins/notes", { "tools/count.ts": `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "How many notes.", run: async (_i, ctx) => (await ctx.db.one("select count(*)::int as n from notes")).n })\n` })
    let got: any
    for (let i = 0; i < 50; i++) {
      await new Promise((r) => setTimeout(r, 100))
      got = await b.tool("execute", { code: "tools.notes.count()" })
      if (!got.isError) break
    }
    assert.equal(got.isError, false, got.content[0].text)
    assert.equal(got.structuredContent.result, 2)

    // Links are whole addresses.
    const shown = await b.tool("show", { view: "notes" })
    assert.equal(shown.structuredContent.link, "http://127.0.0.1:4291/notes")
    await b.end()
    await a.end()
    assert.equal(fs.existsSync(path.join(root, ".singular", "dev.json")), false, "the dev it started stops with it")

    // Told its outside address, every link the connection hands out uses it.
    assert.throws(() => setOutsideAddress(root, "box"), /not a web address/)
    assert.equal(setOutsideAddress(root, "https://box.example.ts.net/"), "https://box.example.ts.net")
    const c = mcpApp(root, "--port", "4292")
    clients.push(c)
    const asked = await c.tool("execute", { code: "tools.notes.clear()" })
    assert.match(asked.structuredContent.result.message, /on their Approvals page at https:\/\/box\.example\.ts\.net\/approvals\./)
    assert.equal((await c.tool("show", { view: "approvals" })).structuredContent.link, "https://box.example.ts.net/approvals")
    await c.end()
    setOutsideAddress(root, "off")
    assert.equal(fs.existsSync(path.join(root, ".singular", "address")), false)
  } finally {
    for (const client of clients.reverse()) await client.end()
    rm(root)
  }
})

test("mcp on the official SDK: an agent app that can ask in the chat gets a tool's questions there, and the call goes on with the answers", async () => {
  const root = repo(
    {
      shop: {
        "plugin.json": manifest("shop"),
        "views/list.tsx": VIEW,
        "tools/order.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Order an item.", input: { type: "object", properties: { item: { type: "string" } }, required: ["item"] },
  run: async (i, ctx) => {
    const { size } = await ctx.ask({ question: "Which size?", fields: [{ name: "size", label: "Size", kind: "choice", options: ["S", "M", "L"] }] })
    const { color } = await ctx.ask({ question: "Which color?", fields: [{ name: "color", label: "Color" }] })
    return { item: i.item, size, color }
  } })
`,
      },
    },
    { people: true },
  )
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js")
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js")
  const { ElicitRequestSchema } = await import("@modelcontextprotocol/sdk/types.js")
  const client = new Client({ name: "chat", version: "1" }, { capabilities: { elicitation: { form: {} } } })
  const asked: any[] = []
  let answer: "accept" | "decline" = "accept"
  client.setRequestHandler(ElicitRequestSchema, async (req) => {
    asked.push(req.params)
    if (answer === "decline") return { action: "decline" }
    return { action: "accept", content: (req.params as any).message === "Which size?" ? { size: "M" } : { color: "blue" } }
  })
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp", "--port", "4293"], cwd: root, stderr: "ignore" }))
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name), ["search", "execute", "show"])
    const r: any = await client.callTool({ name: "execute", arguments: { code: `tools.shop.order({ item: "shirt" })` } })
    assert.equal(r.isError, false, r.content[0].text)
    assert.deepEqual(r.structuredContent.result, { item: "shirt", size: "M", color: "blue" }, "both answers, in the chat, and the call went on")
    assert.deepEqual(asked.map((q) => q.message), ["Which size?", "Which color?"])
    assert.deepEqual(asked[0].requestedSchema.properties.size.enum, ["S", "M", "L"])
    // Declined in the chat: the card waits, as without the chat's question.
    answer = "decline"
    const later: any = await client.callTool({ name: "execute", arguments: { code: `tools.shop.order({ item: "socks" })` } })
    assert.equal(later.structuredContent.result.waitingForAnswer, true)
    assert.equal(later.structuredContent.result.question, "Which size?")
  } finally {
    await client.close().catch(() => {})
    rm(root)
  }
})

test("add and remove: a plugin from its repo, pinned and committed; a dry run changes nothing", () => {
  const host = codeHost()
  const sha = host.repo("kaj/shifts", { "plugin.json": manifest("shifts", { about: "Who works when." }), "views/list.tsx": VIEW })
  const root = repo({}, { people: true })
  const git = gitInit(root)
  const env = { ...process.env, SINGULAR_CODE_HOST: host.url }
  const sh = (...args: string[]) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [BIN, ...args], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) }
    } catch (e: any) {
      return { code: e.status as number, out: String(e.stdout) + String(e.stderr) }
    }
  }
  try {
    const dry = sh("add", "kaj/shifts", "--dry-run")
    assert.equal(dry.code, 0, dry.out)
    assert.match(dry.out, new RegExp(`Would add from github\\.com/kaj/shifts, pinned to ${sha.slice(0, 7)}:\\n  shifts +Shifts: Who works when\\. · A screen · reaches Nothing outside`))
    assert.equal(fs.existsSync(path.join(root, "plugins/shifts")), false)
    const add = sh("add", "kaj/shifts")
    assert.equal(add.code, 0, add.out)
    assert.match(add.out, /✓ Shifts is in Acme, pinned to [0-9a-f]{7}, and yours alone until you share it\.\n  ✓ shifts/)
    assert.match(git("log", "-1", "--format=%s"), /^Add Shifts from github\.com\/kaj\/shifts/)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "singular.lock"), "utf8")).plugins.shifts.commit, sha)
    assert.match(sh("add", "kaj/shifts", "--json").out, /"ok":true/, "adding the same repo again updates it")
    assert.match(sh("remove", "shifts", "--dry-run").out, /Would remove shifts; its data would stay\. Nothing changed\./)
    assert.ok(fs.existsSync(path.join(root, "plugins/shifts")))
    const rem = sh("remove", "shifts")
    assert.equal(rem.code, 0, rem.out)
    assert.match(rem.out, /✓ Shifts is removed\. Its code left the repo as a new version/)
    assert.equal(fs.existsSync(path.join(root, "plugins/shifts")), false)
    assert.equal(git("status", "--porcelain").trim(), "")
    assert.match(sh("add").out, /Say what to add/)
    assert.equal(sh("add", "nobody/nothing").code, 1)
  } finally {
    rm(root)
    rm(host.dir)
  }
})

test("key: a key for a script is tied to one agent link, shown once, kept as a hash, ends; with no link it is refused; revoke ends it", async () => {
  const root = repo({ notes: notesWithDelete() }, { people: true })
  const { Loader } = await import("../src/loader.ts")
  const { serve } = await import("../src/dev.ts")
  try {
    const link = JSON.parse(run(root, "call", "agent.make_link", JSON.stringify({ name: "CI" }), "--json").out)
    assert.equal(link.ok, true, JSON.stringify(link))
    const noLink = run(root, "key", "new", "--name", "CI", "--json")
    assert.notEqual(noLink.code, 0)
    assert.match(noLink.out, /always tied to an agent link/)
    assert.match(run(root, "key", "new", "l_nosuchlink00", "--name", "CI").out, /always tied to an agent link made ahead/)
    const made = JSON.parse(run(root, "key", "new", link.result.id, "--name", "CI", "--days", "30", "--json").out)
    assert.match(made.key, /^sgk_/)
    assert.equal(made.link, "CI")
    assert.ok(Math.abs(+new Date(made.endsAt) - (Date.now() + 30 * 86_400_000)) < 120_000)
    // Kept only as a hash: the key itself is nowhere on disk.
    let onDisk = ""
    try {
      onDisk = execFileSync("grep", ["-rl", made.key, path.join(root, ".singular")], { encoding: "utf8" })
    } catch {}
    assert.equal(onDisk, "")
    assert.ok(!JSON.parse(run(root, "key", "list", "--json").out).connected.some((c: any) => JSON.stringify(c).includes(made.key)))
    const listed = run(root, "key", "list").out
    assert.match(listed, /Key: CI · CI · every plugin you use/)

    const loader = new Loader(root, { mode: "dev", log: () => {} })
    await loader.start()
    const server = await serve(loader, 0)
    const dashId = "--k" + "A".repeat(19)
    const send = (key: string, name: string, args: unknown) =>
      fetch(`${server.address}/mcp`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })
    try {
      const found = (await (await send(made.key, "search", { words: "" })).json()).result.structuredContent
      assert.ok(found.tools.some((t: any) => t.name === "notes.list"))
      const added = (await (await send(made.key, "execute", { code: `async () => tools.notes.add({ text: "x" })` })).json()).result.structuredContent
      assert.equal(added.result.text, "x")
      assert.equal((await send("sgk_" + "x".repeat(43), "search", {})).status, 401)
      // The sign-in engine's random base64url IDs can start with dashes.
      const membersDb: Db = (loader as any).toolCtx((loader as any).entries.get("members"), { id: "system", name: "Test", role: "Owner" }, {}).db
      await membersDb.query("update apikey set id = $1 where id = $2", [dashId, made.id])
    } finally {
      await server.close()
      await loader.stop()
    }
    const revoked = run(root, "key", "revoke", dashId)
    assert.equal(revoked.code, 0, revoked.out)
    assert.match(revoked.out, /Ended/)
    const again = new Loader(root, { mode: "dev", log: () => {} })
    await again.start()
    const s2 = await serve(again, 0)
    try {
      const r = await fetch(`${s2.address}/mcp`, { method: "POST", headers: { authorization: `Bearer ${made.key}`, "content-type": "application/json" }, body: "{}" })
      assert.equal(r.status, 401, "revoked: refused at once")
    } finally {
      await s2.close()
      await again.stop()
    }
  } finally {
    rm(root)
  }
})

test("key revoke forwards a dash-prefixed ID and asks the deployed command for JSON", () => {
  const root = repo({})
  const id = "-v" + "A".repeat(20)
  try {
    write(root, ".singular", {
      "deployed.json": JSON.stringify({ where: { kind: "this" }, project: "singular-test", home: root, address: "http://127.0.0.1:4102", at: new Date().toISOString() }),
    })
    // Stand in for Docker and capture the deployed command's arguments.
    const docker = path.join(root, "docker")
    fs.writeFileSync(docker, `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != "--json" ]; do shift; done
printf '{"args":"%s"}\\n' "$*"
`, { mode: 0o755 })
    const result = execFileSync(process.execPath, [BIN, "key", "revoke", "--json", id], { cwd: root, env: { ...process.env, PATH: `${root}:${process.env.PATH}` }, encoding: "utf8" })
    assert.deepEqual(JSON.parse(result), { args: `--json key revoke -- ${id}` })
  } finally {
    rm(root)
  }
})

test("audit: people, agent links, accounts and their hosts, plugins, triggers and webhooks, with what is worth a second look; --json works", async () => {
  const sig = { header: "x-sig", encoding: "hex" }
  const root = repo(
    {
      notes: {
        ...notesWithDelete(),
        "triggers/push.ts": `import { trigger } from "@eliasstravik/singular"\nexport default trigger({ title: "Push", on: { webhook: ${JSON.stringify(sig)} }, does: "Edit", async run() {} })\n`,
      },
    },
    { people: true, triggers: true, accounts: true },
  )
  try {
    assert.equal(JSON.parse(run(root, "call", "agent.make_link", JSON.stringify({ name: "Office VM" }), "--json").out).ok, true)
    assert.equal(JSON.parse(run(root, "call", "agent.make_link", JSON.stringify({ name: "Phone" }), "--json").out).ok, true)
    const r = JSON.parse(run(root, "audit", "--json").out)
    assert.equal(r.ok, true)
    assert.equal(r.runs.mode, "dev")
    assert.equal(r.runs.deploys, "not deployed from here")
    assert.deepEqual(r.people.map((p: any) => p.role), ["Owner"])
    assert.deepEqual(r.links.map((l: any) => [l.name, l.wide]), [["Office VM", true], ["Phone", true]])
    assert.deepEqual(r.plugins.map((p: any) => p.name), ["notes"])
    assert.deepEqual(r.triggers.map((t: any) => [t.name, t.signature, t.signedTime]), [["push", "plain", false]])
    assert.ok(r.warnings.some((w: string) => /"Office VM" looks like a machine's, and reaches every plugin/.test(w)), r.warnings.join("\n"))
    assert.ok(!r.warnings.some((w: string) => /"Phone"/.test(w)))
    assert.ok(r.warnings.some((w: string) => /webhook Push .* plain way with no signed time/.test(w)))
    // The other two: a key that may go beyond its service, and wrapped tools nobody labelled.
    const { warningsOf } = await import("../src/audit.ts")
    const more = warningsOf({
      links: [],
      accounts: [{ name: "bank", title: "Bank", kind: "key", forMember: null, state: "connected", service: "api.bank.example", hosts: ["api.bank.example", "elsewhere.example"], outside: ["elsewhere.example"], usedBy: [] }],
      plugins: [{ name: "pay", title: "Pay", from: "repo", state: "running", reaches: [], accounts: ["bank"], tools: 2, unlabelled: ["pay.make_payment"] }],
      triggers: [],
      mode: "real",
    })
    assert.match(more[0]!, /Bank may send its key to elsewhere\.example, beyond its service api\.bank\.example/)
    assert.match(more[1]!, /Pay has wrapped tools nobody labelled .*pay\.make_payment/)
    const text = run(root, "audit").out
    assert.match(text, /Agent links \(2\)/)
    assert.match(text, /Phone · You · every plugin you use/)
    assert.match(text, /To look at \(2\)/)
  } finally {
    rm(root)
  }
})

test("every flag named in the help, the docs, the skill and a new repo's AGENTS.md goes through the real argument reader", async () => {
  const { main, HELP, FLAGS, COMMAND_FLAGS } = await import("../src/cli.ts")
  const { PKG } = await import("./helpers.ts")
  const texts: [string, string][] = [["help", HELP]]
  for (const f of fs.readdirSync(path.join(PKG, "docs"))) if (f.endsWith(".md")) texts.push([`docs/${f}`, fs.readFileSync(path.join(PKG, "docs", f), "utf8")])
  for (const f of ["skill/SKILL.md", "template/AGENTS.md", "README.md"]) if (fs.existsSync(path.join(PKG, f))) texts.push([f, fs.readFileSync(path.join(PKG, f), "utf8")])
  // Flags of other programs named in the docs, each only on a line that runs that program.
  const others: Record<string, RegExp> = { bg: /tailscale serve/, https: /tailscale serve/, out: /npm run agent-plugin/, tail: /docker compose/, silent: /npm pack/, workspace: /npm pack/, "pack-destination": /npm pack/, "save-exact": /npm install/, "ignore-scripts": /npm install/ }
  const seen = new Set<string>()
  for (const [where, text] of texts)
    for (const line of text.split("\n"))
      // (A CSS colour, var(--chart-1), is not a flag.)
      for (const m of line.matchAll(/(?<![\w(-])--([a-z][a-z-]*)/g)) {
        const flag = m[1]!
        if (others[flag] && others[flag].test(line)) continue
        seen.add(flag)
        assert.ok(flag in FLAGS, `${where} names --${flag}, which the command does not take: ${line.trim()}`)
      }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-flags-"))
  try {
    for (const [command, options] of Object.entries(COMMAND_FLAGS)) {
      let said = ""
      const code = await main([...command.split(" "), "--help"], { cwd: dir, write: (s) => void (said += s) })
      assert.equal(code, 0)
      for (const flag of options) assert.ok(said.includes(`--${flag}`), `${command} should list --${flag}`)
    }
    let said = ""
    await main(["check", "--nonsense", "--json"], { cwd: dir, write: (s) => void (said += s) })
    assert.match(said, /--nonsense: not something singular check takes/)
  } finally {
    rm(dir)
  }
})

test("update finds the newest version on the registry (a stand-in on 127.0.0.1), installs it, prints its changelog entry and commits", async () => {
  const { registry, REGISTRY_TOKEN } = await import("./registry.ts")
  const { version } = await import("../src/new.ts")
  const now = version()
  const [a, b, c] = now.split(".").map(Number)
  const next = `${a}.${b}.${c! + 1}`
  const reg = await registry([now, next], { changelog: (v) => `## [${v}] - 2026-12-02\n\n### Fixed\n\n- What ${v} fixed.\n` })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-update-"))
  const env = { ...process.env, SINGULAR_REGISTRY: reg.url, NODE_AUTH_TOKEN: REGISTRY_TOKEN, SINGULAR_VENDOR: "" }
  // Async: the stand-in answers in this same process.
  const { execFile } = await import("node:child_process")
  const { promisify } = await import("node:util")
  const go = async (cwd: string, args: string[], e: NodeJS.ProcessEnv = env) => {
    try {
      return { code: 0, out: (await promisify(execFile)(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env: e, timeout: 120_000 })).stdout }
    } catch (x: any) {
      return { code: x.code as number, out: String(x.stdout) + String(x.stderr) }
    }
  }
  try {
    assert.equal(JSON.parse((await go(dir, ["new", "acme", "--no-install", "--json"])).out).ok, true)
    const root = path.join(dir, "acme")
    assert.match(fs.readFileSync(path.join(root, ".npmrc"), "utf8"), new RegExp(`^@eliasstravik:registry=${reg.url}/$`, "m"))
    // A dry run names the newest and what it changed, and changes nothing.
    const dry = JSON.parse((await go(root, ["update", "--dry-run", "--json"])).out)
    assert.equal(dry.ok, true, dry.message)
    assert.deepEqual([dry.from, dry.to], [now, next])
    assert.match(dry.message, new RegExp(`What ${next.replace(/\./g, "\\.")} fixed`))
    assert.doesNotMatch(dry.message, new RegExp(`What ${now.replace(/\./g, "\\.")} fixed`), "only the entries it moves across")
    // The real one: installed from the stand-in, committed with the entry.
    const u = JSON.parse((await go(root, ["update", "--json"])).out)
    assert.equal(u.ok, true, u.message)
    assert.equal(u.committed, true)
    assert.deepEqual(u.changes.map((x: any) => x.version), [next])
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).dependencies["@eliasstravik/singular"], next)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "node_modules/@eliasstravik/singular/package.json"), "utf8")).version, next)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "singular.lock"), "utf8")), { plugins: {} })
    assert.match(execFileSync("git", ["log", "-1", "--format=%B"], { cwd: root, encoding: "utf8" }), new RegExp(`^Update Singular to ${next.replace(/\./g, "\\.")}[\\s\\S]*What ${next.replace(/\./g, "\\.")} fixed`))
    assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }), "")
    assert.match((await go(root, ["update", "--json"])).out, /is the newest here already/)
    // A private registry without its token says no, and update says what is needed.
    const { NODE_AUTH_TOKEN: _t, ...noToken } = env
    const refused = JSON.parse((await go(root, ["update", "--dry-run", "--json"], noToken as any)).out)
    assert.equal(refused.ok, false)
    assert.match(refused.message, /NODE_AUTH_TOKEN/)
    assert.ok(reg.asked.some((l) => l.startsWith("GET /@eliasstravik")), "it asked the stand-in")
  } finally {
    await reg.close()
    rm(dir)
  }
})

test("migrate runs only on the real database: without DATABASE_URL it refuses and changes nothing", () => {
  const root = repo({ notes: notes() })
  try {
    const { DATABASE_URL: _d, ...rest } = process.env
    let code = 0
    let out = ""
    try {
      out = execFileSync(process.execPath, [BIN, "migrate"], { cwd: root, encoding: "utf8", env: rest, stdio: ["ignore", "pipe", "pipe"] })
    } catch (e: any) {
      code = e.status
      out = String(e.stdout) + String(e.stderr)
    }
    assert.equal(code, 1)
    assert.match(out, /DATABASE_URL is not set/)
    assert.ok(!fs.existsSync(path.join(root, ".singular")), "nothing made")
  } finally {
    rm(root)
  }
})

test("words that are true again: no doc, page or message says a change reaches the real one within a minute, or that an update is one line in the lock", () => {
  // The real one no longer follows main: a merge builds the box. Only the machine's updater runs every minute.
  const roots = ["docs", "skill", "template", "src", "base", "ui/src"].map((d) => path.join(PKG, d))
  const found: string[] = []
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name)
      if (e.isDirectory()) {
        if (!["node_modules", "dist"].includes(e.name)) walk(f)
      } else if (/\.(ts|tsx|md|json)$/.test(e.name))
        fs.readFileSync(f, "utf8")
          .split("\n")
          .forEach((line, i) => {
            const at = `${path.relative(PKG, f)}:${i + 1}`
            if (/within a minute/i.test(line)) found.push(`${at} within a minute`)
            if (/one (new )?line in .*(lock|repo)/i.test(line)) found.push(`${at} one new line in the lock`)
            if (/every minute/.test(line) && !/updater/i.test(line)) found.push(`${at} every minute (only the updater does)`)
          })
    }
  }
  for (const r of roots) walk(r)
  assert.deepEqual(found, [])
})

test("docs/settings.md names every setting the code reads; docs/reference.md every field of ctx and job", () => {
  const files: string[] = []
  const walk = (d: string) => {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name)
      if (f.isDirectory() && !["node_modules", "dist", "test", "ui"].includes(f.name)) walk(p)
      else if (/\.(ts|js)$/.test(f.name)) files.push(p)
    }
  }
  for (const d of ["src", "base", "bin"]) walk(path.join(PKG, d))
  const read = new Set<string>()
  for (const f of files) for (const m of fs.readFileSync(f, "utf8").matchAll(/\b(SINGULAR_[A-Z0-9_]+|DATABASE_URL|NODE_AUTH_TOKEN|HTTPS_PROXY|HTTP_PROXY)\b/g)) read.add(m[1]!)
  const settings = fs.readFileSync(path.join(PKG, "docs/settings.md"), "utf8")
  const missing = [...read].filter((k) => !settings.includes("`" + k + "`"))
  assert.deepEqual(missing, [], "each setting the code reads has its line in docs/settings.md")
  // Nothing listed that the code no longer reads (tests' own aside).
  const listed = [...settings.matchAll(/`(SINGULAR_[A-Z0-9_]+)`/g)].map((m) => m[1]!).filter((k) => k !== "SINGULAR_TEST_DATABASE_URL")
  assert.deepEqual(listed.filter((k) => !read.has(k)), [], "no setting the code does not read")

  const types = fs.readFileSync(path.join(PKG, "src/types.ts"), "utf8")
  const fields = (name: string) => [...(new RegExp(`export type ${name}(?:<[^>]*>)? = \\{([\\s\\S]*?)\\n\\}`).exec(types)![1]!.matchAll(/^  ([a-zA-Z]+)\??:/gm))].map((m) => m[1]!)
  const ref = fs.readFileSync(path.join(PKG, "docs/reference.md"), "utf8")
  for (const f of [...fields("ToolCtx"), ...fields("Job")]) assert.ok(ref.includes("| `" + f + "` |"), `docs/reference.md has ${f}`)
})

test("the vault's file is locked with libsodium's secretbox", async () => {
  const { Keys, sodiumReady } = await import("../src/keys.ts")
  const { randomBytes } = await import("node:crypto")
  await sodiumReady()
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-keys-"))
  try {
    const unlock = randomBytes(32).toString("base64")
    const k = new Keys(keyDir, unlock, () => {})
    const value = randomBytes(18).toString("base64url")
    k.small({ op: "set", name: "hook:a/b", value } as any)
    const now = fs.readFileSync(path.join(keyDir, "accounts.sealed"))
    assert.equal(now.subarray(0, 17).toString(), "SINGULAR-VAULT-2\n")
    assert.ok(!now.includes(Buffer.from(value)))
    assert.deepEqual(new Keys(keyDir, unlock, () => {}).small({ op: "has", name: "hook:a/b" } as any), { has: true })
    assert.throws(() => new Keys(keyDir, randomBytes(32).toString("base64"), () => {}))
  } finally {
    rm(keyDir)
  }
})

test("vault rotate: a new unlock key; every stored sign-in opens with it and the old key opens nothing; a rotation stopped halfway is finished at start", async () => {
  const { startVault, vaultClient } = await import("../src/vault.ts")
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-keys-"))
  const v = await startVault({ keyDir, backupsDir: path.join(keyDir, "b"), token: "t0ken", allow: [], log: () => {} })
  try {
    const c = vaultClient(`http://127.0.0.1:${v.port}`, "t0ken")!
    await c.small({ op: "set", name: "hook:notes/paid", value: "a webhook secret" })
    const HAS = await c.small({ op: "has", name: "hook:notes/paid" })
    const before = fs.readFileSync(path.join(keyDir, "unlock.key"), "utf8")
    const sealedBefore = fs.readFileSync(path.join(keyDir, "accounts.sealed"))
    const r = await c.rotate()
    assert.ok(r.at)
    const after = fs.readFileSync(path.join(keyDir, "unlock.key"), "utf8")
    assert.notEqual(after, before)
    assert.ok(!fs.readFileSync(path.join(keyDir, "accounts.sealed")).equals(sealedBefore), "locked again")
    const { Keys } = await import("../src/keys.ts")
    assert.throws(() => new Keys(keyDir, before, () => {}), "the old key opens nothing")
    assert.doesNotThrow(() => new Keys(keyDir, after, () => {}))
    // Still there, through the vault.
    assert.deepEqual(await c.small({ op: "has", name: "hook:notes/paid" }), HAS)
  } finally {
    await v.close()
  }
  // A rotation stopped after the store was locked with the new key: the next start takes that key.
  const { Keys } = await import("../src/keys.ts")
  const k = new Keys(keyDir, fs.readFileSync(path.join(keyDir, "unlock.key"), "utf8"), () => {})
  const next = "a brand new unlock key\n"
  fs.writeFileSync(path.join(keyDir, "unlock.key.next"), next)
  ;(k as any).key = (await import("../src/keys.ts")).keyOf(next)
  ;(k as any).save()
  const again = await startVault({ keyDir, backupsDir: path.join(keyDir, "b"), token: "t0ken", allow: [], log: () => {} })
  await again.close()
  assert.equal(fs.readFileSync(path.join(keyDir, "unlock.key"), "utf8"), next)
  assert.ok(!fs.existsSync(path.join(keyDir, "unlock.key.next")))
  rm(keyDir)
  // The command: a dry run says what it would do.
  const root = repo({ notes: notes() })
  try {
    assert.match(run(root, "vault", "rotate", "--dry-run").out, /Would give the vault of the dev copy on this computer a new unlock key/)
  } finally {
    rm(root)
  }
})

test("startup and bad options tell the person what to do next", () => {
  const root = repo({}, { people: true })
  try {
    const port = run(root, "dev", "--port", "banana")
    assert.equal(port.code, 1)
    assert.match(port.out, /whole number.*singular dev --port 4100/)
    const safe = run(root, "safe", "--dry-run")
    assert.equal(safe.code, 1)
    assert.match(safe.out, /singular safe --help/)
    fs.mkdirSync(path.join(root, ".singular"), { recursive: true })
    fs.writeFileSync(path.join(root, ".singular", "db"), "not a directory")
    const start = run(root, "dev", "--port", "4709", "--json")
    assert.equal(start.code, 1)
    const failure = JSON.parse(start.out.trim().split("\n").at(-1)!)
    assert.equal(failure.ok, false)
    assert.match(failure.message, /data folder is writable.*start Singular again/)
    assert.doesNotMatch(start.out, /\n\s+at |Nothing here gives/)
  } finally {
    rm(root)
  }
})
