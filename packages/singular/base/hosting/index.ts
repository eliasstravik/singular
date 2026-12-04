// Hosting: what the real one needs to keep running on its own. It runs the image it was built as and never fetches or
// builds code: a merge to main is the deploy (CI builds the next image; the machine's updater, or the host, starts it
// beside this one and switches only when it answers). It makes the nightly backup (locked by the vault) and the monthly
// restore check, checks daily for a newer base (an update is a pull request), keeps the business's time zone, tells
// owners what the updater did, and passes "Delete this Singular" to the updater.
import { isoDay, isoTime, serverText } from "../../src/i18n.ts"
import fs from "node:fs"
import path from "node:path"
import { withBackupStage } from "../../src/backup-stage.ts"
import { backupName, pack, restoreScratch, unpack } from "../../src/backup.ts"
import { brand } from "../../src/brand.ts"
import { readConfig } from "../../src/config.ts"
import { type Db, type Person, plugin, Refusal, type Schema } from "../../src/index.ts"
import { newerThan, newestOnline, versionOfSpec } from "../../src/registry.ts"
import { vaultClient } from "../../src/vault.ts"
import { alertOut } from "../../src/alert.ts"
import type { PeopleApi } from "../members/index.ts"
import type { StorageApi } from "../storage/index.ts"
import type { LanguageApi } from "../ui/index.ts"

const PKG = path.join(import.meta.dirname, "..", "..")
/** The nightly backup's hour, in the business's time zone. */
const NIGHTLY = 2
const DAY = 24 * 60 * 60 * 1000

/** What Hosting offers the other plugins' code, as need("hosting"). */
export type HostingApi = {
  /** What Settings, System shows about where it runs. */
  facts: () => Promise<Facts>
  /** Make a backup now. */
  backup: (by: string, beforeUpdate?: boolean) => Promise<{ file: string; folder: string; size: number }>
  /** The restore check (monthly, or now): the newest backup unlocked and read through by the vault, its database restored into a scratch one and thrown away. */
  checkBackup: (by: string) => Promise<{ ok: boolean; file?: string; from?: string; message: string }>
  timeZone: () => Promise<string>
  audit: () => Promise<{ restoreChecked: boolean; offsite: boolean }>
}

export type Facts = {
  timeZone: string
  backups?: string
  ready?: string
  /** Whether it can be deleted from the screen: the real one, deployed by deploy to a machine. */
  deletable: boolean
  /** On a host: how to delete it there, in words (the screen holds no key to the host). */
  deleteHow?: string
  /** The host it runs on, when it runs on one. */
  host?: string
  safe: boolean
}

const isAdmin = (p: Person) => p.role === "Owner" || p.role === "Admin"

export default plugin({
  start(ctx) {
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const people = () => ctx.need<PeopleApi>("people")
    const version = () => JSON.parse(fs.readFileSync(path.join(PKG, "package.json"), "utf8")).version as string
    const business = () => {
      try {
        return readConfig(ctx.root).name
      } catch {
        return brand.name
      }
    }
    const real = ctx.mode === "real"
    /** A candidate box started by the updater only proves it starts: it backs nothing up and runs no schedule. */
    const candidate = !!process.env.SINGULAR_CANDIDATE
    const control = path.join(ctx.dataDir, "control")
    const machineZone = () => process.env.SINGULAR_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"

    const settings = async () => {
      const r = await db().one("select time_zone, ready, checked_at from settings where id = 1")
      if (r) return r as { time_zone: string; ready: string | null; checked_at: string | null }
      await db().query("insert into settings (id, time_zone) values (1, $1) on conflict (id) do nothing", [machineZone()])
      return { time_zone: machineZone(), ready: null, checked_at: null }
    }
    const timeZone = async () => (await settings()).time_zone

    /**
     * The base's own work is a line in Activity: a backup, an update, a change that did not load. A failure is also an
     * error line in the log, a mail to every owner and admin, and a post to SINGULAR_ALERT_URL when it is set.
     */
    const tellOwners = async (titleId: string, bodyId: string, ok: boolean, values: Record<string, unknown> = {}) => {
      const language = ctx.need<LanguageApi>("language")
      const t = (await language?.format().catch(() => undefined))?.t ?? serverText
      const title = t(titleId)
      const body = t(bodyId, values)
      await ctx
        .need<{ write: (l: { title: string; detail: string; plugin?: string; ok?: boolean }) => Promise<void> }>("activity")
        ?.write({ title, detail: t(ok ? "server.hosting.systemFinished" : "server.hosting.systemFailed", { detail: body.split("\n")[0]!.slice(0, 300) }), plugin: "hosting", ok })
        .catch(() => {})
      if (ok || candidate) return
      ctx.log(`${title}: ${body.split("\n")[0]}`, "error")
      await alertOut({ title, detail: body, source: "hosting" })
      const mail = ctx.need<{ send: (to: string, m: { kind: "needed"; subject: string; text: string }) => Promise<unknown> }>("mail")
      const people = ctx.need<PeopleApi>("people")
      if (!mail || !people) return
      for (const person of await people.admins().catch(() => [])) {
        const to = await people.emailOf(person.id).catch(() => undefined)
        if (!to) continue
        const f = (await language?.format({ person }).catch(() => undefined))?.t ?? t
        await mail.send(to, {
          kind: "needed",
          subject: f("server.hosting.noticeSubject", { business: business(), title: f(titleId) }),
          text: f("server.hosting.noticeText", { detail: f(bodyId, values), address: ctx.address() }),
        }).catch(() => {})
      }
    }
    // ---------- backups ----------

    const checkBackup = async (by: string) => {
      const vault = vaultClient()
      if (!vault) throw new Refusal("failed", ctx.mode === "dev" ? "Dev has no backups: dev data never moves." : "There is no vault here to check a backup.")
      let tables = 0
      let files = 0
      let r: Awaited<ReturnType<typeof vault.check>> = { ok: false }
      try {
        await withBackupStage(ctx.dataDir, async (stage) => {
          const plain = path.join(stage, "archive")
          r = await vault.check(plain)
          if (!r.ok) return
          const database = path.join(stage, "database")
          const got = await unpack(plain, { database })
          tables = (await restoreScratch(got.meta, database, { dataDir: stage, databaseUrl: process.env.DATABASE_URL })).tables
          if (!tables) throw new Error("the restored database holds no tables")
          files = got.meta.files
        })
      } catch (e: any) {
        r = { ...r, ok: false, message: String(e?.message ?? e) }
      }
      await db().query("insert into backups (file, ok, why, by_whom) values ($1, $2, $3, 'restore-check')", [r.file ?? null, r.ok, r.ok ? `checked by ${by}` : (r.message ?? "").slice(0, 1000)])
      if (r.ok) {
        const values = { file: r.file, from: r.from, tables, files }
        await tellOwners("server.hosting.checkPassed", "server.hosting.checkResult", true, values)
        return { ok: true, file: r.file, from: r.from, message: serverText("server.hosting.checkResult", values) }
      }
      const bodyId = r.file ? "server.hosting.checkFailedFile" : r.message ? "server.hosting.noticeDetail" : "server.hosting.noBackup"
      const values = { file: r.file, detail: r.message }
      await tellOwners("server.hosting.checkFailed", bodyId, false, values)
      return { ok: false, file: r.file, message: serverText(bodyId, values) }
    }

    const backup = async (by: string, beforeUpdate = false) => {
      const vault = vaultClient()
      if (!vault) throw new Refusal("failed", ctx.mode === "dev" ? "Dev has no backups: dev data never moves. The real one backs up every night." : "There is no vault here to lock the backup.")
      const storage = ctx.need<StorageApi>("storage")
      if (!storage) throw new Refusal("failed", "Storage is not on: there is nothing to back up.")
      try {
        const kept = await withBackupStage(ctx.dataDir, async (stage) => {
          const plain = path.join(stage, "archive")
          const database = path.join(stage, "database")
          const name = backupName(business(), new Date(), beforeUpdate)
          const d = await storage.dump(database)
          const files = await storage.filesSnapshot(stage)
          await pack(plain, { name: business(), version: version(), at: new Date().toISOString(), kind: d.kind, roles: d.roles }, database, files)
          // Read it through before it is kept: a backup an update relies on must open, with its database in it.
          await unpack(plain)
          return await vault.keep(name, plain)
        })
        await db().query("insert into backups (file, size, ok, by_whom) values ($1, $2, true, $3)", [kept.file, kept.size, by])
        await tellOwners("server.hosting.backupFinished", kept.copied ? "server.hosting.backupCopied" : "server.hosting.backupResult", true, { size: size(kept.size), file: kept.file, offsite: kept.offsite })
        if (kept.offsiteProblem) await tellOwners("server.hosting.copyFailed", "server.hosting.copyFailure", false, { file: kept.file, offsite: kept.offsite, detail: kept.offsiteProblem })
        // The folder as the machine names it, not as the vault's box sees it.
        return { ...kept, folder: process.env.SINGULAR_BACKUPS || kept.folder }
      } catch (e: any) {
        const why = String(e?.message ?? e)
        await db().query("insert into backups (ok, why, by_whom) values (false, $1, $2)", [why.slice(0, 1000), by])
        await tellOwners("server.hosting.backupFailed", "server.hosting.noticeDetail", false, { detail: why })
        throw new Refusal("failed", serverText("server.hosting.backupFailure", { detail: why }))
      }
    }

    // ---------- updates ----------

    const checkUpdate = async () => {
      try {
        // The package registry (with NODE_AUTH_TOKEN only when the box has one, for a private mirror).
        const v = await newestOnline()
        const newer = newerThan(v, version()) ? v : null
        await settings()
        await db().query("update settings set ready = $1, checked_at = now() where id = 1", [newer])
      } catch (e: any) {
        await db().query("update settings set checked_at = now() where id = 1")
        ctx.log(`the update check could not reach the package registry: ${e?.message ?? e}`)
      }
    }

    /** What the updater on the machine answered: a new image switched to, or one refused. */
    const readResults = async () => {
      if (!fs.existsSync(control)) return
      for (const f of fs.readdirSync(control).filter((x) => x.startsWith("result-") && x.endsWith(".json"))) {
        const file = path.join(control, f)
        try {
          const r = JSON.parse(fs.readFileSync(file, "utf8"))
          if (r.kind === "update" && r.ok) {
            await tellOwners("server.hosting.updated", "server.hosting.updatedDetail", true, { image: r.image })
            if (r.why) await tellOwners("server.hosting.migrationsFailed", "server.hosting.noticeDetail", false, { detail: String(r.why) })
          }
          else if (r.kind === "update") await tellOwners("server.hosting.updateRefused", r.why ? "server.hosting.updateRefusedDetail" : "server.hosting.updateDidNotStart", false, { image: r.image, detail: r.why })
        } catch {}
        fs.rmSync(file, { force: true })
      }
    }

    // ---------- the minute ----------

    let timer: NodeJS.Timeout | undefined
    let lastBackupDay = ""
    const tick = async () => {
      try {
        await readResults()
        const tz = await timeZone()
        const now = new Date()
        const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map((p) => [p.type, p.value]))
        const day = `${parts.year}-${parts.month}-${parts.day}`
        // The scheduled backup runs everywhere: on a host, beside the host's own backups of its disks.
        if (Number(parts.hour) === NIGHTLY && lastBackupDay !== day && vaultClient() && !candidate) {
          lastBackupDay = day
          const done = await db().one("select 1 from backups where by_whom = 'nightly' and at > now() - interval '20 hours'")
          if (!done) await backup("nightly").catch(() => {})
          // Once a month, after a night's backup: can the newest one be put back?
          const checked = await db().one("select 1 from backups where by_whom = 'restore-check' and at > now() - interval '30 days'")
          const any = await db().one("select 1 from backups where ok and file is not null and by_whom <> 'restore-check'")
          if (!checked && any) await checkBackup("the monthly check").catch(() => {})
        }
        const s = await settings()
        if (!s.checked_at || Date.now() - new Date(s.checked_at).getTime() > DAY) await checkUpdate()
      } catch (e: any) {
        ctx.log(`its minute failed: ${e?.message ?? e}`)
      }
    }
    if (real && !candidate) {
      // Once a minute; the first a minute after it starts, so the plugins finish loading first.
      timer = setTimeout(function again() {
        void tick().finally(() => (timer = setTimeout(again, 60_000)))
      }, 60_000)
    }
    stopTimer = () => clearTimeout(timer)

    // ---------- what it offers ----------

    const facts = async (): Promise<Facts> => {
      // Settings, System opened: what the updater did since is told first.
      if (real) await readResults().catch(() => {})
      const s = await settings()
      let backups: string | undefined
      if (real) {
        const last = await db().one("select at, ok, why from backups where by_whom <> 'restore-check' order by at desc limit 1")
        const folder = process.env.SINGULAR_BACKUPS
        backups = vaultClient()
          ? `Nightly ${String(NIGHTLY).padStart(2, "0")}:00${folder ? ` to ${folder}` : ""} · ${last ? `last one ${last.ok ? "" : "failed "}${when(last.at, s.time_zone)}` : "none yet"} · database and files`
          : "None: there is no vault here"
      }
      return { timeZone: s.time_zone, ...(backups ? { backups } : {}), ...(s.ready ? { ready: s.ready } : {}), deletable: real && !!process.env.SINGULAR_PROJECT, safe: !!process.env.SINGULAR_SAFE }
    }
    ctx.provide("hosting", {
      facts, backup, checkBackup, timeZone,
      audit: async () => {
        const last = await db().one<{ ok: boolean }>("select ok from backups where by_whom = 'restore-check' and at > now() - interval '30 days' order by at desc limit 1")
        const vault = vaultClient()
        const listed = await vault?.list().catch(() => undefined)
        return { restoreChecked: last?.ok === true, offsite: !!listed?.offsite }
      },
    } satisfies HostingApi)

    // ---------- tools ----------

    const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({ type: "object", properties, required })
    const admin = (p: Person) => {
      if (!isAdmin(p)) throw new Refusal("not_allowed", "Only the owner and admins can do this.")
    }
    ctx.tool("set_time_zone", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      activity: (i: any) => `set the time zone to ${i.time_zone}`,
      about: "Change the business's time zone (owners and admins): schedules and the nightly backup use it. An IANA name, like Europe/Stockholm.",
      input: obj({ time_zone: { type: "string" } }),
      run: async (i: { time_zone: string }, c) => {
        admin(c.person)
        const tz = String(i.time_zone ?? "").trim()
        try {
          new Intl.DateTimeFormat("en", { timeZone: tz })
        } catch {
          throw new Refusal("bad_input", `"${tz}" is not a time zone. Use a name like Europe/Stockholm or America/New_York.`)
        }
        await settings()
        await db().query("update settings set time_zone = $1 where id = 1", [tz])
        return { timeZone: tz }
      },
    })
    ctx.tool("backup", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      activity: () => "made a backup",
      about: "Make a backup now (owners and admins): one file with the database and the files, locked with the backup passphrase, in the backup folder.",
      run: async (_i, c) => {
        admin(c.person)
        return backup(c.person.name)
      },
    })
    ctx.tool("delete", {
      roles: ["Owner"],
      does: "Delete",
      activity: () => "deleted this Singular",
      about: "Delete this Singular (owner only): stops and removes the real one and its data on this machine. The repo and old backups stay. Type the business's name to confirm.",
      input: obj({ name: { type: "string", description: "The business's name, typed out." } }),
      run: async (i: { name: string }, c) => {
        if (c.person.role !== "Owner") throw new Refusal("not_allowed", "Only the owner can delete this Singular.")
        if (!real || !process.env.SINGULAR_PROJECT) throw new Refusal("failed", "This copy was not made with deploy: there is nothing here to delete. Dev data is a folder in the repo.")
        if (String(i.name ?? "").trim() !== business()) throw new Refusal("bad_input", `Type the name exactly: ${business()}.`)
        fs.mkdirSync(control, { recursive: true })
        fs.writeFileSync(path.join(control, "delete.json"), JSON.stringify({ kind: "delete", by: c.person.name, at: new Date().toISOString() }) + "\n")
        return { deleting: true, message: `${business()} is being deleted from this machine at the updater's next run. The repo and old backups stay.` }
      },
    })
  },
  stop() {
    stopTimer?.()
  },
})

let stopTimer: (() => void) | undefined

function size(n: number) {
  return n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`
}

function when(at: string | Date, tz: string) {
  const d = new Date(at)
  const day = (x: Date) => isoDay(x, tz)
  const time = isoTime(d, tz)
  if (day(d) === day(new Date())) return `today ${time}`
  if (day(d) === day(new Date(Date.now() - DAY))) return `yesterday ${time}`
  return `${day(d)} ${time}`
}
