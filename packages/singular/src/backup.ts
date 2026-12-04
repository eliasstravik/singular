// A backup: one file holding the database and the files, locked with a passphrase the owner chose at deploy, in two
// standard formats anyone can open without Singular: a plain tar (meta.json, the database, every file under files/),
// locked with age (age-encryption.org) using the passphrase. `age -d backup > backup.tar && tar -xf backup.tar`.
import fs from "node:fs"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { Decrypter, Encrypter } from "age-encryption"
import * as tar from "tar"
import { brand } from "./brand.ts"
import { webBytes } from "./byte-stream.ts"

/** The first line of an age file. */
const AGE = Buffer.from("age-encryption.org/v1\n")
export type Meta = {
  /** The business's name, as in the config. */
  name: string
  /** The framework version that made it. */
  version: string
  at: string
  /** "server": the database is a pg_dump file; "embedded": the embedded database's own folder. */
  kind: "embedded" | "server"
  /** The plugins' database roles, made first on restore so their tables keep their owners. */
  roles: string[]
  files: number
}

export class BackupError extends Error {}

/** The database's name inside the tar: a pg_dump file, or the embedded database's own folder packed. */
const dbName = (kind: Meta["kind"]) => (kind === "server" ? "database.dump" : "database.tar.gz")

/** Write the plain tar: meta.json, the database, then every file under filesDir as files/<path>. */
export async function pack(out: string, meta: Omit<Meta, "files">, db: string, filesDir: string): Promise<Meta> {
  const list = walk(filesDir)
  const full: Meta = { ...meta, files: list.length }
  // A folder to tar from: meta.json and the database written there, files/ a link to the files where they are.
  const stage = fs.mkdtempSync(path.join(path.dirname(out), ".pack-"))
  try {
    fs.writeFileSync(path.join(stage, "meta.json"), JSON.stringify(full, null, 2) + "\n", { mode: 0o600 })
    fs.symlinkSync(path.resolve(db), path.join(stage, dbName(meta.kind)))
    const names = ["meta.json", dbName(meta.kind)]
    if (list.length) {
      fs.symlinkSync(path.resolve(filesDir), path.join(stage, "files"))
      names.push(...list.map((f) => "files/" + f.split(path.sep).join("/")))
    }
    await tar.create({ file: out, cwd: stage, portable: true, follow: true, noDirRecurse: true, mode: 0o600 } as any, names)
    fs.chmodSync(out, 0o600)
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
  return full
}

/** Check the entire archive; optionally extract its database and files to disk. */
export async function unpack(file: string, out: { database?: string; files?: string } = {}): Promise<{ meta: Meta; databaseBytes: number }> {
  let metadata = ""
  const databases = new Map<string, number>()
  const bad = (e: any) => new BackupError(/TAR_BAD_ARCHIVE|unexpected EOF|TAR_ABORT|zlib|end of file/i.test(String(e?.tarCode ?? "") + String(e?.code ?? "") + String(e?.message ?? "")) ? "The backup ends too early: it is cut off or damaged." : `The backup does not read: ${e?.message ?? e}`)
  let seenMeta = false
  let invalid: string | undefined
  await tar.list({
    file, strict: true,
    async onEntry(e) {
      const name = e.path.replace(/^\.\//, "")
      const regular = e.type === "File" || e.type === "OldFile"
      if ((!regular && e.type !== "Directory") || name.startsWith("/") || name.includes("\\") || name.split("/").includes("..")) {
        invalid ??= name
        return
      }
      if (name === "meta.json") {
        if (seenMeta || !regular || e.size > 128 * 1024) invalid ??= name
        else {
          seenMeta = true
          metadata = await e.text()
        }
      } else if (name === dbName("server") || name === dbName("embedded")) {
        if (!regular || databases.has(name)) invalid ??= name
        else databases.set(name, e.size)
      } else if (!/^files(?:\/|$)/.test(name)) {
        invalid ??= name
      }
    },
  }).catch((e) => { throw bad(e) })
  if (invalid) throw new BackupError(`The backup has an invalid entry: ${invalid}`)
  let meta: Meta
  try {
    meta = JSON.parse(metadata)
    if (!meta || !["server", "embedded"].includes(meta.kind) || !Array.isArray(meta.roles)) throw new Error()
  } catch {
    throw new BackupError("The backup is missing its description or it is damaged.")
  }
  const database = dbName(meta.kind)
  const databaseBytes = databases.get(database)
  if (!databaseBytes || databases.size !== 1) throw new BackupError("The backup is missing its database.")
  if (out.database || out.files) {
    const at = fs.mkdtempSync(path.join(path.dirname(out.database ?? out.files!), ".unpack-"))
    try {
      await tar.extract({
        file, cwd: at, strict: true,
        filter: (p) => {
          const name = p.replace(/^\.\//, "")
          return !!((out.database && name === database) || (out.files && /^files(?:\/|$)/.test(name)))
        },
      }).catch((e) => { throw bad(e) })
      if (out.database) fs.renameSync(path.join(at, database), out.database)
      if (out.files) {
        fs.rmSync(out.files, { recursive: true, force: true })
        if (fs.existsSync(path.join(at, "files"))) fs.renameSync(path.join(at, "files"), out.files)
        else fs.mkdirSync(out.files, { recursive: true })
      }
    } finally {
      fs.rmSync(at, { recursive: true, force: true })
    }
  }
  return { meta, databaseBytes }
}

/** How hard the passphrase is to guess at: age's own default (2^18), lower only in tests. */
const WORK = Number(process.env.SINGULAR_BACKUP_WORK ?? 18)

/** Lock a plain archive with the passphrase: an age file, as the age program writes it. */
export async function seal(plain: string | Readable, out: string, passphrase: string, tmp = out + ".part") {
  if (!passphrase) throw new BackupError("There is no backup passphrase.")
  const e = new Encrypter()
  e.setPassphrase(passphrase)
  e.setScryptWorkFactor(WORK)
  const source = typeof plain === "string" ? fs.createReadStream(plain) : plain
  try {
    const locked = await e.encrypt(webBytes(source))
    await pipeline(Readable.fromWeb(locked as any), fs.createWriteStream(tmp, { mode: 0o600 }))
    fs.renameSync(tmp, out)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  } finally {
    if (typeof plain === "string") source.destroy()
  }
}

/** Unlock a backup into a plain archive. A wrong passphrase, or a changed file, says so and writes nothing. */
export async function open(sealed: string, out: string, passphrase: string) {
  const head = Buffer.alloc(AGE.length)
  const fd = fs.openSync(sealed, "r")
  fs.readSync(fd, head, 0, head.length, 0)
  fs.closeSync(fd)
  if (!head.subarray(0, AGE.length).equals(AGE)) throw new BackupError(`This is not a backup made by ${brand.name}.`)
  const d = new Decrypter()
  d.addPassphrase(passphrase)
  const tmp = out + ".part"
  const source = fs.createReadStream(sealed)
  try {
    const plain = await d.decrypt(webBytes(source))
    await pipeline(Readable.fromWeb(plain as any), fs.createWriteStream(tmp, { mode: 0o600 }))
  } catch {
    fs.rmSync(tmp, { force: true })
    throw new BackupError("The passphrase is wrong, or the backup file was changed.")
  } finally {
    source.destroy()
  }
  fs.renameSync(tmp, out)
}

/** Put an unpacked database back: the embedded one's folder, or pg_restore into the server, roles first. */
export async function restoreDb(meta: Meta, db: string, where: { dataDir: string; databaseUrl?: string }) {
  if (where.databaseUrl) {
    if (meta.kind !== "server") throw new BackupError("This backup is of a dev copy's database. Dev data never moves to the real one.")
    const { default: pgLib } = await import("pg")
    const c = new pgLib.Client({ connectionString: where.databaseUrl })
    await c.connect()
    try {
      for (const r of meta.roles) {
        if (!/^plugin_[a-z0-9_]+$/.test(r)) continue
        await c.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${r}') then create role "${r}" nologin noinherit; end if; end $$`)
      }
    } finally {
      await c.end()
    }
    // Into a new database beside the running one, then swapped in by name: a restore that fails half way leaves the
    // running database as it was, and nothing of what is there now can trip the restore (a table it does not know).
    const main = new URL(where.databaseUrl)
    const mainName = decodeURIComponent(main.pathname.slice(1)) || "postgres"
    const stamp = `${process.pid}_${Date.now()}`
    const fresh = `singular_restore_${stamp}`
    const old = `singular_before_${stamp}`
    const quoted = `"${mainName.replaceAll('"', '""')}"`
    const maint = new URL(where.databaseUrl)
    maint.pathname = "/postgres"
    const admin = new pgLib.Client({ connectionString: maint.toString() })
    await admin.connect()
    try {
      await admin.query(`create database "${fresh}"`)
      const into = new URL(where.databaseUrl)
      into.pathname = `/${fresh}`
      try {
        await run("pg_restore", ["--exit-on-error", "--single-transaction", "--dbname", into.toString(), db])
        await admin.query(`do $$ begin execute format('revoke temporary on database %I from public', '${fresh}'); end $$`)
      } catch (e) {
        await admin.query(`drop database if exists "${fresh}" with (force)`).catch(() => {})
        throw e
      }
      // The swap: nobody may stay connected to the old one (the app is stopped for a restore).
      await admin.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()", [mainName])
      await admin.query(`begin; alter database ${quoted} rename to "${old}"; alter database "${fresh}" rename to ${quoted}; commit`).catch(async (e) => {
        await admin.query("rollback").catch(() => {})
        await admin.query(`drop database if exists "${fresh}" with (force)`).catch(() => {})
        throw e
      })
      await admin.query(`drop database "${old}" with (force)`)
    } finally {
        await admin.end()
    }
    return
  }
  if (meta.kind !== "embedded") throw new BackupError("This backup is of a real one's database; restore it where the real one runs.")
  const dir = path.join(where.dataDir, "db")
  const stage = fs.mkdtempSync(path.join(where.dataDir, ".restore-embedded-"))
  try {
    await extractEmbedded(db, stage)
    const { PGlite } = await import("@electric-sql/pglite")
    const pg = new PGlite(stage)
    await pg.waitReady
    await pg.close()
    fs.rmSync(dir, { recursive: true, force: true })
    fs.renameSync(stage, dir)
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

/**
 * The restore check's last step: the database put back into a scratch database beside the real one (a new database on
 * the server, or a new embedded one in a temp folder), its tables counted, then thrown away. Nothing real is touched.
 */
export async function restoreScratch(meta: Meta, db: string, where: { dataDir: string; databaseUrl?: string }): Promise<{ tables: number }> {
  if (meta.kind === "server") {
    if (!where.databaseUrl) throw new BackupError("This backup is of a real one's database: the check runs where the real one runs.")
    const { default: pgLib } = await import("pg")
    const name = `singular_check_${process.pid}_${Date.now()}`
    const admin = new pgLib.Client({ connectionString: where.databaseUrl })
    await admin.connect()
    try {
      await admin.query(`create database "${name}"`)
      const u = new URL(where.databaseUrl)
      u.pathname = `/${name}`
      await run("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error", "--dbname", u.toString(), db])
      const c = new pgLib.Client({ connectionString: u.toString() })
      await c.connect()
      try {
        return { tables: (await c.query("select count(*)::int as n from pg_tables where schemaname not in ('pg_catalog', 'information_schema')")).rows[0].n }
      } finally {
        await c.end()
      }
    } finally {
      await admin.query(`drop database if exists "${name}" with (force)`).catch(() => {})
      await admin.end()
    }
  }
  const dir = fs.mkdtempSync(path.join(where.dataDir, ".singular-check-"))
  try {
    const { PGlite } = await import("@electric-sql/pglite")
    await extractEmbedded(db, dir)
    const pg = new PGlite(dir)
    await pg.waitReady
    try {
      return { tables: ((await pg.query<{ n: number }>("select count(*)::int as n from pg_tables where schemaname not in ('pg_catalog', 'information_schema')")).rows[0]!.n) }
    } finally {
      await pg.close()
    }
  } catch (e: any) {
    throw e instanceof BackupError ? e : new BackupError(`The database does not restore: ${e?.message ?? e}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** PGlite's dump is a tar of its data directory. Extract directly into the next database's directory. */
async function extractEmbedded(file: string, dir: string) {
  let version = false
  await tar.extract({
    file, cwd: dir, strict: true,
    filter: (p, entry) => {
      // PGlite's own tar writer uses a leading slash for paths relative to its data directory.
      const name = p.replace(/^\/+/, "")
      if (!name) return false
      if (!["File", "OldFile", "Directory"].includes(entry.type) || name.includes("\\") || name.split("/").includes("..")) {
        throw new BackupError("The embedded database contains an invalid entry.")
      }
      if (name === "PG_VERSION" && entry.type === "File") version = true
      entry.path = name
      return true
    },
  })
  if (!version) throw new BackupError("The embedded database archive is incomplete.")
}

async function run(cmd: string, args: string[]): Promise<void> {
  const { spawn } = await import("node:child_process")
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] })
    let err = ""
    child.stderr.on("data", (b) => (err += b))
    child.on("error", (e) => reject(new BackupError(`${cmd} could not start: ${e.message}`)))
    child.on("close", (code) => (code === 0 ? resolve() : reject(new BackupError(`${cmd} failed: ${err.trim().split("\n").slice(-3).join(" ")}`))))
  })
}

/** Every file under a folder, relative, sorted. */
function walk(dir: string): string[] {
  const out: string[] = []
  const go = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? path.join(rel, e.name) : e.name
      if (e.isDirectory()) go(r)
      else if (e.isFile()) out.push(r)
    }
  }
  if (fs.existsSync(dir)) go("")
  return out.sort()
}

/** A backup file's name: the business, then the time, so they sort by age. One taken before an update says so. */
export function backupName(business: string, at = new Date(), beforeUpdate = false) {
  const slug = business.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || brand.command
  return `${slug}-${beforeUpdate ? `${BEFORE_UPDATE}-` : ""}${at.toISOString().replace(/[:.]/g, "-").replace(/-\d{3}Z$/, "Z")}.backup`
}

/** In the name of a backup taken just before an update: the one a roll back restores, kept longer. */
export const BEFORE_UPDATE = "before-update"
