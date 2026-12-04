import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { setTimeout as pause } from "node:timers/promises"
import { BackupError } from "./backup.ts"

const active = new Set<string>()
const stageName = ".backup-work"

/** A crash releases the Linux file lock. The next start or operation can then remove the abandoned work. */
function tryLock(dir: string): (() => void) | undefined {
  const file = path.join(fs.realpathSync(dir), ".backup-lock")
  if (process.platform !== "linux") {
    // Outside containers only one process owns the data folder.
    if (active.has(file)) return undefined
    active.add(file)
    return () => { active.delete(file) }
  }
  const fd = fs.openSync(file, "a", 0o600)
  // The child and parent share this open file description. The parent keeps the lock by keeping its fd open.
  const lock = spawnSync("flock", ["--nonblock", "--conflict-exit-code", "75", "3"], { stdio: ["ignore", "ignore", "pipe", fd] })
  if (lock.status === 0) return () => fs.closeSync(fd)
  fs.closeSync(fd)
  if (lock.status === 75) return undefined
  throw new BackupError(`Could not lock backup work. Install flock (util-linux), then try again. ${lock.error?.message ?? String(lock.stderr).trim()}`.trim())
}

export function cleanBackupStage(dir: string) {
  const stage = path.join(dir, stageName)
  if (!fs.existsSync(stage)) return
  const release = tryLock(dir)
  if (!release) return
  try {
    fs.rmSync(stage, { recursive: true, force: true })
  } finally {
    release()
  }
}

export async function withBackupStage<T>(dir: string, run: (stage: string) => Promise<T>): Promise<T> {
  // An HTTP caller can receive the final bytes before the response's staging folder has been removed.
  const until = Date.now() + 1_000
  let release = tryLock(dir)
  while (!release && Date.now() < until) {
    await pause(25)
    release = tryLock(dir)
  }
  if (!release) throw new BackupError("A backup, check, or restore is already running. Wait for it to finish, then try again.")
  const stage = path.join(dir, stageName)
  try {
    fs.rmSync(stage, { recursive: true, force: true })
    fs.mkdirSync(stage, { mode: 0o700 })
    return await run(stage)
  } finally {
    try {
      fs.rmSync(stage, { recursive: true, force: true })
    } finally {
      release()
    }
  }
}
