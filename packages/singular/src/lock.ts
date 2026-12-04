// singular.lock: every plugin added from outside, pinned to the exact commit it came from and the hash of what was
// copied into the repo. Plain JSON, kept in the repo, reviewed like code. The base's version is package.json's (and
// npm's lock): one place, not two. An older lock's "base" line is read, and goes the next time the lock is written.
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { brand } from "./brand.ts"

export type Pinned = {
  /** owner/repo on the code host. */
  repo: string
  /** The folder inside that repo, "" for its top. */
  folder: string
  /** What was asked for: a branch, a tag, or "" for the repo's default branch. */
  ref: string
  /** The exact commit it was copied from. */
  commit: string
  /** sha256 of the plugin's files as copied: `singular check` says when they no longer match. */
  hash: string
  /** A pack's repo, when it came as one of several plugins added together. */
  pack?: string
}

export type Lock = {
  /** The base as an older lock named it ("@scope/singular@0.1.3"); package.json is where the version lives now. */
  base?: string
  plugins: Record<string, Pinned>
}

export function lockPath(root: string) {
  return path.join(root, brand.lock)
}

export function readLock(root: string, _baseVersion = ""): Lock {
  try {
    const l = JSON.parse(fs.readFileSync(lockPath(root), "utf8"))
    return { ...(typeof l.base === "string" ? { base: l.base } : {}), plugins: l.plugins && typeof l.plugins === "object" ? l.plugins : {} }
  } catch {
    return { plugins: {} }
  }
}

export function writeLock(root: string, lock: Lock) {
  const sorted = Object.fromEntries(Object.entries(lock.plugins).sort(([a], [b]) => a.localeCompare(b)))
  fs.writeFileSync(lockPath(root), JSON.stringify({ plugins: sorted }, null, 2) + "\n")
}

/** A folder's files, hashed in name order: the same files give the same hash on any machine. */
export function hashDir(dir: string): string {
  const h = createHash("sha256")
  for (const f of listFiles(dir)) {
    h.update(f.split(path.sep).join("/") + "\0")
    h.update(fs.readFileSync(path.join(dir, f)))
    h.update("\0")
  }
  return "sha256-" + h.digest("hex")
}

/** Every file under a folder, relative, sorted; .git and node_modules left out. */
export function listFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (e.name === ".git" || e.name === "node_modules") continue
      const r = rel ? path.join(rel, e.name) : e.name
      if (e.isDirectory()) walk(r)
      else if (e.isFile()) out.push(r)
    }
  }
  if (fs.existsSync(dir)) walk("")
  return out.sort()
}
