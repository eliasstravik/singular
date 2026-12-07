// Where new versions of Singular come from: the public npm registry, with no token. A repo that uses a mirror or a
// private registry for the package's scope keeps that in its .npmrc (a token, if one is needed, from NODE_AUTH_TOKEN).
// `singular update`, the lock file and the daily "a newer version is ready" check all ask it. SINGULAR_REGISTRY names
// another (a stand-in in tests).
import { execFile, execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { brand } from "./brand.ts"

const exec = promisify(execFile)

/** The registry the package's scope comes from. */
export function registryUrl(cwd?: string): string {
  const normalize = (value: string | undefined) => {
    try {
      const url = new URL(value ?? "")
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return undefined
      return url.href.replace(/\/+$/, "")
    } catch {
      return undefined
    }
  }
  if (process.env.SINGULAR_REGISTRY) {
    const configured = normalize(process.env.SINGULAR_REGISTRY)
    if (!configured) throw new Error("SINGULAR_REGISTRY must be an HTTP or HTTPS registry address without credentials.")
    return configured
  }
  if (cwd) {
    const read = (key: string) => {
      const env = normalize(process.env[`npm_config_${key}`])
      if (env) return env
      try {
        return normalize(execFileSync("npm", ["config", "get", key], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 }).trim())
      } catch {
        return undefined
      }
    }
    const scoped = read(`${brand.scope}:registry`)
    const mirror = read("registry")
    if (scoped) return scoped
    if (mirror && mirror !== "https://registry.npmjs.org") return mirror
  }
  return brand.registry
}

/** A repo's .npmrc: nothing for the public registry; else the scope from that registry, a token only from the environment. */
export function npmrc(url = registryUrl()): string {
  const u = new URL(url)
  if (u.origin === brand.registry && !process.env.SINGULAR_REGISTRY) return ""
  const token = process.env.SINGULAR_REGISTRY ? `//${u.host}${u.pathname.replace(/\/+$/, "")}/:_authToken=\${NODE_AUTH_TOKEN}\n` : ""
  return `${brand.scope}:registry=${url}/\n${token}`
}

/** The version a package.json's dependency on the framework names: "0.1.12", "^0.1.12", or a packed file's. */
export function versionOfSpec(spec: string | undefined): string | undefined {
  if (!spec) return undefined
  const m = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\.tgz)?$/.exec(spec.trim())
  return m?.[1]
}

/** The framework's version this repo is on: the one installed, else the one its package.json names. */
export function repoVersion(root: string): string | undefined {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "node_modules", ...brand.package.split("/"), "package.json"), "utf8")).version
  } catch {}
  try {
    return versionOfSpec(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).dependencies?.[brand.package])
  } catch {
    return undefined
  }
}

/** The newest version on the registry, asked with npm from the repo's folder (its .npmrc and token). */
/** The version a dist-tag names: latest (the batched stable releases) or next (a build of every merge to main). */
export async function newestVersion(root: string, tag: "latest" | "next" = "latest"): Promise<string> {
  const r = await exec("npm", ["view", brand.package, `dist-tags.${tag}`], { cwd: root, timeout: 60_000 })
  const v = r.stdout.trim()
  if (!/^\d+\.\d+\.\d+/.test(v)) throw new Error(`the registry answered "${v.slice(0, 80)}"`)
  return v
}

/** a > b, as versions. */
export function newerThan(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map(Number)
  const pb = b.split(/[.-]/).map(Number)
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}

/** The changelog's entries newer than `from`, up to and including `to`, from its text (Keep a Changelog's shape). */
export function entriesBetween(changelog: string, from: string, to: string): { version: string; text: string }[] {
  const parts = changelog.split(/^## /m).slice(1)
  const out: { version: string; text: string }[] = []
  for (const p of parts) {
    const v = /^\[?(\d+\.\d+\.\d+[^\]\s]*)\]?/.exec(p)?.[1]
    if (!v || !newerThan(v, from) || newerThan(v, to)) continue
    out.push({ version: v, text: `## ${p}`.trim() })
  }
  return out
}

/** The changelog that ships in a version on the registry: its package is fetched (not installed) and read. */
export async function changelogOf(root: string, version: string): Promise<string | undefined> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${brand.command}-changelog-`))
  try {
    const r = await exec("npm", ["pack", `${brand.package}@${version}`, "--silent", "--pack-destination", dir], { cwd: root, timeout: 120_000 })
    const file = path.join(dir, r.stdout.trim().split("\n").at(-1)!)
    await exec("tar", ["-xzf", file, "-C", dir, "package/CHANGELOG.md"])
    return fs.readFileSync(path.join(dir, "package", "CHANGELOG.md"), "utf8")
  } catch {
    return undefined
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/** The newest version, asked over the web (the real one's daily check): the package's document, with the token. */
export async function newestOnline(): Promise<string> {
  const token = process.env.NODE_AUTH_TOKEN
  const r = await fetch(`${registryUrl()}/${brand.package.replace("/", "%2f")}`, { headers: { accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(15_000) })
  if (!r.ok) throw new Error(`the package registry said ${r.status}${r.status === 401 || r.status === 403 ? " (a private registry or mirror needs NODE_AUTH_TOKEN)" : ""}`)
  const v = String(((await r.json()) as any)?.["dist-tags"]?.latest ?? "")
  if (!/^\d+\.\d+\.\d+/.test(v)) throw new Error("the package registry named no newest version")
  return v
}
