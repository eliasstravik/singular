// For a plugin's own checks (the files in its checks/ folder): a throwaway copy of this Singular, on a fresh
// database with every migration and the seed data, where tools are called as the owner.
//
//   import { boot } from "@eliasstravik/singular/check"
//   const s = await boot(import.meta.dirname)
//   const note = await s.call("notes.add", { text: "Hi" })
//   await s.stop()
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { brand } from "./brand.ts"
import { DEV_OWNER, Loader } from "./loader.ts"
import type { Person } from "./types.ts"

export type Booted = {
  call: <T = any>(tool: string, input?: unknown, opts?: { as?: Person }) => Promise<T>
  loader: Loader
  root: string
  stop: () => Promise<void>
}

/** `from` is any folder inside the repo: a plugin's checks/ folder, say. */
export async function boot(from: string): Promise<Booted> {
  const root = findRoot(from)
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `${brand.command}-check-`))
  const loader = new Loader(root, { mode: "dev", dataDir, log: () => {} })
  const r = await loader.start()
  const stop = async () => {
    await loader.stop()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
  if (!r.ok) {
    await stop()
    throw new Error(r.fatal)
  }
  const failed = r.plugins.find((p) => p.state !== "running")
  if (failed) {
    await stop()
    throw new Error(`${failed.name} did not start: ${failed.problem}`)
  }
  return { root, loader, call: (tool, input, o = {}) => loader.call(tool, input, o.as ?? DEV_OWNER) as any, stop }
}

export function findRoot(from: string): string {
  let d = path.resolve(from)
  while (true) {
    if (fs.existsSync(path.join(d, brand.config))) return d
    const up = path.dirname(d)
    if (up === d) throw new Error(`No ${brand.config} above ${from}.`)
    d = up
  }
}
