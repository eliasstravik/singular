// The commands for the real one, run on (or toward) the machine it runs on: backup, restore, owner-link, safe and
// update; and what its boxes run: start (Singular) and vault. Outside a box they find the deployed Singular through
// .singular/deployed.json and reach into its box; inside one (SINGULAR_DATA set) they ask the running Singular.
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { BackupError, restoreDb, unpack } from "./backup.ts"
import { withBackupStage } from "./backup-stage.ts"
import { brand } from "./brand.ts"
import { dc, type Deployed, readDeployed, runner, shq } from "./deploy.ts"
import { readLock, writeLock } from "./lock.ts"
import { version } from "./new.ts"
import { offsiteFromEnv } from "./offsite.ts"
import { startVault, vaultClient } from "./vault.ts"

const exec = promisify(execFile)

export const inBox = () => !!process.env.SINGULAR_DATA

export type MachineAnswer = { ok: boolean; message: string; [k: string]: unknown }

/** Run one of the command's own lines in the deployed Singular's box, and read its JSON answer. */
export async function inDeployed(d: Deployed, args: string[], input?: string): Promise<MachineAnswer> {
  const r = runner(d.where)
  const got = await r.sh(`${dc(d)} exec -T ${brand.command} ${brand.command} --json ${args.map(shq).join(" ")}`, input)
  try {
    return JSON.parse(got.out.trim().split("\n").pop()!)
  } catch {
    return { ok: false, message: `${r.label} did not answer: ${(got.err || got.out).trim().split("\n").slice(-3).join(" ") || "nothing"}` }
  }
}

export function notDeployed(root: string): MachineAnswer {
  return { ok: false, message: `There is no real one for ${path.basename(root)} yet: ${brand.command} deploy makes it. In dev you are the owner and there is nothing to back up.` }
}

/** singular backup. */
export async function backupCommand(root: string, opts: { check?: boolean; beforeUpdate?: boolean } = {}): Promise<MachineAnswer> {
  if (inBox()) return askRunning(root, opts.check ? "backup-check" : opts.beforeUpdate ? "backup-before-update" : "backup")
  const d = readDeployed(root)
  if (!d) return notDeployed(root)
  const args = opts.check ? ["backup", "--check"] : ["backup"]
  return inDeployed(d, args)
}

/** singular owner-link: a new one-time owner link. */
export async function ownerLinkCommand(root: string): Promise<MachineAnswer> {
  if (inBox()) return askRunning(root, "owner-link")
  const d = readDeployed(root)
  if (!d) return { ok: false, message: `In dev you are the owner without signing in: there is no owner link. The real one prints one at deploy.` }
  return inDeployed(d, ["owner-link"])
}

/**
 * singular revoke: wipe every stored sign-in from the vault, and say per account where to change its key at its
 * service. The real one when there is one; else the dev copy running on this computer.
 */
export async function revokeCommand(root: string, opts: { dryRun?: boolean } = {}): Promise<MachineAnswer> {
  if (inBox()) return askRunning(root, "revoke")
  const d = readDeployed(root)
  if (opts.dryRun) return { ok: true, message: `Would wipe every stored sign-in in the vault of ${d ? d.address : `the dev copy on this computer`}, and print where to change each key.`, accounts: [] }
  if (d) return inDeployed(d, ["revoke"])
  const { findRunning } = await import("./dev.ts")
  if (!findRunning(root)) return { ok: false, message: `There is no real one for ${path.basename(root)} and dev is not running: start ${brand.command} dev, then revoke.` }
  return askRunning(root, "revoke", "dev")
}

/** singular vault rotate: a new unlock key for the vault; every stored sign-in is locked again with it. */
export async function rotateCommand(root: string, opts: { dryRun?: boolean } = {}): Promise<MachineAnswer> {
  if (inBox()) return askRunning(root, "vault-rotate")
  const d = readDeployed(root)
  if (opts.dryRun) return { ok: true, message: `Would give the vault of ${d ? d.address : "the dev copy on this computer"} a new unlock key and lock every stored sign-in again with it.` }
  if (d) return inDeployed(d, ["vault", "rotate"])
  const { findRunning } = await import("./dev.ts")
  if (!findRunning(root)) return { ok: false, message: `There is no real one for ${path.basename(root)} and dev is not running: start ${brand.command} dev, then rotate.` }
  return askRunning(root, "vault-rotate", "dev")
}

/** singular audit on the real one: asked of it in its box (here, or on a machine you own over SSH). */
export async function auditDeployed(root: string): Promise<MachineAnswer | undefined> {
  if (inBox()) return askRunning(root, "audit")
  const d = readDeployed(root)
  if (!d) return undefined
  return inDeployed(d, ["audit"])
}

type Revoked = { title: string; where: string; forWhom: string }

async function askRunning(root: string, machine: "backup" | "backup-before-update" | "backup-check" | "owner-link" | "revoke" | "audit" | "vault-rotate", where = "box"): Promise<MachineAnswer> {
  const { findRunning } = await import("./dev.ts")
  const running = findRunning(root)
  if (!running) return { ok: false, message: where === "dev" ? `${brand.name} is not running in dev for this repo.` : `${brand.name} is not running in this box.` }
  let a: any
  try {
    const r = await fetch(`http://127.0.0.1:${running.port}/_${brand.command}/call`, { method: "POST", headers: { "x-key": running.key, "content-type": "application/json" }, body: JSON.stringify({ machine }) })
    a = await r.json()
  } catch (e: any) {
    return { ok: false, message: `${brand.name}${where === "dev" ? " in dev" : ""} did not answer: ${e?.cause?.code ?? e?.message ?? e}. Is it still starting?` }
  }
  if (!a.ok) return { ok: false, message: a.message ?? "It did not work." }
  if (machine === "audit") return { ok: true, message: "audit", ...a.result }
  if (machine === "revoke") {
    const list = a.result as Revoked[]
    return { ok: true, message: list.length ? `Every stored sign-in is wiped: ${list.length} ${list.length === 1 ? "account reads" : "accounts read"} "sign in again". Change each key at its service too:` : "The vault held no sign-ins. Nothing to change anywhere.", accounts: list }
  }
  if (machine === "backup-check") return { ...a.result, ok: !!a.result.ok, message: a.result.message }
  if (machine === "vault-rotate") return { ok: true, message: `The vault has a new unlock key: ${a.result.accounts} stored sign-in${a.result.accounts === 1 ? " is" : "s are"} locked again with it. The old key opens nothing now.`, ...a.result }
  return machine === "backup" || machine === "backup-before-update" ? { ok: true, message: `Backed up to ${a.result.folder}/${a.result.file}${a.result.copied ? `, and copied to ${a.result.offsite}` : a.result.offsiteProblem ? `; the copy off the machine failed: ${a.result.offsiteProblem}` : ""}.`, ...a.result } : { ok: true, message: "A new one-time owner link. It works once, for 30 minutes.", ...a.result }
}

/**
 * singular restore <file>: puts a backup back. On the machine: the file goes into the backup folder, Singular stops,
 * the box restores the database and files from it, and Singular starts again. The vault unlocks it with the passphrase
 * it keeps; a backup made with another passphrase takes that one on standard input.
 */
export async function restoreCommand(root: string, file: string | undefined, passphrase?: string, opts: { check?: boolean } = {}): Promise<MachineAnswer> {
  if (!file) return { ok: false, message: `Say which backup: ${brand.command} restore <file>. The backup folder lists them.` }
  if (inBox()) return restoreInside(path.basename(file), passphrase, opts)
  const d = readDeployed(root)
  if (!d) return notDeployed(root)
  const r = runner(d.where)
  const env = await r.sh(`sed -n 's/^SINGULAR_BACKUPS=//p' ${shq(d.home + "/.env")}`)
  const folder = env.out.trim()
  const name = path.basename(file)
  if (fs.existsSync(file) && d.where.kind === "this" && path.resolve(path.dirname(file)) !== path.resolve(folder)) fs.copyFileSync(file, path.join(folder, name))
  else if (fs.existsSync(file) && d.where.kind === "ssh") {
    const put = await r.sh(`umask 077; cat > ${shq(folder + "/" + name + ".part")} && mv ${shq(folder + "/" + name + ".part")} ${shq(folder + "/" + name)}`, fs.createReadStream(file))
    if (put.code !== 0) return { ok: false, message: `The backup could not be copied to ${r.label}: ${put.err.trim()}` }
  }
  const D = dc(d)
  // First, with the real one still running: the backup opens with the passphrase and reads through to its end.
  const check = await r.sh(`${D} exec -T ${brand.command} ${brand.command} restore ${shq(name)} --check --json${passphrase ? " --passphrase-stdin" : ""}`, passphrase ? passphrase + "\n" : undefined)
  let checked: MachineAnswer
  try {
    checked = JSON.parse(check.out.trim().split("\n").pop()!)
  } catch {
    checked = { ok: false, message: `The check before the restore did not answer: ${(check.err || check.out).trim().split("\n").slice(-3).join(" ")}` }
  }
  if (!checked.ok) return { ...checked, message: `${checked.message} Nothing was stopped or changed.` }
  const stop = await r.sh(`${D} stop ${brand.command} 2>&1`)
  if (stop.code !== 0) return { ok: false, message: `Singular did not stop: ${stop.out.trim()}` }
  const got = await r.sh(`${D} run --rm --no-deps -T ${brand.command} ${brand.command} restore ${shq(name)} --json${passphrase ? " --passphrase-stdin" : ""}`, passphrase ? passphrase + "\n" : undefined)
  const start = await r.sh(`${D} up -d --wait --wait-timeout 180 ${brand.command} 2>&1`)
  let answer: MachineAnswer
  try {
    answer = JSON.parse(got.out.trim().split("\n").pop()!)
  } catch {
    answer = { ok: false, message: `The restore did not answer: ${(got.err || got.out).trim().split("\n").slice(-3).join(" ")}` }
  }
  if (start.code !== 0) answer = { ...answer, ok: false, message: `${answer.message} Singular did not start again: ${start.out.trim().split("\n").slice(-2).join(" ")}` }
  return answer
}

/** Inside a box with Singular stopped: unlock through the vault, then database and files back. */
export async function restoreInside(name: string, passphrase?: string, opts: { check?: boolean } = {}): Promise<MachineAnswer> {
  const vault = vaultClient()
  if (!vault) return { ok: false, message: "There is no vault here to unlock the backup." }
  const dataDir = process.env.SINGULAR_DATA!
  try {
    return await withBackupStage(dataDir, async (stage) => {
      const plain = path.join(stage, "archive")
      const database = path.join(stage, "database")
      const files = path.join(stage, "files")
      await vault.open(name, plain, passphrase)
      if (opts.check) {
        // Only read it through (meta, database, every file) and say so: nothing is put back.
        const { meta } = await unpack(plain)
        if (meta.kind === "server" && !process.env.DATABASE_URL) throw new BackupError("This backup is of a real one's database; restore it where the real one runs.")
        if (meta.kind === "embedded" && process.env.DATABASE_URL) throw new BackupError("This backup is of a dev copy's database. Dev data never moves to the real one.")
        return { ok: true, message: `${name} opens and reads through (made ${meta.at} by ${brand.name} ${meta.version}).`, meta }
      }
      const filesDir = path.join(dataDir, "files")
      const { meta } = await unpack(plain, { database, files })
      await restoreDb(meta, database, { dataDir, databaseUrl: process.env.DATABASE_URL })
      fs.rmSync(filesDir, { recursive: true, force: true })
      fs.renameSync(files, filesDir)
      return { ok: true, message: `Restored ${meta.name} from ${name} (made ${meta.at} by ${brand.name} ${meta.version}): the database and ${meta.files} file${meta.files === 1 ? "" : "s"}. Every stored sign-in reads "sign in again".`, meta }
    })
  } catch (e: any) {
    return { ok: false, message: e instanceof BackupError ? e.message : `The restore failed: ${e?.message ?? e}` }
  }
}

/**
 * singular update [version]: the newest version on the npm registry (or the one asked for) goes into
 * package.json and npm's lock, committed, with the changelog's entries it moves across. On a host a merge deploys:
 * push it as a pull request. On a machine you own, the real one sees it on main and its updater builds the new box.
 */
export async function updateCommand(root: string, want: string | undefined, opts: { dryRun?: boolean; install?: boolean } = {}): Promise<MachineAnswer> {
  const { changelogOf, entriesBetween, newestVersion, repoVersion } = await import("./registry.ts")
  const current = repoVersion(root) ?? readLock(root).base?.split("@").pop() ?? "0.0.0"
  const pkgFile = path.join(root, "package.json")
  const pkg = JSON.parse(fs.readFileSync(pkgFile, "utf8"))
  // "next" follows main: a build of every merge, published at once; "latest" (or nothing) the batched releases.
  const channel = want === "next" || want === "latest" ? want : undefined
  let target = channel ? undefined : want
  if (!target) {
    try {
      target = await newestVersion(root, channel)
    } catch (e: any) {
      const why = String(e.stderr ?? e.message).trim().split("\n").find((l) => /E401|E403|E404|ENEEDAUTH|code/.test(l)) ?? String(e.stderr ?? e.message).trim().split("\n")[0]
      return { ok: false, message: `The package registry did not say which version is newest: ${why}. Check npm can reach it; a private mirror for ${brand.scope} also needs NODE_AUTH_TOKEN.` }
    }
  }
  if (target === current) return { ok: true, message: `${brand.name} ${current} is the newest here already.`, from: current, to: target, changed: false }
  const log = await changelogOf(root, target!)
  const changes = log ? entriesBetween(log, current, target!) : []
  const said = changes.length ? `\n\n${changes.map((c) => c.text).join("\n\n")}` : ""
  if (opts.dryRun) return { ok: true, message: `Would move package.json from ${brand.name} ${current} to ${target}, install it, and commit. Nothing changed.${said}`, from: current, to: target, dryRun: true, changes }
  pkg.dependencies = { ...pkg.dependencies, [brand.package]: target }
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + "\n")
  // One place for the version: an older lock's second pin goes.
  const lock = readLock(root)
  if (lock.base) writeLock(root, lock)
  if (opts.install !== false) {
    try {
      await exec("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: root, maxBuffer: 16 << 20 })
    } catch (e: any) {
      return { ok: false, message: `npm install did not finish: ${String(e.stderr ?? e.message).trim().split("\n").slice(-2).join(" ")}. package.json is changed but not committed.` }
    }
  }
  const files = ["package.json", brand.lock, ...(fs.existsSync(path.join(root, "package-lock.json")) ? ["package-lock.json"] : [])]
  const git = (args: string[]) => exec("git", args, { cwd: root })
  let committed = false
  try {
    await git(["add", "-A", "--", ...files])
    const id = await gitId(root)
    await git([...id, "commit", "-q", "-m", `Update ${brand.name} to ${target}`, ...(changes.length ? ["-m", changes.map((c) => c.text).join("\n\n")] : [])])
    committed = true
  } catch {}
  const d = readDeployed(root)
  let pushed = ""
  if (committed && d?.where.kind === "ssh") {
    try {
      await git(["push", "-q", "real", "main"])
      pushed = ` Pushed to ${d.where.target}.`
    } catch (e: any) {
      pushed = ` It did not reach ${d.where.target}: ${String(e.stderr ?? e.message).trim().split("\n")[0]}. Push to the remote "real" when it can.`
    }
  }
  return {
    ok: true,
    from: current,
    to: target,
    changed: true,
    committed,
    changes,
    message: `package.json now says ${brand.name} ${target} (was ${current})${committed ? ", committed" : ""}.${pushed}${d ? " Merged to main, CI builds the box and the real one takes it: a backup first, then the new box starts beside the old one and takes over only when it answers." : ""}${said}`,
  }
}

async function gitId(root: string) {
  const who = async (k: string) => {
    try {
      return (await exec("git", ["config", k], { cwd: root })).stdout.trim()
    } catch {
      return ""
    }
  }
  return (await who("user.name")) && (await who("user.email")) ? [] : ["-c", `user.name=${brand.name}`, "-c", `user.email=${brand.command}@localhost`]
}

/**
 * singular rollback: the real one back on the image it ran before the last update (Kamal's way: the old one was kept
 * on the machine for this), at once and without the network. The newer image is held: the updater does not take it
 * again until rollback --resume. Migrations of the update only added (what removes waits for a second step), so the
 * old version runs on the database as it is; the backup taken just before the update is named for a full restore.
 */
export async function rollbackCommand(root: string, opts: { resume?: boolean; dryRun?: boolean } = {}): Promise<MachineAnswer> {
  const d = readDeployed(root)
  if (!d) return { ok: false, message: `There is no real one for ${path.basename(root)} to roll back: in dev, git is the roll back (git revert, or git checkout <commit>).` }
  const r = runner(d.where)
  const H = shq(d.home)
  if (opts.resume) {
    if (opts.dryRun) return { ok: true, message: "Would let the updater take the newest image on main again.", dryRun: true }
    await r.sh(`rm -f ${H}/held`)
    return { ok: true, message: "Updates go on again: the updater takes the newest image on main at its next run." }
  }
  const env = await r.sh(`cat ${H}/.env`)
  const get = (k: string) => new RegExp(`^${k}=(.*)$`, "m").exec(env.out)?.[1]?.trim() ?? ""
  const now = get("SINGULAR_IMAGE")
  const before = get("SINGULAR_IMAGE_BEFORE")
  if (!before || before === now) return { ok: false, message: "There is no version before this one on the machine: nothing to roll back to." }
  const has = await r.sh(`docker image inspect -f '{{.Id}}' ${shq(before)}`)
  if (has.code !== 0) return { ok: false, message: `The version before (${before}) is no longer on the machine.` }
  const backups = await r.sh(`ls -1t ${shq(get("SINGULAR_BACKUPS"))} 2>/dev/null | grep -- '-before-update-' | head -1`)
  const backup = backups.out.trim()
  if (opts.dryRun) return { ok: true, message: `Would switch from ${now} back to ${before}, and hold ${now}.`, dryRun: true, from: now, to: before }
  const id = (await r.sh(`docker image inspect -f '{{.Id}}' ${shq(now)}`)).out.trim()
  const go = await r.sh(
    `cd ${H} && exec 9>updater.lock && (flock -w 120 9 2>/dev/null || true) && ${id ? `echo ${shq(id)} >> held && ` : ""}sed -i.bak "s|^SINGULAR_IMAGE=.*|SINGULAR_IMAGE=${before}|; s|^SINGULAR_IMAGE_BEFORE=.*|SINGULAR_IMAGE_BEFORE=${now}|" .env && rm -f .env.bak && ${dc(d)} up -d --wait --wait-timeout 180 ${brand.command} vault 2>&1 && printf '%s %s\n' "$(date -u +%FT%TZ)" ${shq(`rolled back by hand from ${now} to ${before}`)} >> updater.log`,
  )
  if (go.code !== 0) return { ok: false, message: `The version before did not start: ${go.out.trim().split("\n").slice(-3).join(" ")}` }
  return {
    ok: true,
    message: `${d.address} runs the version before again (${before}). The newer one is held until ${brand.command} rollback --resume.${backup ? ` If its data has to go back too: ${brand.command} restore ${backup}` : ""}`,
    from: now,
    to: before,
    ...(backup ? { backup } : {}),
  }
}

/** singular safe on the machine: start again with only the base pack (or, with --off, everything again). */
export async function safeDeployed(d: Deployed, on: boolean): Promise<MachineAnswer> {
  const r = runner(d.where)
  const got = await r.sh(`SINGULAR_SAFE=${on ? "1" : ""} ${dc(d)} up -d --wait --wait-timeout 180 --force-recreate --no-deps ${brand.command} 2>&1`)
  if (got.code !== 0) return { ok: false, message: `It did not start: ${got.out.trim().split("\n").slice(-3).join(" ")}` }
  return on
    ? { ok: true, message: `${d.address} runs in the safe start: only the base pack is loaded, every plugin of the repo is left out. Fix or remove the bad plugin, then: ${brand.command} safe --off.` }
    : { ok: true, message: `${d.address} runs with every plugin again.` }
}

// ---------- what the boxes run ----------

/** singular start: the real one in its box (or the vault, with SINGULAR_ROLE=vault): the same image for both. */
export async function startCommand(root: string, log: (line: string) => void): Promise<{ stop: (graceMs?: number) => Promise<void>; address: string }> {
  // One image, two boxes: its settings say which one this is.
  if (process.env.SINGULAR_ROLE === "vault") {
    const v = await vaultCommand(log)
    return { stop: v.close, address: `the vault, on ${v.port}` }
  }
  const dataDir = process.env.SINGULAR_DATA ?? path.join(root, brand.dir)
  // The box runs exactly the code it was built with: it never fetches or builds code. A merge builds the next image.
  // A restore asked for on a host (singular restore sets SINGULAR_RESTORE): done once, before anything starts.
  const restore = process.env.SINGULAR_RESTORE
  if (restore) {
    const mark = path.join(dataDir, "restored", path.basename(restore))
    if (!fs.existsSync(mark)) {
      const r = await restoreInside(path.basename(restore))
      log(`${r.ok ? "✓" : "✗"} ${r.message}`)
      fs.mkdirSync(path.dirname(mark), { recursive: true })
      fs.writeFileSync(mark, JSON.stringify({ ...r, at: new Date().toISOString() }) + "\n")
    }
  }
  const { startReal } = await import("./dev.ts")
  const s = await startReal(root, { dataDir, port: Number(process.env.SINGULAR_PORT ?? process.env.PORT ?? 3000), listen: process.env.SINGULAR_LISTEN ?? "127.0.0.1", safe: !!process.env.SINGULAR_SAFE, address: process.env.SINGULAR_ADDRESS, log })
  return { stop: s.stop, address: s.address }
}

/** singular vault: the vault's box. */
export async function vaultCommand(log: (line: string) => void) {
  if (!process.env.SINGULAR_VAULT_TOKEN) throw new Error("The vault needs SINGULAR_VAULT_TOKEN.")
  const keyDir = process.env.SINGULAR_VAULT_KEYS ?? path.join(os.homedir(), ".singular-vault")
  // On a host, deploy hands the backup passphrase over as a vault setting: it
  // goes into its key folder, and the folder's copy wins from then on.
  fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 })
  const pass = path.join(keyDir, "backup.passphrase")
  if (process.env.SINGULAR_BACKUP_PASSPHRASE && !fs.existsSync(pass)) fs.writeFileSync(pass, process.env.SINGULAR_BACKUP_PASSPHRASE + "\n", { mode: 0o600 })
  const v = await startVault({
    keyDir,
    backupsDir: process.env.SINGULAR_VAULT_BACKUPS ?? path.join(os.homedir(), "backups"),
    token: process.env.SINGULAR_VAULT_TOKEN ?? "",
    allow: (process.env.SINGULAR_VAULT_ALLOW ?? "").split(",").filter(Boolean),
    host: process.env.SINGULAR_VAULT_LISTEN ?? "0.0.0.0",
    port: Number(process.env.SINGULAR_VAULT_PORT ?? 4300),
    offsite: offsiteFromEnv(),
    log,
  })
  log(`the vault listens on ${v.port}`)
  // Beside singular dev: it goes when dev goes, also when dev is stopped hard.
  const parent = Number(process.env.SINGULAR_VAULT_PARENT ?? 0)
  if (parent)
    setInterval(() => {
      try {
        process.kill(parent, 0)
      } catch {
        process.exit(0)
      }
    }, 2000).unref()
  return v
}
