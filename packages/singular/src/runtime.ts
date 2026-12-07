// The deployment selects authority. Only the application's reviewed policy can admit a trusted snapshot.
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { applicationDependencies } from "./runtime-dependencies.ts"
import type { Manifest } from "./manifest.ts"

export type Runtime = "application-v1" | "portable-v1" | "node-v1"
export const PIN = /^sha256-[a-f0-9]{64}$/

/**
 * own: the entry is the repo's own code (a folder inside the repo that singular.lock does not list as added from
 * outside). Its pull request is its review, so singular.json may say plain "application-v1" for it and the snapshot's
 * hash is taken at start instead of committed: parallel pull requests stop clashing on a pin that every dependency
 * bump changed. Code added from outside keeps its exact reviewed sha256- pin.
 */
export function selectRuntime(manifest: Manifest, policy: string | undefined, managed: boolean, own = false): Runtime {
  const declared = manifest.runtime ?? "node-v1"
  if (declared === "portable-v1" && !managed) throw new Error("Add a runtimes map in singular.json before installing portable code. Pin remaining legacy entries to node-v1.")
  if (policy === "application-v1" && !own) throw new Error("Code added from outside (listed in singular.lock) or outside the repo runs as application-v1 only with its exact reviewed sha256- pin in singular.json: run singular plugin pin <folder>.")
  const expected = policy && PIN.test(policy) ? "application-v1" : policy ?? (managed ? "portable-v1" : declared)
  if (declared !== expected || (declared === "application-v1" && !(policy === "application-v1" || policy?.match(PIN)))) {
    throw new Error(`The plugin declares ${declared}. Review its runtime in singular.json. Application code needs "application-v1" (the repo's own folder) or its exact reviewed SHA-256 pin.`)
  }
  return declared
}

/** The pin to hold a snapshot to: a committed sha256- one, or none when the repo's own code is hashed at start. */
export function pinOf(policy: string | undefined): string | undefined {
  return policy && PIN.test(policy) ? policy : undefined
}

/** Whether a plugin folder is the repo's own code: inside the repo (links followed), and not added from outside. */
export function ownCode(root: string, dir: string, lockNames: Iterable<string>): boolean {
  let real: string
  let top: string
  try {
    real = fs.realpathSync(dir)
    top = fs.realpathSync(root)
  } catch {
    return false
  }
  const rel = path.relative(top, real)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || rel.split(path.sep).includes("node_modules")) return false
  const outside = new Set(lockNames)
  return !outside.has(path.basename(real))
}

// Hash length-delimited paths and contents. A trusted import (including lazy page compilation) sees exactly
// these bytes for the lifetime of the activation. The deployment supplies its own reviewed npm dependencies.
export function snapshot(dir: string, root: string, runtime: Runtime, pin?: string, digestOnly = false) {
  const home = digestOnly ? "" : fs.mkdtempSync(path.join(os.tmpdir(), "singular-runtime-"))
  const copy = home ? path.join(home, "plugin") : ""
  const hash = createHash("sha256")
  let bytes = 0
  let files = 0
  const visit = (rel: string) => {
    const src = path.join(dir, rel)
    const stat = fs.lstatSync(src)
    if (runtime === "portable-v1" && rel && !(stat.isDirectory() ? rel === "portable" : /^(?:plugin\.json|page\.json|portable\/[a-z][a-z0-9_-]*\.(js|json))$/.test(rel))) {
      throw new Error(`portable-v1 cannot load ${rel}. Use portable/ for tools and page.json for a form. Node modules, JSX, triggers, channels, checks and build scripts need a different reviewed runtime.`)
    }
    if (++files > 4096 || rel.split(path.sep).length > 32) throw new Error("Too many files or folders in the plugin.")
    if (stat.isDirectory()) {
      if (home) fs.mkdirSync(path.join(copy, rel), { recursive: true })
      for (const name of fs.readdirSync(src).sort()) {
        if (name === ".git" || name === "node_modules") throw new Error(`Remove ${name} from the plugin. Pin application dependencies in the repo lockfile.`)
        visit(path.join(rel, name))
      }
      return
    }
    if (!stat.isFile()) throw new Error(`${rel} must be a regular file. Copy linked files into the reviewed source.`)
    if (stat.size > 16 * 1024 * 1024 || (bytes += stat.size) > 64 * 1024 * 1024) throw new Error("The runtime snapshot exceeds its size limit.")
    const contents = fs.readFileSync(src)
    hash.update(`${Buffer.byteLength(rel)}:${rel}${contents.length}:`)
    hash.update(contents)
    if (home) fs.writeFileSync(path.join(copy, rel), contents)
  }
  try {
    if (runtime === "application-v1") applicationDependencies(root, home, hash)
    visit("")
    const revision = "sha256-" + hash.digest("hex")
    if (pin && revision !== pin) throw new Error("The application revision differs from its reviewed pin. Review the change and update singular.json.")
    if (home && runtime === "application-v1") {
      fs.writeFileSync(path.join(home, "package.json"), '{"type":"module"}')
    }
    return { dir: copy, revision, home }
  } catch (e) {
    if (home) fs.rmSync(home, { recursive: true, force: true })
    throw e
  }
}
