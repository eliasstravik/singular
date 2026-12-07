// singular.json: the repo's config. Which plugins are on, in order. Plain data, reviewed like code.
// A plugin is named as "base:<name>" (from the base pack), "./plugins/<name>" (a folder in this repo), or a package.
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { PIN } from "./runtime.ts"
import { brand } from "./brand.ts"

export type Config = {
  /** The business's name, as people see it. */
  name: string
  plugins: string[]
  runtimes?: Record<string, string>
  /** Where feedback on Singular is filed, as an issue: owner/repo on the code host. */
  feedback?: string
  /** The business's website: its own domain when deployed, where each plugin's pages sit, and its installable apps. */
  site?: SiteConfig
}

/**
 * The Site. domain: the name it answers on when deployed (acme.com); the team's app keeps this Singular's own
 * address. mount: where a plugin's pages sit ("/": "website", "/book": "bookings"); a plugin not named sits at
 * /<plugin>. apps: more installable apps, each opening at a part of the Site ("/book": { name: "Book a class" }),
 * with a name of its own when deployed (host: "book.acme.com").
 */
export type SiteConfig = { domain?: string; mount?: Record<string, string>; apps?: Record<string, { name: string; host?: string }> }

export class ConfigError extends Error {}

/** Pieces that left the base pack, and where their code is kept for the day they come back as plugins. */
export const LEFT: Record<string, string> = {
  railway: "a host runs the one standard box with settings, so no host needs a plugin of its own. Its old code is in git at the tag before-railway-station-removal.",
  stations: "it may come back as a plugin, added with one command like any other: no plugin is trusted more than another. Its old code is in git at the tag before-railway-station-removal.",
}

export const BASE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "base")

export function configPath(root: string) {
  return path.join(root, brand.config)
}

export function readConfig(root: string): Config {
  const file = configPath(root)
  if (!fs.existsSync(file)) throw new ConfigError(`There is no ${brand.config} here. Start a repo with: ${brand.command} new <name>`)
  let c: any
  try {
    c = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (e: any) {
    throw new ConfigError(`${brand.config} is not valid JSON: ${e.message}`)
  }
  const problems: string[] = []
  if (!c || typeof c !== "object" || Array.isArray(c)) problems.push("It must be one object.")
  else {
    if (typeof c.name !== "string" || !c.name.trim()) problems.push(`"name" is missing: the business's name.`)
    if (!Array.isArray(c.plugins) || c.plugins.some((p: unknown) => typeof p !== "string")) problems.push(`"plugins" must be a list of plugins: "base:storage", "./plugins/notes", or a package name.`)
    if (c.runtimes !== undefined && (!c.runtimes || typeof c.runtimes !== "object" || Array.isArray(c.runtimes) || Object.entries(c.runtimes).some(([spec, value]) => !c.plugins?.includes?.(spec) || spec.startsWith("base:") || typeof value !== "string" || !(value === "portable-v1" || value === "node-v1" || value === "application-v1" || PIN.test(value))))) problems.push('"runtimes" maps installed non-base entries to portable-v1, node-v1, application-v1 (the repo\'s own code) or a reviewed sha256- pin.')
    if (c.feedback !== undefined && (typeof c.feedback !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(c.feedback))) problems.push(`"feedback" is the repo feedback is filed in: owner/repo.`)
    if (c.site !== undefined) problems.push(...siteProblems(c.site))
    for (const k of Object.keys(c)) if (!["name", "plugins", "feedback", "site", "runtimes"].includes(k)) problems.push(`"${k}" is not a field of ${brand.config} (it has: name, plugins, feedback, site).`)
  }
  if (problems.length) throw new ConfigError(`${brand.config}: ${problems.join(" ")}`)
  // Approvals (once the Inbox) left the base pack: nothing waits for a yes. An older config's entry is passed over.
  return { name: c.name, ...(c.runtimes ? { runtimes: c.runtimes } : {}), plugins: c.plugins.filter((p: string) => !GONE.includes(p)), ...(c.feedback ? { feedback: c.feedback } : {}), ...(c.site ? { site: c.site } : {}) }
}

/** Base plugins that left the pack: an older config may still name them. */
const GONE = [`${brand.base}inbox`, `${brand.base}approvals`]

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/
const AT = /^\/([a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*)?$/

function siteProblems(s: any): string[] {
  if (!s || typeof s !== "object" || Array.isArray(s)) return [`"site" is one object: { domain, mount, apps }.`]
  const out: string[] = []
  for (const k of Object.keys(s)) if (!["domain", "mount", "apps"].includes(k)) out.push(`"site.${k}" is not a field (it has: domain, mount, apps).`)
  if (s.domain !== undefined && (typeof s.domain !== "string" || !HOST.test(s.domain))) out.push(`"site.domain" is a name like acme.com, without https:// or a path.`)
  if (s.mount !== undefined) {
    if (!s.mount || typeof s.mount !== "object" || Array.isArray(s.mount)) out.push(`"site.mount" says where a plugin's pages sit: { "/": "website", "/book": "bookings" }.`)
    else
      for (const [at, p] of Object.entries(s.mount)) {
        if (!AT.test(at)) out.push(`"site.mount" has "${at}": an address is "/" or "/book" (lower case letters, digits, dashes).`)
        if (typeof p !== "string" || !/^[a-z][a-z0-9-]*$/.test(p)) out.push(`"site.mount" names "${String(p)}" at "${at}": name a plugin, like "bookings".`)
      }
  }
  if (s.apps !== undefined) {
    if (!s.apps || typeof s.apps !== "object" || Array.isArray(s.apps)) out.push(`"site.apps" is { "/book": { "name": "Book a class" } }.`)
    else
      for (const [at, a] of Object.entries<any>(s.apps)) {
        if (!AT.test(at) || at === "/") out.push(`"site.apps" has "${at}": an app opens at a part of the Site, like "/book" (the Site itself is the first app).`)
        if (!a || typeof a.name !== "string" || !a.name.trim() || a.name.length > 45) out.push(`"site.apps" "${at}" needs a "name" (up to 45 letters).`)
        if (a?.host !== undefined && (typeof a.host !== "string" || !HOST.test(a.host))) out.push(`"site.apps" "${at}" has a host that is not a name like book.acme.com.`)
      }
  }
  return out
}

/** Where a config entry's folder is, and where it came from. */
export function resolveEntry(entry: string, root: string): { dir: string; from: "base" | "repo" | "package" } {
  if (entry.startsWith(brand.base)) {
    const name = entry.slice(brand.base.length)
    const dir = path.join(BASE_DIR, name)
    if (!/^[a-z][a-z0-9-]*$/.test(name) || !fs.existsSync(path.join(dir, "plugin.json"))) {
      const have = fs.readdirSync(BASE_DIR).filter((f) => fs.existsSync(path.join(BASE_DIR, f, "plugin.json")))
      if (LEFT[name]) throw new ConfigError(`${brand.base}${name} is no longer in the base pack: ${LEFT[name]} Take "${entry}" out of ${brand.config}.`)
      throw new ConfigError(`The base pack has no "${name}". It has: ${have.map((h) => brand.base + h).join(", ")}.`)
    }
    return { dir, from: "base" }
  }
  if (entry.startsWith(".") || entry.startsWith("/")) {
    const dir = path.resolve(root, entry)
    if (!fs.existsSync(path.join(dir, "plugin.json"))) throw new ConfigError(`${entry}: there is no plugin.json there.`)
    return { dir, from: "repo" }
  }
  const dir = path.join(root, "node_modules", entry)
  if (!fs.existsSync(path.join(dir, "plugin.json"))) throw new ConfigError(`${entry} is not installed here. Run npm install.`)
  return { dir: fs.realpathSync(dir), from: "package" }
}
