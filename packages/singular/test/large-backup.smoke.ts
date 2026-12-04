// Run separately under a hard memory cap with Node's WebAssembly code GC disabled.
// Set SINGULAR_TEST_DATABASE_URL for a throwaway Postgres database, or leave it unset for the embedded shape.
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { PGlite } from "@electric-sql/pglite"
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto"
import pg from "pg"
import { commandCall, startReal } from "../src/dev.ts"
import { restoreInside } from "../src/machine.ts"
import { startVault } from "../src/vault.ts"
import { newPortablePlugin } from "../src/plugin-new.ts"
import { freshDb, repo, rm } from "./helpers.ts"

const rows = 638_976
const bytes = 1_520_435_200
if (process.env.SINGULAR_GATE_HEAVY === "1") {
  const cgroup = "/sys/fs/cgroup"
  assert.equal(fs.readFileSync(`${cgroup}/memory.max`, "utf8").trim(), String(2 * 1024 ** 3), "the app is capped at 2 GiB")
  assert.equal(fs.readFileSync(`${cgroup}/memory.swap.max`, "utf8").trim(), "0", "the app cannot use swap")
}
// The drill needs a plugin's files, never its code. A server's Node plugin needs bubblewrap, which this drill's capped
// container does not have, so the plugin is a portable one.
const root = repo({}, { people: true, extra: ["base:hosting"] })
newPortablePlugin(root, "notes")
const work = fs.mkdtempSync(path.join(process.env.SINGULAR_DRILL_DIR ?? os.tmpdir(), "singular-large-"))
const dataDir = path.join(work, "data")
const keyDir = path.join(work, "keys")
const backupsDir = path.join(work, "backups")
const scratch = process.env.SINGULAR_TEST_DATABASE_URL ? await freshDb() : undefined
const database = scratch?.url
if (database) process.env.DATABASE_URL = database
else delete process.env.DATABASE_URL
const payload = path.join(dataDir, "files", "notes", "bundle")
const dbDir = path.join(dataDir, "db")
process.env.SINGULAR_DATA = dataDir
fs.mkdirSync(path.dirname(payload), { recursive: true })
fs.mkdirSync(keyDir)
fs.writeFileSync(path.join(keyDir, "backup.passphrase"), "throwaway backup drill phrase\n", { mode: 0o600 })
const vault = await startVault({ keyDir, backupsDir, token: "local-drill", allow: [], log: console.log })
process.env.SINGULAR_VAULT = `http://127.0.0.1:${vault.port}`
process.env.SINGULAR_VAULT_TOKEN = "local-drill"

let anon = 0
const sample = () => {
  try {
    const memory = fs.readFileSync("/sys/fs/cgroup/memory.stat", "utf8")
    anon = Math.max(anon, Number(/^anon (\d+)/m.exec(memory)?.[1] ?? 0))
  } catch {}
}
const timer = setInterval(sample, 100)
const useDb = async <T>(run: (db: { query: (sql: string) => Promise<{ rows: any[] }> }) => Promise<T>) => {
  if (database) {
    const db = new pg.Client({ connectionString: database })
    await db.connect()
    try { return await run(db) } finally { await db.end() }
  }
  const db = new PGlite(dbDir, { extensions: { pgcrypto } })
  await db.waitReady
  try { return await run(db) } finally { await db.close() }
}
const digest = async (file: string) => {
  const hash = createHash("sha256")
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}
async function* randomFile() {
  for (let at = 0; at < bytes; at += 1024 ** 2) yield randomBytes(Math.min(1024 ** 2, bytes - at))
}
let app: Awaited<ReturnType<typeof startReal>> | undefined
try {
  console.log(`Seeding ${database ? "server" : "embedded"}: ${rows} rows and a ${bytes}-byte file`)
  await useDb(async (db) => {
    await db.query("create extension if not exists pgcrypto")
    await db.query("create table public.drill_payload (id integer primary key, bytes bytea not null)")
    for (let first = 1; first <= rows; first += 8192) {
      await db.query(`insert into public.drill_payload select id, gen_random_bytes(1024) from generate_series(${first}, ${Math.min(rows, first + 8191)}) id`)
    }
  })
  await pipeline(Readable.from(randomFile()), fs.createWriteStream(payload))
  const before = await digest(payload)
  anon = 0
  app = await startReal(root, { dataDir, port: 0, listen: "127.0.0.1", log: () => {} })
  assert.ok(app.loader.plugins().every((p) => p.state === "running"), JSON.stringify(app.loader.plugins().filter((p) => p.state !== "running")))
  const backup = await commandCall(app.loader, { machine: "backup" }) as any
  assert.equal(backup.ok, true, JSON.stringify(backup))
  console.log(`Backup finished: ${backup.result.size} encrypted bytes`)
  const checked = await commandCall(app.loader, { machine: "backup-check" }) as any
  assert.equal(checked.result.ok, true, checked.result.message)
  console.log(checked.result.message)
  assert.equal((await fetch(`${app.address}/_singular/status`)).status, 200)
  console.log("The running app answered after backup and check")
  await app.stop()
  app = undefined
  await useDb((db) => db.query("delete from public.drill_payload where id = 1"))
  fs.unlinkSync(payload)
  const restored = await restoreInside(backup.result.file)
  assert.equal(restored.ok, true, restored.message)
  const count = await useDb(async (db) => (await db.query("select count(*)::int as rows, sum(octet_length(bytes))::int as bytes from public.drill_payload")).rows[0])
  assert.deepEqual(count, { rows, bytes: rows * 1024 })
  assert.equal(await digest(payload), before)
  console.log(`Restored ${count.rows} rows, ${count.bytes} database payload bytes, and file SHA-256 ${before}`)
  app = await startReal(root, { dataDir, port: 0, listen: "127.0.0.1", log: () => {} })
  assert.equal((await fetch(`${app.address}/_singular/status`)).status, 200)
  console.log("The app answered after the planned restore restart")
  sample()
  if (process.env.SINGULAR_GATE_HEAVY === "1") {
    assert.match(fs.readFileSync("/sys/fs/cgroup/memory.events", "utf8"), /^oom_kill 0$/m)
  }
  if (anon) console.log(`Peak sampled anonymous cgroup memory: ${Math.ceil(anon / 1024 ** 2)} MiB\n${fs.readFileSync("/sys/fs/cgroup/memory.events", "utf8").trim()}`)
} finally {
  clearInterval(timer)
  await app?.stop()
  await vault.close()
  await scratch?.drop()
  rm(root)
  rm(work)
}
