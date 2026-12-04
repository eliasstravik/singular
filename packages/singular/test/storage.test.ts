// Storage: one walled schema and role per plugin, plain SQL migrations that only add, files known by a handle.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { migrationChanges, split } from "../base/storage/sql.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { manifest, notes, repo, rm, VIEW, write } from "./helpers.ts"

const sqlTool = (does = "View") => `import { tool } from "@eliasstravik/singular"
export default tool({ does: "${does}", about: "Run SQL.", input: { type: "object", properties: { sql: { type: "string" } }, required: ["sql"] },
  run: (i: { sql: string }, ctx) => ctx.db.query(i.sql) })
`
const fileTools = {
  "tools/save.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Save.", input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, run: (i: { text: string }, ctx) => ctx.files.save(i.text, { name: "a.txt" }) })
`,
  "tools/read.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Read.", input: { type: "object", properties: { handle: { type: "string" } }, required: ["handle"] },
  run: async (i: { handle: string }, ctx) => { const f = await ctx.files.read(i.handle); return f ? { name: f.name, text: f.data.toString("utf8") } : null } })
`,
  "tools/remove.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Delete", about: "Remove.", input: { type: "object", properties: { handle: { type: "string" } }, required: ["handle"] }, run: (i: { handle: string }, ctx) => ctx.files.remove(i.handle) })
`,
  "tools/all.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "List.", run: (_i, ctx) => ctx.files.list() })
`,
}

test("a plugin cannot read another plugin's tables, nor switch roles to get there", async () => {
  const root = repo({ notes: notes(), spy: { "plugin.json": manifest("spy"), "views/a.tsx": VIEW, "tools/sql.ts": sqlTool() } })
  const l = new Loader(root, { mode: "dev", log: () => {} })
  await l.start()
  try {
    assert.equal(l.plugin("spy")!.state, "running")
    await assert.rejects(l.call("spy.sql", { sql: "select * from plugin_notes.notes" }, DEV_OWNER), /permission denied for schema plugin_notes/)
    await assert.rejects(l.call("spy.sql", { sql: "select * from singular_storage.files" }, DEV_OWNER), /permission denied/)
    await assert.rejects(l.call("spy.sql", { sql: "reset role" }, DEV_OWNER), /not allowed/)
    await assert.rejects(l.call("spy.sql", { sql: "select set_config('role', 'postgres', true)" }, DEV_OWNER), /not allowed/)
    // Refused by Singular before the database sees it, quoted or not.
    await assert.rejects(l.call("spy.sql", { sql: `select pg_catalog."set_config"('role','none',false)` }, DEV_OWNER), /Switching roles or session settings is not allowed/)
    await assert.rejects(l.call("spy.sql", { sql: "select 1; select 2" }, DEV_OWNER), /one SQL statement at a time/)
    // Its own corner works: it may make and read its own tables.
    await l.call("spy.sql", { sql: "create table seen (x int)" }, DEV_OWNER)
    assert.deepEqual(await l.call("spy.sql", { sql: "select count(*)::int as n from seen" }, DEV_OWNER), [{ n: 0 }])
  } finally {
    await l.stop()
    rm(root)
  }
})

test("migrations only add; a remove or rename is refused unless it is marked as a second step; a run migration may not change", async () => {
  const root = repo({ notes: notes() })
  const l = new Loader(root, { mode: "dev", log: () => {} })
  await l.start()
  try {
    write(root, "plugins/notes", { "migrations/002-drop.sql": "alter table notes drop column text;\n" })
    let p = await l.reload("notes")
    assert.equal(p!.state, "failed")
    assert.match(p!.problem!, /migrations\/002-drop\.sql: Table changes only ever add.*starts with "-- second step"/)
    assert.deepEqual(await l.checkLines(p!), [p!.problem])

    write(root, "plugins/notes", { "migrations/002-drop.sql": "-- second step: the old column goes once no version uses it\nalter table notes add column body text;\nalter table notes drop column text;\n" })
    p = await l.reload("notes")
    assert.equal(p!.state, "running", p!.problem)
    assert.deepEqual(await l.checkLines(p!), [])

    write(root, "plugins/notes", { "migrations/001-notes.sql": "create table notes (id int);\n" })
    p = await l.reload("notes")
    assert.match(p!.problem!, /migrations\/001-notes\.sql changed after it ran/)
  } finally {
    await l.stop()
    rm(root)
  }
})

test("a candidate may seed a table created in the same file, and defers writes to existing tables", () => {
  const seed = "insert into items (name) values ('new')"
  assert.deepEqual(migrationChanges(split(`create table items (name text); ${seed};`)), [false, false])
  assert.deepEqual(migrationChanges(split(`create table if not exists items (name text); ${seed};`)), [false, true])
  assert.deepEqual(migrationChanges(split(`create table items (name text); insert into items select name from previous;`)), [false, true])
  assert.deepEqual(migrationChanges([seed]), [true])
})

test("a version tried beside the running one (the updater's candidate) runs only what adds: a second step waits until it has taken over", async () => {
  const root = repo({ notes: notes() })
  write(root, "plugins/notes", {
    "tools/sql.ts": sqlTool(),
    "migrations/002-add.sql": "alter table notes add column body text;\n",
    "migrations/003-drop.sql": "update notes set text = 'WIPED';\nalter table notes add column must text not null default 'required';\nalter table notes drop column text;\n",
    "migrations/004-more.sql": "alter table notes add column more text;\n",
  })
  const columns = async (l: Loader) =>
    ((await l.call("notes.sql", { sql: "select column_name as c from information_schema.columns where table_name = 'notes' order by 1" }, DEV_OWNER)) as { c: string }[]).map((r) => r.c)
  const data = fs.mkdtempSync(path.join(root, ".data-"))
  process.env.SINGULAR_CANDIDATE = "1"
  let l = new Loader(root, { mode: "dev", dataDir: data, log: () => {} })
  try {
    await l.start()
    const c = await columns(l)
    assert.ok(c.includes("body") && c.includes("text"), `the adding one ran, the second step waits: ${c}`)
    assert.ok(!c.includes("must"), "a required column waits with the data rewrite")
    await l.call("notes.add", { text: "The old version can still write" }, DEV_OWNER)
    assert.deepEqual(await l.call("notes.list", {}, DEV_OWNER), [{ text: "Order more flour" }, { text: "The old version can still write" }])
    assert.ok(!c.includes("more"), "files after a second step wait with it")
  } finally {
    await l.stop()
    delete process.env.SINGULAR_CANDIDATE
  }
  write(root, "plugins/notes", { "migrations/003-drop.sql": "-- second step\nupdate notes set text = 'WIPED';\nalter table notes add column must text not null default 'required';\nalter table notes drop column text;\n" })
  l = new Loader(root, { mode: "dev", dataDir: data, log: () => {} })
  try {
    await l.start()
    const c = await columns(l)
    assert.ok(!c.includes("text") && c.includes("more"), `once it has taken over, the rest runs: ${c}`)
    // The standard runner's own ledger (node-pg-migrate's pgmigrations, in the plugin's schema) lists every file in order.
    const ledger = (await l.call("notes.sql", { sql: "select name from pgmigrations order by id" }, DEV_OWNER)) as { name: string }[]
    assert.deepEqual(ledger.map((r) => r.name), ["001-notes", "002-add", "003-drop", "004-more"])
    // A new file numbered before one that already ran: refused, with what to do.
    write(root, "plugins/notes", { "migrations/000-early.sql": "alter table notes add column early text;\n" })
    const p = await l.reload("notes")
    assert.equal(p!.state, "failed")
    assert.match(p!.problem!, /000-early\.sql is new but comes before 001-notes\.sql, which already ran/)
  } finally {
    await l.stop()
    rm(root)
  }
})

test("files: saved on disk with a handle, read back only by the plugin that saved them, kept across a restart", async () => {
  const root = repo({ a: { "plugin.json": manifest("a"), "views/a.tsx": VIEW, ...fileTools }, b: { "plugin.json": manifest("b"), "views/a.tsx": VIEW, ...fileTools } })
  let l = new Loader(root, { mode: "dev", log: () => {} })
  await l.start()
  try {
    const f = (await l.call("a.save", { text: "Hello" }, DEV_OWNER)) as any
    assert.match(f.handle, /^f_[A-Za-z0-9_-]{24}$/)
    assert.equal(f.size, 5)
    assert.ok(fs.existsSync(path.join(root, ".singular", "files", "a", f.handle)))
    assert.deepEqual(await l.call("a.read", { handle: f.handle }, DEV_OWNER), { name: "a.txt", text: "Hello" })
    // Another plugin holding the handle finds nothing.
    assert.equal(await l.call("b.read", { handle: f.handle }, DEV_OWNER), null)
    assert.equal(await l.call("b.remove", { handle: f.handle }, DEV_OWNER), false)
    assert.deepEqual(await l.call("b.all", {}, DEV_OWNER), [])
    await l.stop()

    l = new Loader(root, { mode: "dev", log: () => {} })
    await l.start()
    assert.deepEqual(await l.call("a.read", { handle: f.handle }, DEV_OWNER), { name: "a.txt", text: "Hello" })
    assert.equal(await l.call("a.remove", { handle: f.handle }, DEV_OWNER), true)
    assert.equal(fs.existsSync(path.join(root, ".singular", "files", "a", f.handle)), false)
    assert.deepEqual(await l.call("a.all", {}, DEV_OWNER), [])
  } finally {
    await l.stop()
    rm(root)
  }
})

test("leaving Storage out of the config: plugins load, and a tool that needs a table says so", async () => {
  const root = repo({ notes: notes() })
  fs.writeFileSync(path.join(root, "singular.json"), JSON.stringify({ name: "Acme", plugins: ["./plugins/notes"] }))
  const l = new Loader(root, { mode: "dev", log: () => {} })
  await l.start()
  try {
    assert.equal(l.plugin("notes")!.state, "running")
    await assert.rejects(l.call("notes.list", {}, DEV_OWNER), (e: any) => e.code === "failed")
  } finally {
    await l.stop()
    rm(root)
  }
})

test("a date column reads as the day itself, like 2026-12-01, not a moment", async () => {
  const root = repo({ spy: { "plugin.json": manifest("spy"), "views/a.tsx": VIEW, "tools/sql.ts": sqlTool("Edit") } })
  const l = new Loader(root, { mode: "dev", log: () => {} })
  await l.start()
  try {
    await l.call("spy.sql", { sql: "create table tasks (due_on date, at timestamptz)" }, DEV_OWNER)
    await l.call("spy.sql", { sql: "insert into tasks values ('2026-12-01', '2026-12-01T10:00:00Z')" }, DEV_OWNER)
    const [row] = (await l.call("spy.sql", { sql: "select due_on, at from tasks" }, DEV_OWNER)) as any[]
    assert.equal(row.due_on, "2026-12-01")
    assert.ok(row.at instanceof Date, "a timestamp is still a moment")
  } finally {
    await l.stop()
    rm(root)
  }
})

test("a base migration whose comment was reworded still counts as the one that ran; nothing else does", async () => {
  const { sameMigration } = await import("../base/storage/index.ts")
  const old = "109b06fb3931577aab6894ac2a464e311a0fefd48ca1a846824c0183b3c62854"
  const now = createHash("sha256").update(fs.readFileSync(new URL("../base/agent/migrations/003-links.sql", import.meta.url))).digest("hex")
  assert.notEqual(now, old)
  assert.ok(sameMigration({ name: "agent", from: "base" }, "003-links.sql", old, now))
  assert.ok(!sameMigration({ name: "agent", from: "repo" }, "003-links.sql", old, now), "only the base pack's own file")
  assert.ok(!sameMigration({ name: "agent", from: "base" }, "002-x.sql", old, now))
})
