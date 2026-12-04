// Reviewed application imports see a private copy of the installed production dependencies. Hash the
// bytes actually copied, so a changed installation cannot keep the same application pin.
import type { Hash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

type Locked = { dev?: boolean; optional?: boolean; link?: boolean; version?: string; integrity?: string; resolved?: string }
const parent = path.resolve(import.meta.dirname, "..")
export const frameworkPackage = path.basename(parent) === "runtime" ? path.dirname(parent) : parent
const frameworkName = "@eliasstravik/singular"

export function applicationDependencies(root: string, home: string, hash: Hash) {
  const file = path.join(root, "package-lock.json")
  if (!fs.existsSync(file)) throw new Error("Pin the deployment dependencies in package-lock.json before reviewing application code.")
  const data = fs.readFileSync(file)
  const lock = JSON.parse(data.toString("utf8"))
  const entries: Record<string, Locked> = lock.packages ?? {}
  if (![2, 3].includes(lock.lockfileVersion) || lock.packages?.[""]?.workspaces || Object.entries(entries).some(([name, p]) =>
    name && (!name.startsWith("node_modules/") || name.split("/").includes("..") || p.link || (p.resolved?.startsWith("file:") && !p.integrity))
  )) throw new Error("Pack local folders and workspace dependencies into integrity-checked tarballs before pinning an application.")
  hash.update("npm-lock:" + data.length + ":").update(data)
  let files = 0
  let bytes = 0
  const seen = new Set<string>()
  const buffer = Buffer.allocUnsafe(128 * 1024)
  const walk = (src: string, rel: string, kind: "modules" | "scope" | "package" | "file") => {
    const stat = fs.lstatSync(src)
    if (++files > 150000 || rel.split("/").length > 64) throw new Error("The installed dependency tree exceeds its file limit.")
    if (kind === "package") {
      // The framework itself is the running host API. Always resolve it from this module's installation.
      if (rel === "node_modules/" + frameworkName) {
        const embedded = fs.realpathSync(src) === fs.realpathSync(frameworkPackage)
        if (!embedded && (!entries[rel]?.integrity || stat.isSymbolicLink())) throw new Error("Unpinned framework installation.")
        seen.add(rel)
        return
      }
      const entry = entries[rel]
      if (!entry || stat.isSymbolicLink() || !stat.isDirectory() || !entry.integrity) throw new Error("Unpinned or linked installed dependency: " + rel)
      seen.add(rel)
      if (entry.dev) return
      const pkg = JSON.parse(fs.readFileSync(path.join(src, "package.json"), "utf8"))
      if (pkg.version !== entry.version) throw new Error("Installed dependency differs from the lockfile: " + rel)
    }
    const dest = path.join(home, rel)
    if (stat.isDirectory()) {
      if (home) fs.mkdirSync(dest, { recursive: true })
      for (const name of fs.readdirSync(src).sort()) {
        // Tool caches (jiti, babel, eslint write node_modules/.cache) are not installed code: never pinned, never fatal.
        if (kind === "modules" && (name === ".bin" || name === ".package-lock.json" || name === ".cache")) continue
        const next = kind === "modules" ? (name.startsWith("@") ? "scope" : "package") : kind === "scope" ? "package" : kind === "package" && name === "node_modules" ? "modules" : "file"
        walk(path.join(src, name), rel + "/" + name, next)
      }
      return
    }
    if (!stat.isFile() || kind !== "file" || (bytes += stat.size) > 512 * 1024 * 1024) throw new Error("A dependency is linked, invalid or exceeds the 512 MiB installed size limit: " + rel)
    hash.update("npm-file:" + Buffer.byteLength(rel) + ":" + rel + ":" + stat.size + ":")
    const input = fs.openSync(src, fs.constants.O_NOFOLLOW | fs.constants.O_RDONLY)
    let output: number | undefined
    try {
      if (home) output = fs.openSync(dest, "wx", stat.mode & 0o755)
      let total = 0
      while (total < stat.size) {
        const n = fs.readSync(input, buffer, 0, Math.min(buffer.length, stat.size - total), null)
        if (!n) throw new Error("Installed dependency changed while pinning: " + rel)
        const chunk = buffer.subarray(0, n)
        hash.update(chunk)
        if (output !== undefined) fs.writeFileSync(output, chunk)
        total += n
      }
    } finally { fs.closeSync(input); if (output !== undefined) fs.closeSync(output) }
  }
  const modules = path.join(root, "node_modules")
  if (fs.existsSync(modules)) walk(fs.realpathSync(modules), "node_modules", "modules")
  for (const [name, entry] of Object.entries(entries)) {
    if (name && !name.startsWith("node_modules/" + frameworkName + "/node_modules/") && !entry.dev && !entry.optional && !seen.has(name)) throw new Error("Install the locked dependency before pinning: " + name)
  }
  if (home) {
    fs.mkdirSync(path.join(home, "node_modules/@eliasstravik"), { recursive: true })
    const api = path.join(home, "node_modules", frameworkName)
    if (!fs.existsSync(api)) fs.symlinkSync(frameworkPackage, api, "dir")
  }
}
