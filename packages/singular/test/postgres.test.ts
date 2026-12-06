// The real mode on a real Postgres server, not the embedded one: migrations once, data kept across a restart, and
// `singular migrate` (the host's step before a new version takes over). Runs when SINGULAR_TEST_DATABASE_URL names a
// server it may make databases on (CI's Postgres job; locally a container on 127.0.0.1); skipped otherwise.
import assert from "node:assert/strict"
import { once } from "node:events"
import { execFile, execFileSync } from "node:child_process"
import fs from "node:fs"
import { test } from "node:test"
import { promisify } from "node:util"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { loginPassword } from "../base/storage/index.ts"
import { BIN, freshDb, manifest, mostInAnyWindow, notes, repo, rm, VIEW } from "./helpers.ts"

const ADMIN = process.env.SINGULAR_TEST_DATABASE_URL
const skip = ADMIN ? false : "SINGULAR_TEST_DATABASE_URL is not set"

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]))
  for (const [k, v] of Object.entries(vars)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  return fn().finally(() => {
    for (const [k, v] of Object.entries(old)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  })
}

test("on a Postgres server: migrations run once, the data stays across a restart", { skip }, async () => {
  const db = await freshDb()
  const root = repo({ notes: notes() })
  try {
    await withEnv({ DATABASE_URL: db.url }, async () => {
      const first = new Loader(root, { mode: "real", dataDir: fs.mkdtempSync(root + "-data-"), log: () => {} })
      await first.start()
      assert.equal(first.plugin("notes")!.state, "running", first.plugin("notes")!.problem)
      await first.call("notes.add", { text: "On the server" }, DEV_OWNER)
      await first.stop()
      const again = new Loader(root, { mode: "real", dataDir: fs.mkdtempSync(root + "-data-"), log: () => {} })
      await again.start()
      try {
        assert.deepEqual(await again.call("notes.list", {}, DEV_OWNER), [{ text: "On the server" }], "kept, and the migration was not run twice")
      } finally {
        await again.stop()
      }
    })
  } finally {
    rm(root)
    await db.drop()
  }
})

test("singular migrate: every migration on the real database and every plugin loads, or it fails and says which", { skip }, async () => {
  const db = await freshDb()
  const root = repo({ notes: notes() })
  const run = async (env: Record<string, string | undefined>) => {
    try {
      const r = await promisify(execFile)(process.execPath, [BIN, "migrate", "--json"], { cwd: root, encoding: "utf8", env: { ...process.env, ...env } as NodeJS.ProcessEnv })
      return { code: 0, out: r.stdout }
    } catch (e: any) {
      return { code: e.code as number, out: String(e.stdout) + String(e.stderr) }
    }
  }
  try {
    const ok = await run({ DATABASE_URL: db.url })
    assert.equal(ok.code, 0, ok.out)
    assert.ok(JSON.parse(ok.out).plugins.every((p: any) => p.state === "running"))
    const { default: pg } = await import("pg")
    const c = new pg.Client({ connectionString: db.url })
    await c.connect()
    assert.equal((await c.query("select count(*)::int as n from plugin_notes.notes")).rows[0].n, 0, "the table is there; seed data is for dev only")
    await c.end()
    // A broken migration: it fails, and names the plugin.
    fs.writeFileSync(`${root}/plugins/notes/migrations/002-oops.sql`, "alter table nowhere add column x int;\n")
    const bad = await run({ DATABASE_URL: db.url })
    assert.equal(bad.code, 1)
    assert.match(bad.out, /"name":"notes","state":"failed"/)
  } finally {
    rm(root)
    await db.drop()
  }
})

test("two boxes on one database: both start at once (migrations one at a time), and 50 jobs each run exactly once", { skip }, async () => {
  const db = await freshDb()
  const root = repo(
    {
      notes: {
        ...notes(),
        "triggers/ping.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Ping", on: { event: "notes.ping" }, does: "Edit", about: "adds a note",
  async run(job) {
    await job.step("add", async () => { await new Promise((r) => setTimeout(r, 20)); return job.call("notes.add", { text: "ping " + job.input.n }) })
    return "added"
  } })
`,
      },
    },
  )
  // Triggers before the plugin whose triggers it reads, as a new repo lists them.
  fs.writeFileSync(`${root}/singular.json`, JSON.stringify({ name: "Acme", plugins: ["base:storage", "base:triggers", "./plugins/notes"] }))
  try {
    await withEnv({ DATABASE_URL: db.url }, async () => {
      const box = () => new Loader(root, { mode: "real", dataDir: fs.mkdtempSync(root + "-data-"), log: () => {} })
      const a = box()
      const b = box()
      // Both start together: the second waits for the first's migrations, then finds them done.
      await Promise.all([a.start(), b.start()])
      try {
        for (const l of [a, b]) assert.ok(l.plugins().every((p) => p.state === "running"), JSON.stringify(l.plugins().filter((p) => p.state !== "running")))
        const { default: pg } = await import("pg")
        const c = new pg.Client({ connectionString: db.url })
        await c.connect()
        try {
          assert.equal((await c.query("select count(*)::int as n from singular_storage.applied where plugin = 'notes' and kind = 'migrations'")).rows[0].n, 1, "the migration ran once")
          // The owner's yes, as Approvals would record it.
          await c.query("update plugin_triggers.triggers set approved_hash = hash, approved_by = 'owner', approved_at = now()")
          const ta = a.need<any>("triggers")
          const tb = b.need<any>("triggers")
          for (let n = 0; n < 50; n++) await ta.emit("notes", "notes.ping", { n })
          // Both boxes work the list at once until it is empty.
          for (let i = 0; i < 200; i++) {
            await Promise.all([ta.settle({ hurry: true }), tb.settle({ hurry: true })])
            const left = (await c.query("select count(*)::int as n from plugin_triggers.jobs where state <> 'done'")).rows[0].n
            if (!left) break
          }
          const jobs = (await c.query("select state, claimed_by from plugin_triggers.jobs")).rows
          assert.equal(jobs.length, 50)
          assert.ok(jobs.every((j: any) => j.state === "done"), JSON.stringify(jobs.filter((j: any) => j.state !== "done")))
          const added = (await c.query("select text from plugin_notes.notes")).rows.map((r: any) => r.text)
          assert.equal(added.length, 50, "each job ran once")
          assert.equal(new Set(added).size, 50)
          assert.equal(new Set(jobs.map((j: any) => j.claimed_by)).size, 2, "both boxes took work")
        } finally {
          await c.end()
        }
      } finally {
        await Promise.all([a.stop(), b.stop()])
      }
    })
  } finally {
    rm(root)
    await db.drop()
  }
})

test("on a Postgres server each plugin signs in as itself: no way back to Singular's own login, even with the SQL check off", { skip }, async () => {
  const db = await freshDb()
  const desk = {
    "plugin.json": manifest("desk"),
    "views/list.tsx": VIEW,
    "migrations/001-desk.sql": "create table desk (id int);\n",
    "tools/sql.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Run SQL.", input: { type: "object", properties: { sql: { type: "string" } }, required: ["sql"] }, run: (i: { sql: string }, ctx) => ctx.db.query(i.sql) })
`,
  }
  const root = repo({ notes: notes(), desk })
  try {
    await withEnv({ DATABASE_URL: db.url }, async () => {
      const l = new Loader(root, { mode: "real", dataDir: fs.mkdtempSync(root + "-data-"), log: () => {} })
      await l.start()
      try {
        assert.equal(l.plugin("desk")!.state, "running", l.plugin("desk")!.problem)
        // Through its tool: the session itself is the plugin's.
        const [who] = (await l.call("desk.sql", { sql: "select current_user::text as c, session_user::text as s" }, DEV_OWNER)) as any[]
        assert.deepEqual(who, { c: "plugin_desk", s: "plugin_desk" })
        // Now the database alone, with no SQL check in front: sign in exactly as the plugin does and try every way out.
        const { default: pg } = await import("pg")
        const u = new URL(db.url)
        u.username = "plugin_desk"
        u.password = loginPassword(db.url, "plugin_desk")
        const c = new pg.Client({ connectionString: u.href })
        await c.connect()
        try {
          const one = async (sql: string) => (await c.query(sql)).rows[0]
          // The third check's attack: a function in a function in a function, the last saying "reset role".
          await c.query(`create function f1() returns text language sql as $a$ select 'x' $a$`)
          await c.query(`create function f4() returns text language sql as $d$ reset role; select current_user::text $d$`).catch(() => {})
          await c.query(`reset role`)
          assert.equal((await one("select current_user::text as u")).u, "plugin_desk", "reset role lands on the plugin itself")
          await assert.rejects(c.query("set role singular"), /permission denied/)
          await assert.rejects(c.query("set session authorization singular"), /permission denied/)
          await assert.rejects(c.query("select * from plugin_notes.notes"), /permission denied/)
          await assert.rejects(c.query("select * from singular_storage.files"), /permission denied/)
          await assert.rejects(c.query("create temp table t (x int)"), /permission denied/)
          await assert.rejects(c.query("select set_config('role', 'singular', false)"), /permission denied/)
          await assert.rejects(c.query("create role sneaky"), /permission denied/)
          assert.equal((await one("show statement_timeout")).statement_timeout, "30s")
          assert.equal((await one("select rolsuper or rolcreaterole or rolcreatedb or rolbypassrls as any from pg_roles where rolname = current_user")).any, false)
        } finally {
          await c.end()
        }
      } finally {
        await l.stop()
      }
    })
  } finally {
    rm(root)
    await db.drop()
  }
})

// The restore needs Postgres's own pg_dump and pg_restore, of the server's version (the box has them).
const pgTools = (() => {
  try {
    return /\b1[7-9]\./.test(execFileSync("pg_restore", ["--version"], { encoding: "utf8" }))
  } catch {
    return false
  }
})()

test("a restore on a Postgres server: into a new database, then swapped in; a table made after the backup is gone, the job queue's tables restore", { skip: skip || (!pgTools && "pg_dump and pg_restore 17 are not on this machine") }, async () => {
  const { restoreDb } = await import("../src/backup.ts")
  const db = await freshDb()
  const root = repo({ notes: notes() }, { triggers: true })
  const dataDir = fs.mkdtempSync(root + "-data-")
  try {
    await withEnv({ DATABASE_URL: db.url }, async () => {
      const l = new Loader(root, { mode: "real", dataDir, log: () => {} })
      const dump = `${dataDir}/database.dump`
      await l.start()
      let d: any
      try {
        await l.call("notes.add", { text: "Before the backup" }, DEV_OWNER)
        d = await l.need<any>("storage").dump(dump)
        await l.call("notes.add", { text: "After the backup" }, DEV_OWNER)
      } finally {
        await l.stop()
      }
      const { default: pgLib } = await import("pg")
      const c = new pgLib.Client({ connectionString: db.url })
      await c.connect()
      await c.query("create table later_table (id int)")
      await c.end()
      await restoreDb({ name: "t", version: "0", at: new Date().toISOString(), kind: d.kind, roles: d.roles, files: 0 }, dump, { dataDir, databaseUrl: db.url })
      const again = new Loader(root, { mode: "real", dataDir, log: () => {} })
      await again.start()
      try {
        assert.deepEqual(await again.call("notes.list", {}, DEV_OWNER), [{ text: "Before the backup" }])
        const c2 = new pgLib.Client({ connectionString: db.url })
        await c2.connect()
        assert.equal((await c2.query("select to_regclass('public.later_table') as t")).rows[0].t, null, "what came after the backup is gone")
        assert.ok((await c2.query("select count(*)::int as n from pg_tables where schemaname = 'singular_queue'")).rows[0].n > 0, "the queue's tables are back")
        await c2.end()
      } finally {
        await again.stop()
      }
    })
  } finally {
    rm(root)
    await db.drop()
  }
})

test("the same agent key gets a retryable 503 during a Postgres outage and works again", { skip }, async () => {
  const { createConnection, createServer } = await import("node:net")
  const { setTimeout: pause } = await import("node:timers/promises")
  const { startReal, commandCall } = await import("../src/dev.ts")
  const { codeAt, stepNow } = await import("../base/members/secrets.ts")
  const { Browser } = await import("./helpers.ts")
  const db = await freshDb()
  const root = repo({}, { people: true })
  const destination = new URL(db.url)
  const connections = new Set<import("node:net").Socket>()
  let online = true
  const gateway = createServer((client) => {
    if (!online) return void client.resetAndDestroy()
    const upstream = createConnection({ host: destination.hostname, port: Number(destination.port || 5432) })
    connections.add(client)
    client.on("close", () => { connections.delete(client); upstream.destroy() })
    client.on("error", () => upstream.destroy())
    upstream.on("error", () => client.destroy())
    upstream.on("close", () => client.destroy())
    client.pipe(upstream).pipe(client)
  }).listen(0, "127.0.0.1")
  await once(gateway, "listening")
  const at = gateway.address()
  assert.ok(at && typeof at !== "string")
  const through = new URL(db.url)
  through.hostname = "127.0.0.1"
  through.port = String(at.port)
  try {
    await withEnv({ DATABASE_URL: through.href }, async () => {
      const app = await startReal(root, { dataDir: `${root}/.singular`, port: 0, log: () => {} })
      try {
        const madeOwner = (await commandCall(app.loader, { machine: "owner-link" })) as any
        const browser = new Browser(app.address)
        assert.equal((await browser.go(madeOwner.result.link, { email: "outage@example.test", password: "a throwaway long password" })).location, "/sign-in/setup")
        const setup = (await browser.go("/sign-in/setup")).text
        const secret = /Or type this key: ([A-Z2-7 ]+)</.exec(setup)?.[1]?.replaceAll(" ", "")
        assert.ok(secret, setup)
        assert.equal((await browser.go("/sign-in/setup", { code: codeAt(secret, stepNow()) })).location, "/")
        const link = (await browser.call("agent.make_link", { name: "Outage drill" })).result
        const key = (await browser.call("agent.make_key", { name: "Outage drill", link: link.id })).result
        const call = (token = key.key) => fetch(key.address, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "drill", version: "1" } } }),
        })
        assert.equal((await call()).status, 200)
        online = false
        for (const client of connections) client.resetAndDestroy()
        const duration = Number(process.env.SINGULAR_TEST_OUTAGE_SECONDS || 1)
        const deadline = Date.now() + duration * 1000
        const statuses: number[] = []
        do {
          const response = await call()
          statuses.push(response.status)
          assert.equal(response.status, 503, await response.text())
          assert.equal(response.headers.get("retry-after"), "5")
          assert.equal(response.headers.get("www-authenticate"), null)
          await pause(Math.min(2_000, Math.max(0, deadline - Date.now())))
        } while (Date.now() < deadline)
        online = true
        assert.equal((await call()).status, 200)
        assert.equal((await call("sgk_invalid_fixture_key")).status, 401)
        console.log(`Agent key before / during ${duration}s / after: 200 / ${statuses.join(" ")} (Retry-After 5) / 200. Invalid key: 401.`)
      } finally {
        online = true
        await app.stop()
      }
    })
  } finally {
    for (const client of connections) client.destroy()
    await new Promise<void>((resolve) => gateway.close(() => resolve()))
    rm(root)
    await db.drop()
  }
})

test("two boxes on one database share a limit: their calls together keep to it, each waits its turn, none fails", { skip }, async () => {
  const db = await freshDb()
  const root = repo({
    leads: {
      "plugin.json": manifest("leads", { limits: { lookups: { calls: 4, per: "second" } } }),
      "views/list.tsx": VIEW,
      "tools/look.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "One paid lookup.", run: async (_i: any, ctx: any) => { await ctx.limits.wait("lookups"); return Date.now() } })
`,
    },
  })
  try {
    await withEnv({ DATABASE_URL: db.url }, async () => {
      const box = () => new Loader(root, { mode: "real", dataDir: fs.mkdtempSync(root + "-data-"), log: () => {} })
      const a = box()
      const b = box()
      await Promise.all([a.start(), b.start()])
      try {
        for (const l of [a, b]) assert.equal(l.plugin("leads")!.state, "running", l.plugin("leads")!.problem)
        // Eight calls on each box at once, four a second between them: about three seconds in all.
        const started = Date.now()
        const times = (await Promise.all([a, b].flatMap((l) => Array.from({ length: 8 }, () => l.call("leads.look", {}, DEV_OWNER))))) as number[]
        assert.equal(times.length, 16, "none failed")
        // Each moment is read in the plugin's own process after the call's way back from the database, so the first
        // turns read up to tens of ms late on a busy machine while the waiting ones read on time: allow 100 ms for it.
        assert.ok(mostInAnyWindow(times, 1000, 100) <= 4, `at most 4 in any second across both boxes: ${times.map((t) => t - started).sort((x, y) => x - y)}`)
        assert.ok(Date.now() - started >= 2900, "the last ones waited about three seconds")
      } finally {
        await Promise.all([a.stop(), b.stop()])
      }
    })
  } finally {
    rm(root)
    await db.drop()
  }
})
