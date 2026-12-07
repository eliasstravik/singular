// Storage: each plugin's own tables and files. One schema and one database role per plugin, which the database
// itself enforces; plain SQL migrations that only ever add; files saved on the machine's disk, known by a handle,
// walled the same way. In dev the database is the embedded Postgres, kept in .singular/db; the real one uses the
// Postgres at DATABASE_URL (its own container, when deployed).
import { createHash, createHmac, randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { pipeline } from "node:stream/promises"
import type { Readable } from "node:stream"
import { type Db, type FileInfo, type Files, type Person, plugin, type PluginCtx, type PluginInfo, Refusal, type TxDb, type Via } from "../../src/index.ts"
import { readManifest, ruleColumns, type TableRule } from "../../src/manifest.ts"
import { type FileStore, fileStoreFromEnv } from "../../src/filestore.ts"
import { smallSecrets } from "../../src/vault.ts"
import type { Small } from "../../src/small.ts"
import { type QueueApi, startQueue } from "../../src/queue.ts"
import { type LimitsApi, limitsTable, sleep, take } from "../../src/limits.ts"
import { Embedded } from "./embedded.ts"
import { migrationChanges, refuse, split, SqlError } from "./sql.ts"

type Q = (sql: string, params?: unknown[]) => Promise<any[]>
/** Who a statement runs for: set before the role switches, in settings plugin SQL cannot change. */
type Settings = Record<string, string>
type Pg = {
  kind: "embedded" | "server"
  admin: Q
  asRole: <T>(role: string, fn: (q: Q) => Promise<T>, settings?: Settings, ms?: number) => Promise<T>
  dump: (file: string) => Promise<void>
  close: () => Promise<void>
  /** Make a plugin's role able to sign in as itself (a server database), or nothing (the embedded one). */
  login: (role: string, usersRole: string) => Promise<void>
  /** Let go of a plugin's own connections, before its role is dropped. */
  forget: (role: string) => Promise<void>
  /** Run fn while no other Singular on this database runs anything under the same key: a session lock on the server. */
  locked: <T>(key: string, fn: () => Promise<T>) => Promise<T>
  /** Hear a Postgres notification channel (LISTEN): every box on the database hears what any box sends. */
  listen: (channel: string, fn: (payload: string) => void) => Promise<() => Promise<void>>
  /** Where the job queue runs: the server's address, or the embedded database itself. */
  queueAt: { url: string } | { pglite: unknown }
}

/** Storage's own corner: which migrations and seeds ran, and every file's record. No plugin can read it. */
const SELF = "singular_storage"
/** A plugin's schema and role share one name. */
export const corner = (p: string) => `plugin_${p.replace(/-/g, "_")}`
/** A line at the top of a migration that removes or renames: it runs as a later, second step. */
export const SECOND_STEP = /^\s*--\s*second step\b/i

/** The users role of a plugin: what a call made by a user runs as. It starts with no rights at all. */
export const usersRole = (p: string) => `${corner(p)}_users`
/** The schema a role works in: a plugin's own, for its users role too (marked by a suffix no plugin name can end in). */
const USERS = "_users"
const schemaOf = (role: string) => (role.endsWith(USERS) && usersRoles.has(role) ? role.slice(0, -USERS.length) : role)
const usersRoles = new Set<string>()

/** What Storage offers the other plugins' code, as need("storage"). */
export type StorageApi = {
  drop: (plugin: string) => Promise<void>
  /** Run base work once at a time across copies sharing Postgres. */
  locked: Pg["locked"]
  /** Whether the database answers now (the ready check). */
  ping: () => Promise<void>
  /** For a backup: the whole database as one file, and where the files are kept. */
  dump: (file: string) => Promise<{ kind: "embedded" | "server"; roles: string[] }>
  fileStream: (plugin: string, handle: string, person: Person) => Promise<(FileInfo & { stream: Readable }) | undefined>
  filesDir: () => string
  /** Where files are kept, in words: the data folder, or object storage. */
  filesWhere: () => string
  /** Every file as a folder, for a backup: the data folder itself, or a copy from object storage in the backup staging folder. */
  filesSnapshot: (stage: string) => Promise<string>
  /** Every row and file a user owns, in every plugin, by its tables' rules: for "Get a copy". */
  collect: (user: string) => Promise<{ plugin: string; table: string; rows: any[] }[] & { files?: FileInfo[] }>
  /** A user's files, in every plugin. */
  userFiles: (user: string) => Promise<(FileInfo & { plugin: string; data: Buffer })[]>
  /** Erase a user's rows and files in every plugin, each table as its rule says. Returns what was done. */
  erase: (user: string) => Promise<{ plugin: string; table: string; deleted: number; cleared: number; kept: number }[]>
  /** The row rules of every running plugin, as plain data. */
  rules: () => { plugin: string; table: string; rule: TableRule }[]
  /** The base's own line between boxes: Postgres NOTIFY and LISTEN, so a live event reaches pages open on any box. */
  notify: (channel: string, payload: string) => Promise<void>
  listen: (channel: string, fn: (payload: string) => void) => Promise<() => Promise<void>>
}

/** What Users offers Storage, as need("users-scope"): who a user may act for and which groups they are in. */
export type ScopeApi = { scope: (user: string) => Promise<{ ids: string[]; groups: string[] }> }

/** What Members offers Storage, as need("places"): the places (groups marked as places) a member is in. */
export type PlacesApi = { of: (member: string) => Promise<string[]> }

/** Who a call is for, as Storage sees it: from the call's person. */
type Caller = { person: Person; via: Via } | undefined

let pg: Pg | undefined
let queue: (QueueApi & { stop: () => Promise<void> }) | undefined
let filesDir = ""
/** Where files are kept: the data folder's files/, or object storage (SINGULAR_FILES_S3). */
let store: FileStore
let small: Small
let addressOf: () => string = () => ""
/** The largest file a browser may send to an upload address unless the plugin says less. */
const UPLOAD_MAX = 5 * 1024 * 1024 * 1024
let pluginsOf: () => PluginInfo[] = () => []
let needOf: <T>(n: string) => T | undefined = () => undefined

export default plugin({
  async start(ctx) {
    const url = process.env.DATABASE_URL
    pg = ctx.mode === "real" && url ? await server(url) : await embedded(path.join(ctx.dataDir, "db"))
    filesDir = path.join(ctx.dataDir, "files")
    fs.mkdirSync(filesDir, { recursive: true })
    store = fileStoreFromEnv(filesDir)
    small = smallSecrets(ctx.dataDir)
    addressOf = ctx.address
    await pg.locked("setup", () => setup())
    async function setup() {
      await pg!.admin(`create schema if not exists ${SELF}`)
      await pg!.admin(`revoke all on schema ${SELF} from public`)
      await pg!.admin(`create table if not exists ${SELF}.applied (plugin text not null, file text not null, kind text not null, sha text not null, at timestamptz not null default now(), primary key (plugin, file, kind))`)
      await pg!.admin(`create table if not exists ${SELF}.files (handle text primary key, plugin text not null, name text not null, type text not null, size bigint not null, at timestamptz not null default now())`)
      // The ways a role could switch back to the database's own login from inside one statement are closed to
      // everyone but that login, and nobody but a plugin's own role may use its schema.
      await pg!.admin("revoke execute on function pg_catalog.set_config(text, text, boolean) from public")
      await pg!.admin("revoke usage on language plpgsql from public")
      await pg!.admin("revoke all on schema public from public")
      // No temporary tables: one plugin's temporary table could stand in front of another's table by name.
      await pg!.admin(`do $$ begin execute format('revoke temporary on database %I from public', current_database()); end $$`)
      await pg!.admin(`alter table ${SELF}.files add column if not exists owner text`)
      // A file a browser is still sending to an upload address: not listed until done() keeps it.
      await pg!.admin(`alter table ${SELF}.files add column if not exists waiting boolean not null default false`)
      await pg!.admin(`alter table ${SELF}.files add column if not exists max bigint`)
      // Shared rate limits: each named limit's next free moment, for every box on the database.
      await pg!.admin(limitsTable(SELF))
      // The row rules read who a call is for from settings Storage sets before the role switches; plugin SQL can
      // read them but never set them (SET and set_config are closed to it).
      await pg!.admin(`create schema if not exists singular`)
      await pg!.admin(`grant usage on schema singular to public`)
      await pg!.admin(`create or replace function singular.users() returns text[] language sql stable as $$ select coalesce(string_to_array(nullif(current_setting('singular.users', true), ''), ','), '{}'::text[]) $$`)
      await pg!.admin(`create or replace function singular.groups() returns text[] language sql stable as $$ select coalesce(string_to_array(nullif(current_setting('singular.groups', true), ''), ','), '{}'::text[]) $$`)
      await pg!.admin(`create or replace function singular.person() returns text language sql stable as $$ select nullif(current_setting('singular.person', true), '') $$`)
      await pg!.admin(`create or replace function singular.places() returns text[] language sql stable as $$ select coalesce(string_to_array(nullif(current_setting('singular.places', true), ''), ','), '{}'::text[]) $$`)
      await pg!.admin(`create or replace function singular.kind() returns text language sql stable as $$ select coalesce(nullif(current_setting('singular.kind', true), ''), 'plugin') $$`)
      await pg!.admin(`create or replace function singular.admin() returns boolean language sql stable as $$ select current_setting('singular.admin', true) = 'yes' $$`)
    }
    pluginsOf = ctx.plugins
    needOf = ctx.need
    // Files a restored backup put back in the data folder go to object storage when Singular keeps them there.
    if (store.kind === "s3" && !process.env.SINGULAR_CANDIDATE) await moveToStore(ctx.log)
    // Singular's own addresses for a file on the disk: a signed link to fetch it, and one to send it with PUT.
    ctx.route("/_files/", (req, res, url) => fileRoute(req, res, url))

    // One box at a time per plugin: a second one starting beside it waits, then finds the migrations ran.
    ctx.onLoad((p) =>
      pg!.locked(`plugin:${p.name}`, async () => {
        await makeCorner(p.name)
        if (p.runtime === "portable-v1") {
          await pg!.asRole(corner(p.name), (q) => q("create table if not exists portable_records (id bigint generated always as identity primary key, text text not null, author text not null)"))
        }
        await apply(p, "migrations")
        if (!deferChanges()) await applyRules(p)
        if (ctx.mode === "dev") await apply(p, "seed")
      }),
    )
    ctx.onCheck((p) => checkSql(p))
    ctx.provide("storage", {
      locked: (key, fn) => pg!.locked(key, fn),
      /** Whether the database answers now (the ready check). */
      async ping() {
        await pg!.admin("select 1")
      },
      // Remove a plugin's tables and files for good: its schema, its role, its records here, its files on disk.
      async drop(name: string) {
        const c = corner(name)
        await pg!.forget(c)
        await pg!.admin(`drop schema if exists "${c}" cascade`)
        await pg!.admin(`do $$ begin if exists (select 1 from pg_roles where rolname = '${c}_users') then drop owned by "${c}_users"; drop role "${c}_users"; end if; end $$`)
        await pg!.admin(`do $$ begin if exists (select 1 from pg_roles where rolname = '${c}') then drop role "${c}"; end if; end $$`)
        await pg!.admin(`delete from ${SELF}.applied where plugin = $1`, [name])
        await pg!.admin(`delete from ${SELF}.files where plugin = $1`, [name])
        await pg!.admin(`delete from ${SELF}.limits where plugin = $1`, [name])
        for (const key of await store.list(`${name}/`)) await store.remove(key)
        fs.rmSync(path.join(filesDir, name), { recursive: true, force: true })
      },
      async dump(file) {
        const roles = (await pg!.admin(`select rolname from pg_roles where rolname like 'plugin\\_%' order by 1`)).map((r) => r.rolname as string)
        await pg!.dump(file)
        return { kind: pg!.kind, roles }
      },
      fileStream: async (plugin, handle, person) => {
        const info = await files(plugin, { person, via: "agent" }).info(handle)
        if (!info) return undefined
        const data = await store.open(`${plugin}/${info.handle}`)
        return data && { ...info, ...data }
      },
      filesDir: () => filesDir,
      filesWhere: () => store.where(),
      // Every file as a folder to back up: the data folder itself, or a copy fetched from object storage.
      async filesSnapshot(stage) {
        if (store.kind === "disk") return filesDir
        const dir = path.join(stage, "files")
        fs.mkdirSync(dir, { mode: 0o700 })
        // Read file records in batches, even when the object store holds many files.
        let after = ""
        while (true) {
          const rows = await pg!.admin(`select plugin, handle from ${SELF}.files where not waiting and handle > $1 order by handle limit 1000`, [after])
          for (const r of rows) {
            fs.mkdirSync(path.join(dir, r.plugin), { recursive: true })
            await store.saveTo(`${r.plugin}/${r.handle}`, path.join(dir, r.plugin, r.handle))
          }
          if (rows.length < 1000) return dir
          after = rows.at(-1)!.handle
        }
      },
      collect: (user) => collect(user),
      userFiles: (user) => userFiles(user),
      erase: (user) => erase(user),
      rules: () => allRules(),
      notify: async (channel, payload) => void (await pg!.admin("select pg_notify($1, $2)", [channel, payload])),
      listen: (channel, fn) => pg!.listen(channel, fn),
    } satisfies StorageApi)
    // The job queue the base plugins share (pg-boss), in its own schema of Singular's database.
    queue = await pg.locked("queue", () => startQueue(pg!.queueAt, ctx.log))
    ctx.provide("queue", { send: (...a) => queue!.send(...a), work: (...a) => queue!.work(...a), off: (...a) => queue!.off(...a) } satisfies QueueApi)
    ctx.provide("limits", { wait: limitWait } satisfies LimitsApi)
    ctx.give("limits", (p) => ({ wait: (name: string) => limitWait(p, name) }))
    ctx.give("db", (p, call) => handle(p.name, call))
    ctx.give("files", (p, call) => files(p.name, call))
  },
  async stop() {
    await queue?.stop()
    queue = undefined
    await pg?.close()
    pg = undefined
  },
})

async function embedded(dir: string): Promise<Pg> {
  const db = new Embedded(dir)
  try {
    fs.mkdirSync(dir, { recursive: true })
    await db.ready()
  } catch (e: any) {
    throw new Error(`The embedded database in ${dir} could not open (${e?.message ?? e}). Check that the data folder is writable and another copy is not using it, then start Singular again.`)
  }
  return {
    kind: "embedded",
    dump: (file) => db.dump(file),
    admin: async (sql, params) => (await db.query(sql, params)).rows,
    // Keep the entire plugin transaction on one connection, with its own role and settings.
    asRole: (role, fn, settings, ms = STATEMENT_MS) => db.transaction([...opening(role, settings, ms), `set local role "${role}"`], ms, fn),
    close: () => db.close(),
    queueAt: { pglite: db },
    login: async () => {},
    forget: async () => {},
    locked: (_key, fn) => fn(),
    listen: (channel, fn) => db.listen(channel, fn),
  }
}

/** The real one: Postgres as its own server. Singular's login owns the database; each plugin's role is set per transaction. */
async function server(url: string): Promise<Pg> {
  const { default: pgLib } = await import("pg")
  pgLib.types.setTypeParser(20, Number)
  pgLib.types.setTypeParser(1700, Number)
  // A date column reads as "2026-12-01", as in dev.
  pgLib.types.setTypeParser(1082, (v: string) => v)
  // How many connections this box keeps to the database: SINGULAR_DB_POOL, 10 by default.
  const pool = new pgLib.Pool({ connectionString: url, max: poolSize() })
  const listeners = new Set<InstanceType<typeof pgLib.Client>>()
  // An idle connection the server ends (a restart, a failover) is dropped from the pool, not a crash.
  pool.on("error", () => {})
  for (let i = 0; ; i++) {
    try {
      await pool.query("select 1")
      break
    } catch (e: any) {
      // The database container may still be starting.
      if (i >= 30) {
        await pool.end()
        throw new Error(`The database at DATABASE_URL did not answer: ${e?.message ?? e}`)
      }
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
  try {
    const { rows } = await pool.query("select rolsuper from pg_roles where rolname = current_user")
    if (!rows[0]?.rolsuper) throw new Error("DATABASE_URL must use a Postgres administrator to set up the plugin database roles.")
  } catch (e) {
    await pool.end()
    throw e
  }
  // Each plugin signs in to the database as itself, with a small pool of its own: its statements never share a
  // connection with Singular's own login, so there is nothing to switch back to ("reset role" lands on the plugin).
  const pools = new Map<string, InstanceType<typeof pgLib.Pool>>()
  const poolOf = (login: string) => {
    let p = pools.get(login)
    if (!p) {
      const u = new URL(url)
      u.username = encodeURIComponent(login)
      u.password = encodeURIComponent(loginPassword(url, login))
      p = new pgLib.Pool({ connectionString: u.href, max: pluginPoolSize() })
      p.on("error", () => {})
      pools.set(login, p)
    }
    return p
  }
  return {
    kind: "server",
    admin: async (sql, params) => (await pool.query(sql, params as any[])).rows,
    login: async (role, users) => {
      const pw = loginPassword(url, role).replace(/'/g, "''")
      await pool.query(`alter role "${role}" login noinherit connection limit -1 password '${pw}'`)
      await pool.query(`alter role "${role}" set statement_timeout = ${STATEMENT_MS}`)
      await pool.query(`alter role "${role}" set search_path = "${role}", pg_temp`)
      // A user's call runs as the plugin's users role, switched to from the plugin's own login (and back to it only).
      await pool.query(`grant "${users}" to "${role}"`)
    },
    forget: async (role) => {
      const p = pools.get(role)
      pools.delete(role)
      await p?.end().catch(() => {})
    },
    asRole: async (role, fn, settings, ms) => {
      const login = role.endsWith(USERS) && usersRoles.has(role) ? role.slice(0, -USERS.length) : role
      const c = await poolOf(login).connect()
      try {
        await c.query("begin")
        for (const line of opening(role, settings, ms)) await c.query(line)
        if (role !== login) await c.query(`set local role "${role}"`)
        const r = await fn(async (sql, params) => (await c.query(sql, params as any[])).rows)
        await c.query("commit")
        return r
      } catch (e) {
        await c.query("rollback").catch(() => {})
        throw e
      } finally {
        c.release()
      }
    },
    dump: (file) => pgDump(url, file),
    queueAt: { url },
    close: async () => {
      for (const l of listeners) await l.end().catch(() => {})
      listeners.clear()
      for (const p of pools.values()) await p.end().catch(() => {})
      pools.clear()
      await pool.end()
    },
    // A connection of its own for LISTEN (a pooled one goes back to the pool); if the server drops it, it comes back.
    listen: async (channel, fn) => {
      let stopped = false
      let client: InstanceType<typeof pgLib.Client> | undefined
      const open = async (): Promise<void> => {
        if (stopped) return
        const c = new pgLib.Client({ connectionString: url })
        c.on("error", () => {})
        c.on("notification", (n) => n.channel === channel && fn(n.payload ?? ""))
        c.on("end", () => {
          listeners.delete(c)
          if (!stopped) setTimeout(() => void open().catch(() => {}), 1000).unref()
        })
        await c.connect()
        await c.query(`listen "${channel.replace(/"/g, "")}"`)
        client = c
        listeners.add(c)
      }
      await open()
      return async () => {
        stopped = true
        if (client) {
          listeners.delete(client)
          await client.end().catch(() => {})
        }
      }
    },
    // Several boxes on one database (a new version starting beside the old, or more than one): migrations and setup
    // run one at a time. hashtext gives the lock's number from its name.
    locked: async (key, fn) => {
      const c = await pool.connect()
      try {
        await c.query("select pg_advisory_lock(hashtext($1))", [`${SELF}:${key}`])
        try {
          return await fn()
        } finally {
          await c.query("select pg_advisory_unlock(hashtext($1))", [`${SELF}:${key}`]).catch(() => {})
        }
      } finally {
        c.release()
      }
    },
  }
}

async function pgDump(url: string, file: string): Promise<void> {
  const { spawn } = await import("node:child_process")
  fs.closeSync(fs.openSync(file, "wx", 0o600))
  await new Promise<void>((resolve, reject) => {
    const child = spawn("pg_dump", ["--format=custom", "--dbname", url, "--file", file], { stdio: ["ignore", "ignore", "pipe"] })
    let err = ""
    child.stderr.on("data", (b) => (err = (err + b).slice(-4096)))
    child.on("error", (e) => reject(new Error(`pg_dump could not start: ${e.message}`)))
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`pg_dump failed: ${err.trim().split("\n").pop()}`))))
  })
}

/** How long one plugin statement may run before the database stops it (a migration gets ten times as long). */
export const STATEMENT_MS = 30_000

/** Quote a value for SQL text (standard_conforming_strings is on in every Postgres Singular supports). */
const literal = (v: string) => `'${String(v).replace(/\0/g, "").replace(/'/g, "''")}'`

/**
 * The first lines of a plugin's transaction: who it runs for (settings the row rules read), its schema, and a time
 * limit. Written by Storage, never by plugin SQL (which may not SET).
 */
function opening(role: string, settings?: Settings, ms = STATEMENT_MS): string[] {
  const out = Object.entries(settings ?? {}).map(([k, v]) => `set local ${k.replace(/[^a-z_.]/g, "")} = ${literal(v)}`)
  out.push(`set local search_path to "${schemaOf(role)}", pg_temp`, `set local statement_timeout = ${ms}`)
  return out
}

/**
 * A plugin's own password for the database: made from the main login (which only Singular's own processes hold) and
 * the plugin's role, so every box on the same database makes the same one, and none is kept anywhere.
 */
export function loginPassword(url: string, role: string): string {
  // Roles belong to the whole server, not one database: the same main login makes the same password for a role, so two
  // databases on one server never fight over it.
  const u = new URL(url)
  return createHmac("sha256", `${u.hostname}:${u.port}:${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).update(`singular plugin login\0${role}`).digest("base64url")
}

/** Each plugin's own pool on a server database: SINGULAR_DB_PLUGIN_POOL (1 to 50), 3 when not set. */
export function pluginPoolSize(): number {
  const n = Number(process.env.SINGULAR_DB_PLUGIN_POOL ?? 3)
  return Number.isInteger(n) && n >= 1 && n <= 50 ? n : 3
}

/** The database pool's size on the real one: SINGULAR_DB_POOL (1 to 500), 10 when it is not set. */
export function poolSize(): number {
  const n = Number(process.env.SINGULAR_DB_POOL ?? 10)
  return Number.isInteger(n) && n >= 1 && n <= 500 ? n : 10
}

async function makeCorner(p: string) {
  const c = corner(p)
  await pg!.admin(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${c}') then create role "${c}" nologin noinherit; end if; end $$`)
  await pg!.admin(`create schema if not exists "${c}" authorization "${c}"`)
  // The users role: a user's call runs as it. It may use the schema; every table is closed to it until a rule opens it.
  await pg!.admin(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${c}_users') then create role "${c}_users" nologin noinherit; end if; end $$`)
  await pg!.admin(`grant usage on schema "${c}" to "${c}_users"`)
  usersRoles.add(`${c}_users`)
  await pg!.login(c, `${c}_users`)
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`

/**
 * Take a turn of a plugin's named limit (its plugin.json's "limits") and wait for it: a wait, never a failure. Every
 * box on the database shares the turns, so the limit holds however many jobs run at once.
 */
async function limitWait(p: { name: string; dir: string; from: string }, name: string, opts: { ifNamed?: boolean } = {}): Promise<number> {
  let limits: ReturnType<typeof readManifest>["limits"]
  try {
    limits = readManifest(p.dir, { base: p.from === "base" }).limits
  } catch {
    limits = undefined
  }
  const limit = typeof name === "string" && limits && Object.hasOwn(limits, name) ? limits[name] : undefined
  if (!limit) {
    if (opts.ifNamed) return 0
    throw new Refusal("bad_input", `There is no limit "${name}" in plugin.json. Name it: "limits": { "${name}": { "calls": 10, "per": "second" } }.`)
  }
  const ms = await take(pg!.admin, SELF, p.name, name, limit)
  if (ms > 0) await sleep(ms)
  return ms
}

/** A plugin's table rules from its manifest. */
function rulesOf(p: PluginInfo): Record<string, TableRule> {
  try {
    return readManifest(p.dir, { base: p.from === "base" }).tables ?? {}
  } catch {
    return {}
  }
}

function allRules() {
  const out: { plugin: string; table: string; rule: TableRule }[] = []
  for (const p of pluginsOf()) if (p.state === "running") for (const [table, rule] of Object.entries(rulesOf(p))) out.push({ plugin: p.name, table, rule })
  return out
}

/**
 * Write a plugin's row rules into the database, from its manifest's "tables": Postgres row-level security, the same
 * rule for every way in. Written again each time it loads, so a changed manifest is the rule at once.
 */
async function applyRules(p: PluginInfo) {
  const c = corner(p.name)
  const u = `${c}_users`
  const rules = rulesOf(p)
  // Start from nothing: every right the users role had, and every rule the base wrote before.
  await pg!.admin(`revoke all on all tables in schema ${q(c)} from ${q(u)}`)
  await pg!.admin(`revoke all on all sequences in schema ${q(c)} from ${q(u)}`)
  const old = await pg!.admin(`select tablename, policyname from pg_policies where schemaname = $1 and policyname like 'singular_%'`, [c])
  for (const r of old) await pg!.admin(`drop policy if exists ${q(r.policyname)} on ${q(c)}.${q(r.tablename)}`)
  const tables = new Set((await pg!.admin(`select tablename from pg_tables where schemaname = $1`, [c])).map((r) => r.tablename as string))
  for (const t of tables) if (!rules[t]) await pg!.admin(`alter table ${q(c)}.${q(t)} no force row level security`)
  for (const [t, rule] of Object.entries(rules)) {
    if (!tables.has(t)) throw new Error(`plugin.json names the table "${t}" in "tables", but its migrations make no such table.`)
    const cols = new Set((await pg!.admin(`select column_name from information_schema.columns where table_schema = $1 and table_name = $2`, [c, t])).map((r) => r.column_name as string))
    const { owners, group, member, place } = ruleColumns(rule)
    for (const col of [...owners, ...(group ? [group] : []), ...(member ? [member] : []), ...(place ? [place] : [])])
      if (!cols.has(col)) throw new Error(`The table "${t}" has no column "${col}", which its rule in plugin.json names. Add it in a migration, or name the right column.`)
    if (rule.onErase && typeof rule.onErase === "object") for (const col of rule.onErase.clear) if (!cols.has(col)) throw new Error(`The table "${t}" has no column "${col}" to clear when a user is erased.`)
    const T = `${q(c)}.${q(t)}`
    await pg!.admin(`alter table ${T} enable row level security`)
    // The plugin's own role owns the table and passes by default; a members rule holds it too.
    await pg!.admin(`alter table ${T} ${member || place ? "" : "no "}force row level security`)
    if (rule.users === "read") {
      await pg!.admin(`grant select on ${T} to ${q(u)}`)
      await pg!.admin(`create policy singular_users_read on ${T} for select to ${q(u)} using (true)`)
    } else if (rule.users === "own" || rule.users === "group") {
      const mine = [...owners.map((o) => `${q(o)} = any(singular.users())`), ...(group ? [`${q(group)} = any(singular.groups())`] : [])].join(" or ")
      await pg!.admin(`grant select, insert, update, delete on ${T} to ${q(u)}`)
      await pg!.admin(`grant usage on all sequences in schema ${q(c)} to ${q(u)}`)
      await pg!.admin(`create policy singular_users_own on ${T} for all to ${q(u)} using (${mine}) with check (${mine})`)
    }
    if (member) {
      const ok = `singular.kind() <> 'member' or singular.admin() or ${q(member)} = singular.person()`
      await pg!.admin(`create policy singular_members_own on ${T} for all to ${q(c)} using (${ok}) with check (${ok})`)
    }
    if (place) {
      // A member reaches only the rows of the places they are in (groups marked as places); owners and admins all.
      const ok = `singular.kind() <> 'member' or singular.admin() or ${q(place)} = any(singular.places())`
      await pg!.admin(`create policy singular_members_place on ${T} for all to ${q(c)} using (${ok}) with check (${ok})`)
    }
  }
}

/** Rows a user owns in every plugin, by its rules (the database's own login reads them, for the user's copy). */
async function collect(user: string) {
  const out: { plugin: string; table: string; rows: any[] }[] = []
  for (const { plugin, table, rule } of allRules()) {
    if (rule.users !== "own") continue
    const { owners } = ruleColumns(rule)
    const rows = await pg!.admin(`select * from ${q(corner(plugin))}.${q(table)} where ${owners.map((o, i) => `${q(o)} = $1`).join(" or ")}`, [user])
    if (rows.length) out.push({ plugin, table, rows })
  }
  return out
}

async function userFiles(user: string) {
  const rows = await pg!.admin(`select * from ${SELF}.files where owner = $1 and not waiting order by at`, [user])
  const out = []
  for (const r of rows) out.push({ handle: r.handle, name: r.name, type: r.type, size: Number(r.size), at: new Date(r.at).toISOString(), plugin: r.plugin as string, data: (await store.get(`${r.plugin}/${r.handle}`)) ?? Buffer.alloc(0) })
  return out
}

/** Erase a user everywhere: each owned table as its rule says (delete, keep, or clear named columns), and their files. */
async function erase(user: string) {
  const out: { plugin: string; table: string; deleted: number; cleared: number; kept: number }[] = []
  for (const { plugin, table, rule } of allRules()) {
    if (rule.users !== "own") continue
    const { owners } = ruleColumns(rule)
    const T = `${q(corner(plugin))}.${q(table)}`
    const where = owners.map((o) => `${q(o)} = $1`).join(" or ")
    if (rule.onErase === "delete") {
      const n = (await pg!.admin(`delete from ${T} where ${where} returning 1`, [user])).length
      out.push({ plugin, table, deleted: n, cleared: 0, kept: 0 })
    } else if (rule.onErase && typeof rule.onErase === "object") {
      const n = (await pg!.admin(`update ${T} set ${rule.onErase.clear.map((col) => `${q(col)} = null`).join(", ")} where ${where} returning 1`, [user])).length
      out.push({ plugin, table, deleted: 0, cleared: n, kept: 0 })
    } else {
      const n = (await pg!.admin(`select 1 from ${T} where ${where}`, [user])).length
      out.push({ plugin, table, deleted: 0, cleared: 0, kept: n })
    }
  }
  for (const f of await pg!.admin(`delete from ${SELF}.files where owner = $1 returning plugin, handle`, [user])) await store.remove(`${f.plugin}/${f.handle}`)
  return out
}

function sqlFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
}

/**
 * Run each file of migrations/ (or seed/, in dev) once, in name order, as the plugin's own role. Migrations go through
 * node-pg-migrate (a standard runner for plain SQL files: its order check and its ledger, `pgmigrations` in the
 * plugin's own schema), inside one transaction as the plugin: every file of a start runs, or none does. Singular adds
 * what the runner does not have: every statement checked against the wall first, a file that changed after it ran
 * refused, and a second step that waits while a new version is only tried beside the running one.
 */
// A base migration whose comment was reworded after it ran: the old fingerprint still counts as the same file.
const REWORDED: Record<string, string> = { "agent/003-links.sql": "109b06fb3931577aab6894ac2a464e311a0fefd48ca1a846824c0183b3c62854" }
/** Whether a migration that ran with fingerprint `ran` is the same file as one with fingerprint `now`. */
export const sameMigration = (p: { name: string; from: string }, file: string, ran: string, now: string) =>
  ran === now || (p.from === "base" && REWORDED[`${p.name}/${file}`] === ran)

async function apply(p: PluginInfo, kind: "migrations" | "seed") {
  const dir = path.join(p.dir, kind)
  const done = new Map((await pg!.admin(`select file, sha from ${SELF}.applied where plugin = $1 and kind = $2`, [p.name, kind])).map((r) => [r.file, r.sha]))
  const todo: { file: string; text: string; sha: string; statements: string[] }[] = []
  for (const f of sqlFiles(dir)) {
    const text = fs.readFileSync(path.join(dir, f), "utf8")
    // A version being tried beside the running one (the updater's candidate) adds only: a second step, and every file
    // after it, waits until the new version has taken over.
    const sha = createHash("sha256").update(text).digest("hex")
    if (done.has(f)) {
      if (kind === "migrations" && !sameMigration(p, f, done.get(f)!, sha)) throw new Error(`migrations/${f} changed after it ran. A migration runs once: put the change in a new file after it.`)
      continue
    }
    if (kind === "migrations" && !/^\d+/.test(f)) throw new Error(`migrations/${f}: a migration's name starts with its number, like 002-${f}.`)
    let statements: string[]
    try {
      statements = split(text)
    } catch (e) {
      throw new Error(`${kind}/${f}: ${e instanceof SqlError ? e.message : e}`)
    }
    const changes = kind === "migrations" ? migrationChanges(statements) : []
    if (kind === "migrations" && deferChanges() && (SECOND_STEP.test(text) || changes.some(Boolean))) break
    for (const [i, st] of statements.entries()) {
      const why = refuse(st, kind === "migrations" && p.from !== "base" && !SECOND_STEP.test(text) ? "migration" : "query", changes[i])
      if (why) throw new Error(`${kind}/${f}: ${why}${hint(kind, why)}`)
    }
    todo.push({ file: f, text, sha, statements })
  }
  if (!todo.length) return
  const role = corner(p.name)
  if (kind === "seed") {
    for (const t of todo) {
      try {
        await pg!.asRole(role, async (q) => {
          for (const st of t.statements) await q(st)
        }, undefined, STATEMENT_MS * 20)
      } catch (e: any) {
        throw new Error(`seed/${t.file} did not run: ${e?.message ?? e}`)
      }
      await pg!.admin(`insert into ${SELF}.applied (plugin, file, kind, sha) values ($1, $2, $3, $4)`, [p.name, t.file, kind, t.sha])
    }
    return
  }
  const { runner } = await import("node-pg-migrate")
  const body = new Set<number>()
  let at: string | undefined
  try {
    await pg!.asRole(
      role,
      async (q) => {
        // The ledger: carried over from Singular's own record for files that ran before the runner did.
        await q(`create table if not exists "${role}".pgmigrations (id serial primary key, name varchar(255) not null, run_on timestamp not null)`)
        const listed = new Set((await q(`select name from "${role}".pgmigrations`)).map((r) => r.name))
        for (const f of done.keys()) {
          const name = f.replace(/\.sql$/, "")
          if (!listed.has(name)) await q(`insert into "${role}".pgmigrations (name, run_on) values ($1, now())`, [name])
        }
        // The runner's transaction steps become savepoints inside this one; a file runs statement by statement.
        let n = 0
        const client = {
          query: async (text: any, values?: unknown[]) => {
            const sql = typeof text === "string" ? text : text.text
            const word = sql.trim().replace(/;$/, "").toUpperCase()
            if (word === "BEGIN") return (await q(`savepoint m${++n}`), { rows: [], rowCount: 0 })
            // Between a file's BEGIN and its line in the ledger: the file itself, run as the statements checked above.
            const t = n > 0 && !body.has(n) ? todo[n - 1] : undefined
            if (t && !/^INSERT INTO "[^"]+"\."pgmigrations"/i.test(sql.trim())) {
              body.add(n)
              at = t.file
              for (const st of t.statements) await q(st)
              return { rows: [], rowCount: 0 }
            }
            const mark = /^INSERT INTO "[^"]+"\."pgmigrations" \(name, run_on\) VALUES \('([^']*)'/i.exec(sql.trim())
            if (mark && mark[1] !== t?.file.replace(/\.sql$/, "") && mark[1] !== todo[n - 1]?.file.replace(/\.sql$/, "")) throw new Error(`the runner ran ${mark[1]} where ${todo[n - 1]?.file} was next`)
            if (word === "COMMIT") return (await q(`release savepoint m${n}`), { rows: [], rowCount: 0 })
            if (word === "ROLLBACK") return (await q(`rollback to savepoint m${n}`), { rows: [], rowCount: 0 })
            // The search path is the plugin's own already, for this transaction only.
            if (/^SET search_path/i.test(sql)) return { rows: [], rowCount: 0 }
            const rows = await q(sql, (typeof text === "object" ? text.values : values) as unknown[])
            return { rows, rowCount: rows.length }
          },
        }
        await runner({
          dbClient: client as any,
          dir,
          direction: "up",
          migrationsTable: "pgmigrations",
          migrationsSchema: role,
          schema: role,
          checkOrder: true,
          noLock: true,
          count: todo.length,
          ignorePattern: "(?!.*\\.sql$).*",
          log: () => {},
        } as any)
      },
      undefined,
      STATEMENT_MS * 20,
    )
  } catch (e: any) {
    const msg = String(e?.message ?? e).replace(/^Not run migration (\S+) is preceding already run migration (\S+)$/, "migrations/$1.sql is new but comes before $2.sql, which already ran: give it a number after the last one")
    throw new Error(at ? `migrations/${at} did not run: ${msg}` : msg)
  }
  for (const t of todo) await pg!.admin(`insert into ${SELF}.applied (plugin, file, kind, sha) values ($1, $2, $3, $4)`, [p.name, t.file, kind, t.sha])
}

/** For `singular check`: every statement of every migration and seed file, against the wall's rules. */
function checkSql(p: PluginInfo): string[] {
  const out: string[] = []
  for (const kind of ["migrations", "seed"] as const) {
    const dir = path.join(p.dir, kind)
    for (const f of sqlFiles(dir)) {
      const text = fs.readFileSync(path.join(dir, f), "utf8")
      let statements: string[]
      try {
        statements = split(text)
      } catch (e) {
        out.push(`${kind}/${f}: ${e instanceof SqlError ? e.message : e}`)
        continue
      }
      const changes = kind === "migrations" && p.from !== "base" && !SECOND_STEP.test(text) ? migrationChanges(statements) : []
      for (const [i, s] of statements.entries()) {
        const why = refuse(s, changes.length ? "migration" : "query", changes[i])
        if (why) out.push(`${kind}/${f}: ${why}${hint(kind, why)}`)
      }
    }
  }
  return out
}

const deferChanges = () => !process.env.SINGULAR_APPLY_SECOND_STEP && !!(process.env.SINGULAR_CANDIDATE || process.env.SINGULAR_DEFER_MIGRATIONS)

function hint(kind: string, why: string) {
  return kind === "migrations" && why.startsWith("Table changes only ever add") ? ` To change existing data or constraints later, put it in its own file that starts with "-- second step".` : ""
}

function one(sql: string): string {
  let statements: string[]
  try {
    statements = split(sql)
  } catch (e) {
    throw new Refusal("failed", e instanceof SqlError ? e.message : String(e))
  }
  if (statements.length !== 1) throw new Refusal("failed", `Send one SQL statement at a time (this had ${statements.length}).`)
  const why = refuse(statements[0]!, "query")
  if (why) throw new Refusal("failed", why)
  return statements[0]!
}

/**
 * Who a call is for, as the row rules read it: the role it runs as, and the settings set before the switch. A user's
 * call runs as the plugin's users role with the ids they may act for and their groups; a member's as the plugin's own
 * role with who they are; plugin code outside a call as the plugin's own role.
 */
async function forCaller(p: string, call: Caller): Promise<{ role: string; settings: Settings }> {
  const person = call?.person
  if (person?.kind === "user" && call?.via !== "public") {
    const scope = (await needOf<ScopeApi>("users-scope")?.scope(person.id)) ?? { ids: [person.id], groups: [] }
    return { role: usersRole(p), settings: { "singular.kind": "user", "singular.person": person.id, "singular.users": scope.ids.join(","), "singular.groups": scope.groups.join(",") } }
  }
  // A station acts as itself: like a member who is no admin and owns nothing, in its one place.
  if (person?.kind === "device" && call?.via !== "public") {
    const place = await needOf<{ placeOf: (id: string) => Promise<string | null> }>("devices")?.placeOf(person.id)
    return { role: corner(p), settings: { "singular.kind": "member", "singular.person": person.id, "singular.admin": "no", "singular.places": place ?? "" } }
  }
  if (person && (person.kind ?? "member") === "member" && call?.via !== "public")
    return { role: corner(p), settings: { "singular.kind": "member", "singular.person": person.id, "singular.admin": person.role === "Owner" || person.role === "Admin" ? "yes" : "no", "singular.places": ((await needOf<PlacesApi>("places")?.of(person.id)) ?? []).join(",") } }
  return { role: corner(p), settings: { "singular.kind": "plugin" } }
}

function handle(p: string, call?: Caller): Db {
  const query = async (q: Q, sql: string, params?: unknown[]) => q(one(sql), params)
  let who: Promise<{ role: string; settings: Settings }> | undefined
  const run = async <T>(fn: (q: Q) => Promise<T>) => {
    const w = await (who ??= forCaller(p, call))
    return pg!.asRole(w.role, fn, w.settings)
  }
  // The plugin's own rights, for one statement: no row rule of a user, no members rule.
  const outside = async <T>(fn: (q: Q) => Promise<T>) => pg!.asRole(corner(p), fn, { "singular.kind": "plugin" })
  const own = (q: Q, w: { role: string; settings: Settings }): Pick<Db, "query" | "one"> => {
    const step = async (sql: string, params?: unknown[]) => {
      // Inside a transaction: the plugin's own role and rights for this one statement, then back to the caller's.
      await q("reset role")
      await q("set local singular.kind = 'plugin'")
      await q(`set local role "${corner(p)}"`)
      try {
        return await query(q, sql, params)
      } finally {
        await q("reset role")
        await q(`set local singular.kind = ${literal(w.settings["singular.kind"] ?? "plugin")}`)
        await q(`set local role "${w.role}"`)
      }
    }
    return { query: step as any, one: async (sql, params) => (await step(sql, params))[0] }
  }
  return {
    query: (sql, params) => run((q) => query(q, sql, params)),
    one: async (sql, params) => (await run((q) => query(q, sql, params)))[0],
    tx: async (fn) => {
      const w = await (who ??= forCaller(p, call))
      return pg!.asRole(
        w.role,
        (q) => {
          const tx: TxDb = {
            query: (sql, params) => query(q, sql, params) as any,
            one: async (sql, params) => (await query(q, sql, params))[0],
            asPlugin: own(q, w),
          }
          return fn(tx)
        },
        w.settings,
      )
    },
    asPlugin: {
      query: (sql, params) => outside((q) => query(q, sql, params)),
      one: async (sql, params) => (await outside((q) => query(q, sql, params)))[0],
    },
  }
}

const HANDLE = /^f_[A-Za-z0-9_-]{24}$/

/**
 * A plugin's files. A file a user saved belongs to that user: in a user's call only their own files (and those of
 * whoever they act for) are found; the team's calls find every file of the plugin.
 */
function files(p: string, call?: Caller): Files {
  const row = (r: any): FileInfo => ({ handle: r.handle, name: r.name, type: r.type, size: Number(r.size), at: new Date(r.at).toISOString() })
  const user = call?.person.kind === "user" && call.via !== "public" ? call.person.id : undefined
  let ids: Promise<string[]> | undefined
  const mine = () => (ids ??= user ? (needOf<ScopeApi>("users-scope")?.scope(user).then((s) => s.ids) ?? Promise.resolve([user])) : Promise.resolve([]))
  const found = async (h: string, waiting = false) => {
    if (typeof h !== "string" || !HANDLE.test(h)) return undefined
    const [r] = user
      ? await pg!.admin(`select * from ${SELF}.files where handle = $1 and plugin = $2 and waiting = $4 and owner = any($3::text[])`, [h, p, await mine(), waiting])
      : await pg!.admin(`select * from ${SELF}.files where handle = $1 and plugin = $2 and waiting = $3`, [h, p, waiting])
    return r
  }
  const info = async (h: string) => {
    const r = await found(h)
    return r ? row(r) : undefined
  }
  const key = (h: string) => `${p}/${h}`
  return {
    async save(data, opts = {}) {
      const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data)
      const h = "f_" + randomBytes(18).toString("base64url")
      const name = (opts.name ?? h).slice(0, 255)
      const type = opts.type ?? (typeof data === "string" ? "text/plain; charset=utf-8" : "application/octet-stream")
      await store.put(key(h), bytes, type)
      const [r] = await pg!.admin(`insert into ${SELF}.files (handle, plugin, name, type, size, owner) values ($1, $2, $3, $4, $5, $6) returning *`, [h, p, name, type, bytes.length, user ?? null])
      return row(r)
    },
    info,
    async read(h) {
      const i = await info(h)
      if (!i) return undefined
      const data = await store.get(key(i.handle))
      return data ? { ...i, data } : undefined
    },
    async remove(h) {
      const i = await info(h)
      if (!i) return false
      await pg!.admin(`delete from ${SELF}.files where handle = $1 and plugin = $2`, [h, p])
      await store.remove(key(i.handle))
      return true
    },
    async list() {
      if (user) return (await pg!.admin(`select * from ${SELF}.files where plugin = $1 and not waiting and owner = any($2::text[]) order by at, handle`, [p, await mine()])).map(row)
      return (await pg!.admin(`select * from ${SELF}.files where plugin = $1 and not waiting order by at, handle`, [p])).map(row)
    },
    async link(h, opts = {}) {
      const i = await info(h)
      if (!i) return undefined
      const seconds = Math.min(Math.max(Math.floor(opts.seconds ?? 300), 10), 7 * 24 * 3600)
      return (await store.downloadUrl(key(i.handle), i.name, i.type, seconds)) ?? `${addressOf()}/_files/${await signLink({ k: key(i.handle), e: Date.now() + seconds * 1000, n: i.name, t: i.type })}`
    },
    async uploadLink(opts = {}) {
      const h = "f_" + randomBytes(18).toString("base64url")
      const name = String(opts.name ?? h).slice(0, 255)
      const type = String(opts.type ?? "application/octet-stream")
      if (!/^[\w.+-]+\/[\w.+-]+$/.test(type)) throw new Refusal("bad_input", `"${type}" is not a file type, like "image/png".`)
      const max = Math.min(Math.max(Math.floor(opts.maxBytes ?? UPLOAD_MAX), 1), UPLOAD_MAX)
      const seconds = Math.min(Math.max(Math.floor(opts.seconds ?? 600), 10), 24 * 3600)
      await pg!.admin(`insert into ${SELF}.files (handle, plugin, name, type, size, owner, waiting, max) values ($1, $2, $3, $4, 0, $5, true, $6)`, [h, p, name, type, user ?? null, max])
      const url = (await store.uploadUrl(key(h), type, seconds)) ?? `${addressOf()}/_files/up/${await signLink({ k: key(h), e: Date.now() + seconds * 1000, t: type, m: max })}`
      return { handle: h, url, method: "PUT" as const, headers: { "content-type": type } }
    },
    async done(h) {
      const r = await found(h, true)
      if (!r) {
        const kept = await info(h)
        if (kept) return kept
        throw new Refusal("bad_input", `There is no file "${h}" waiting: make one with uploadLink first.`)
      }
      const got = await store.head(key(h))
      if (!got) throw new Refusal("bad_input", "The file has not arrived yet: send it to the upload address first.")
      if (r.max !== null && got.size > Number(r.max)) {
        await store.remove(key(h))
        await pg!.admin(`delete from ${SELF}.files where handle = $1 and plugin = $2`, [h, p])
        throw new Refusal("bad_input", `The file is ${got.size} bytes, more than the ${r.max} this upload allows. It is not kept.`)
      }
      const [k] = await pg!.admin(`update ${SELF}.files set waiting = false, size = $3, at = now() where handle = $1 and plugin = $2 returning *`, [h, p, got.size])
      return row(k)
    },
  }
}

// ---------- signed addresses for files on the disk ----------

type LinkBody = { k: string; e: number; n?: string; t?: string; m?: number }

/** The key that signs file addresses on the disk, made the first time one is needed (in the vault when there is one). */
let linkKey: Promise<boolean> | undefined
const withLinkKey = () => (linkKey ??= small.make("files:links", "key").catch((e) => {
  linkKey = undefined
  throw e
}))

async function signLink(b: LinkBody): Promise<string> {
  await withLinkKey()
  const body = Buffer.from(JSON.stringify(b)).toString("base64url")
  const mac = await small.mac("files:links", Buffer.from(body))
  return `${body}.${mac!.toString("base64url")}`
}

async function readLink(token: string): Promise<LinkBody | undefined> {
  const [body, given] = token.split(".")
  if (!body || !given) return undefined
  await withLinkKey()
  const want = await small.mac("files:links", Buffer.from(body))
  const got = Buffer.from(given, "base64url")
  if (!want || want.length !== got.length || !(await import("node:crypto")).timingSafeEqual(want, got)) return undefined
  try {
    const b = JSON.parse(Buffer.from(body, "base64url").toString()) as LinkBody
    return typeof b.k === "string" && typeof b.e === "number" && b.e > Date.now() ? b : undefined
  } catch {
    return undefined
  }
}

async function fileRoute(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL): Promise<boolean> {
  const plain = (status: number, text: string) => {
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
    res.end(text)
    return true
  }
  const up = url.pathname.startsWith("/_files/up/")
  const b = await readLink(url.pathname.slice(up ? 11 : 8))
  if (!b) return plain(403, "This file address is not right, or it has ended.")
  if (up) {
    if (req.method === "OPTIONS") return plain(204, "")
    if (req.method !== "PUT" || b.m === undefined) return plain(405, "Send the file with PUT.")
    if (String(req.headers["content-type"] ?? "") !== b.t) return plain(403, `This address takes a file of the type ${b.t}.`)
    const max = b.m
    if (Number(req.headers["content-length"]) > max) {
      req.resume()
      return plain(413, `The file is larger than the ${max} bytes this address takes.`)
    }
    const temp = fs.mkdtempSync(path.join(path.dirname(filesDir), ".upload-"))
    const at = path.join(temp, "file")
    try {
      const file = await fs.promises.open(at, "wx", 0o600)
      try {
        let size = 0
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          size += (chunk as Buffer).length
          if (size > max) {
            req.resume()
            return plain(413, `The file is larger than the ${max} bytes this address takes.`)
          }
          await file.writeFile(chunk as Buffer)
        }
      } finally {
        await file.close()
      }
      await store.putFile(b.k, at, b.t)
    } finally {
      fs.rmSync(temp, { recursive: true, force: true })
    }
    return plain(200, "Received.")
  }
  if (req.method !== "GET" && req.method !== "HEAD") return plain(405, "Fetch the file with GET.")
  const head = await store.head(b.k)
  if (!head) return plain(404, "That file is not here any more.")
  // One byte range (bytes=a-b, a-, -n), so a player can seek in a video or a sound; several ranges get the whole file.
  const asked = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? "").trim())
  let range: { start: number; end: number } | undefined
  if (asked && (asked[1] || asked[2])) {
    const start = asked[1] ? Number(asked[1]) : Math.max(0, head.size - Number(asked[2]))
    const end = asked[1] && asked[2] ? Math.min(Number(asked[2]), head.size - 1) : head.size - 1
    if (start >= head.size || start > end) {
      res.writeHead(416, { "content-range": `bytes */${head.size}`, "cache-control": "no-store" })
      res.end()
      return true
    }
    range = { start, end }
  }
  const data = await store.open(b.k, range)
  if (!data) return plain(404, "That file is not here any more.")
  const common = { "content-type": b.t ?? "application/octet-stream", "accept-ranges": "bytes", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(b.n ?? "file")}`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" }
  if (range) res.writeHead(206, { ...common, "content-length": String(range.end - range.start + 1), "content-range": `bytes ${range.start}-${range.end}/${head.size}` })
  else res.writeHead(200, { ...common, "content-length": String(data.size) })
  if (req.method === "HEAD") {
    data.stream.destroy()
    res.end()
  } else await pipeline(data.stream, res)
  return true
}

/** Files a restored backup put back in the data folder, moved to object storage (and out of the folder). */
async function moveToStore(log: (l: string) => void) {
  if (!fs.existsSync(filesDir)) return
  let n = 0
  for (const plugin of fs.readdirSync(filesDir)) {
    const d = path.join(filesDir, plugin)
    if (!fs.statSync(d).isDirectory()) continue
    for (const h of fs.readdirSync(d)) {
      if (!HANDLE.test(h)) continue
      const [r] = await pg!.admin(`select type from ${SELF}.files where plugin = $1 and handle = $2`, [plugin, h])
      await store.putFile(`${plugin}/${h}`, path.join(d, h), r?.type)
      fs.rmSync(path.join(d, h))
      n++
    }
  }
  if (n) log(`moved ${n} file${n === 1 ? "" : "s"} from the data folder to ${store.where()}`)
}

export type { PluginCtx }
