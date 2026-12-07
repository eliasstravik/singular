// plugin.json: plain data, read without running anything.
import fs from "node:fs"
import path from "node:path"
import { Ajv, type ErrorObject } from "ajv"
import { powerWords } from "./clients.ts"

export type Manifest = {
  runtime?: import("./runtime.ts").Runtime
  name: string
  title: string
  about: string
  /** Addresses it reaches outside. */
  reaches?: string[]
  /** What it may do beyond the wall, once the owner says yes (each logged): "local-network". */
  permissions?: Permission[]
  /** Other plugins' tools it uses, as plugin.tool. */
  uses?: string[]
  /** Accounts it needs. */
  accounts?: string[]
  /**
   * How a person adds each of its accounts that is a pasted key: { "blitz": { "title": "BlitzAPI", "address":
   * "https://api.blitz-api.ai", "header": "x-api-key: {key}" } }. Its screens' AddKey then takes the key in place.
   */
  keys?: Record<string, KeyDef>
  /**
   * Shared rate limits, by name: { "blitz": { "calls": 10, "per": "second" } }. ctx.limits.wait(name), and every
   * request through the account of the same name, waits its turn, across every job and box on the database.
   */
  limits?: Record<string, Limit>
  /** The named places it adds to; its public pages are under places.public. */
  places?: Record<string, unknown>
  /** Code run when it starts, for a plugin that gives something to the others. */
  main?: string
  /** Its group in the sidebar and on the Plugins page, in a word or two: "Sales", "Team". */
  category?: string
  /** Its icon in the sidebar, by name from the kit's icons ("Calendar", "Users"); unknown names fall back. */
  icon?: string
  /**
   * The row rules for its tables, which the database itself holds (Postgres row-level security, written by the base).
   * A table not named here is closed to users. { "bookings": { "users": "own", "onErase": "delete" } }.
   */
  tables?: Record<string, TableRule>
}

/** One pasted-key account a plugin names, as people add it from its screens. */
export type KeyDef = {
  /** What people call it: "BlitzAPI". */
  title: string
  /** The service's address: its API. */
  address: string
  /** The header the key goes in, with {key} where it goes. "Authorization: Bearer {key}" when left out. */
  header?: string
  /** The hosts the key may be sent toward (host or host:port). The address's own host when left out. */
  addresses?: string[]
  /** The service's page where a key is made, shown beside the field. */
  from?: string
}

/** One shared rate limit: at most `calls` in each `per`. */
export type Limit = { calls: number; per: "second" | "minute" | "hour" | "day" }
export const PERIOD_MS: Record<Limit["per"], number> = { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }

/**
 * One table's row rule. users: "own" (a user reaches only rows whose owner column is one of theirs: themselves, or
 * someone they act for; or whose group column is one of their groups), "group" (only the group column), "read" (read
 * all, change none). members: "own" (a member who is not the owner or an admin reaches only rows they own).
 */
export type TableRule = {
  users?: "own" | "group" | "read"
  /** The owner column(s): "user_id" by default. Two for a two-sided row (["buyer", "seller"]). */
  owner?: string | string[]
  /** A group column: rows of a group the user is in ("group_id" by default for users: "group"). */
  group?: string
  /** own: a member reaches only rows they own; place: only rows of the places (groups marked as places) they are in. */
  members?: "own" | "place"
  /** The member column for members: "own" ("member_id" by default). */
  member?: string
  /** The place column for members: "place" ("place_id" by default): it holds a group's id. */
  place?: string
  /** What happens to a user's rows when they are erased: deleted, kept as they are, or kept with named columns cleared. */
  onErase?: "delete" | "keep" | { clear: string[] }
}

/** A table rule's owner columns, group column and member column, with the defaults filled in. */
export function ruleColumns(r: TableRule): { owners: string[]; group?: string; member?: string; place?: string } {
  const owners = r.users === "own" ? (Array.isArray(r.owner) ? r.owner : [r.owner ?? "user_id"]) : []
  const group = r.users === "group" ? (r.group ?? "group_id") : r.group
  return { owners, ...(group ? { group } : {}), ...(r.members === "own" ? { member: r.member ?? "member_id" } : {}), ...(r.members === "place" ? { place: r.place ?? "place_id" } : {}) }
}

/** Addresses the frame keeps for itself: no plugin may take one as its name. */
export const RESERVED = ["approvals", "plugins", "settings", "sign-in", "join", "agent", "mcp", "p", "screen", "account", "api", "live"]

export const NAME = /^[a-z][a-z0-9-]{0,39}$/

export class ManifestError extends Error {}

/** The base pack's own plugins may take the frame's addresses (Approvals answers at /approvals); no other plugin may. */
export function readManifest(dir: string, opts: { base?: boolean } = {}): Manifest {
  const file = path.join(dir, "plugin.json")
  let text: string
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const stat = fs.fstatSync(fd)
      if (!stat.isFile() || stat.size > 64 * 1024) throw new ManifestError("plugin.json must be a regular file no larger than 64 KiB.")
      const bytes = Buffer.alloc(stat.size + 1)
      const length = fs.readSync(fd, bytes, 0, bytes.length, 0)
      if (length !== stat.size) throw new ManifestError("plugin.json changed while loading.")
      text = bytes.toString("utf8", 0, length)
    } finally { fs.closeSync(fd) }
  } catch (error) {
    if (error instanceof ManifestError) throw error
    throw new ManifestError(`There is no plugin.json in ${dir}.`)
  }
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (e: any) {
    throw new ManifestError(`plugin.json is not valid JSON: ${e.message}`)
  }
  const problems = manifestProblems(data, opts)
  if (problems.length) throw new ManifestError(`plugin.json: ${problems.join(" ")}`)
  return data as Manifest
}

/** plugin.json's published JSON Schema (plugin.schema.json in the package), checked with Ajv. */
export const PLUGIN_SCHEMA = JSON.parse(fs.readFileSync(new URL("../plugin.schema.json", import.meta.url), "utf8"))
const ajv = new Ajv({ allErrors: true, strict: false })
const checkSchema = ajv.compile(PLUGIN_SCHEMA)

/** A schema node, with its $ref followed. */
const node = (s: any): any => (s?.$ref ? s.$ref.slice(2).split("/").reduce((o: any, k: string) => o?.[k], PLUGIN_SCHEMA) : s)
/** The schema nodes along a place in plugin.json, root first (each branch of a oneOf counts). */
function along(segs: string[]): any[] {
  const out: any[] = [PLUGIN_SCHEMA]
  let here: any[] = [PLUGIN_SCHEMA]
  for (const seg of segs) {
    const next: any[] = []
    for (const h of here.flatMap((x) => [node(x), ...(node(x)?.oneOf ?? []).map(node)]))
      if (h?.properties?.[seg]) next.push(node(h.properties[seg]), h.properties[seg])
      else if (h?.items && /^\d+$/.test(seg)) next.push(node(h.items), h.items)
      else if (h?.additionalProperties && typeof h.additionalProperties === "object") next.push(node(h.additionalProperties))
    if (!next.length) break
    out.push(...next)
    here = next
  }
  return out
}

/** One schema finding in plain words: the nearest "x-problem" the schema gives for that place. */
function plain(e: ErrorObject, data: unknown): string {
  const segs = e.instancePath.split("/").slice(1).map((x) => x.replace(/~1/g, "/").replace(/~0/g, "~"))
  const at = segs.join(".")
  const value = segs.reduce((o: any, k) => o?.[k], data)
  if (e.keyword === "required" && !at) return `"${e.params.missingProperty}" is missing.`
  if (e.keyword === "additionalProperties") {
    const extra = String(e.params.additionalProperty)
    const last = along(segs).at(-1)
    const props = [node(last), ...(node(last)?.oneOf ?? []).map(node)].find((n) => n?.properties)?.properties ?? {}
    const has = Object.keys(props).filter((k) => k !== "$schema")
    if (!at) return `"${extra}" is not a field of plugin.json (it has: ${has.join(", ")}).`
    if (at === "places") return `"places.${extra}" is not a place (there are: ${has.join(", ")}).`
    return `"${at}.${extra}" is not a field (it has: ${has.join(", ")}).`
  }
  const nodes = along(segs)
  if ((e as any).propertyName !== undefined || e.keyword === "propertyNames") {
    const key = (e as any).propertyName ?? e.params.propertyName
    const named = nodes.findLast((n) => n?.propertyNames?.["x-problem"])?.propertyNames["x-problem"] ?? nodes.findLast((n) => n?.["x-problem"])?.["x-problem"]
    return String(named ?? `"${at}" has a field "${key}" it does not take.`).replaceAll("{key}", String(key)).replaceAll("{at}", at)
  }
  const said = nodes.findLast((n) => n?.["x-problem"])?.["x-problem"]
  return said ? String(said).replaceAll("{at}", at).replaceAll("{value}", String(value)) : `"${at || "plugin.json"}" ${e.message}.`
}

export function manifestProblems(data: unknown, opts: { base?: boolean } = {}): string[] {
  if (!data || typeof data !== "object" || Array.isArray(data)) return ["It must be one object."]
  const m = data as Record<string, unknown>
  const out = new Set<string>()
  if (!checkSchema(data)) for (const e of checkSchema.errors ?? []) if (e.keyword !== "oneOf" || !(checkSchema.errors ?? []).some((x) => x !== e && x.instancePath.startsWith(e.instancePath + "/"))) out.add(plain(e, data))
  // What one schema cannot say: the frame's own addresses, and how a table's rule fits together.
  if (typeof m.name === "string" && NAME.test(m.name) && RESERVED.includes(m.name) && !opts.base) out.add(`"${m.name}" is an address the frame keeps for itself (${RESERVED.join(", ")}). Pick another name.`)
  if (m.tables && typeof m.tables === "object" && !Array.isArray(m.tables))
    for (const [name, r] of Object.entries(m.tables as Record<string, any>)) {
      if (!r || typeof r !== "object" || Array.isArray(r)) continue
      const at = `"tables.${name}"`
      if (r.owner !== undefined && r.users !== "own") out.add(`${at}.owner is for users: "own".`)
      if (r.users === "own" && r.onErase === undefined) out.add(`${at} is owned by users, so it says what happens to a user's rows when they are erased: "onErase": "delete", "keep", or { "clear": ["<column>"] }.`)
      if (r.users === undefined && r.members === undefined) out.add(`${at} names no rule: give it "users" or "members".`)
      if (r.place !== undefined && r.members !== "place") out.add(`${at}.place is for members: "place".`)
    }
  return [...out]
}

/**
 * The named places a plugin can add to, and no others. "public": its pages anyone may open (files in public/), the
 * tools those pages may call, the accounts they may use, and whether it answers at the address's front page. "app":
 * the page its own installable app opens on, or false for none.
 */
export const PLACES = Object.keys(PLUGIN_SCHEMA.definitions.places.properties)

/** The tool files in a plugin's tools/ folder, by tool name. */
export function toolFiles(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const t = path.join(dir, "tools")
  if (!fs.existsSync(t)) return out
  for (const f of fs.readdirSync(t).sort()) {
    const m = /^([a-z][a-z0-9_-]*)\.(ts|js|mjs)$/.exec(f)
    if (m && !f.endsWith(".d.ts") && !/\.test\./.test(f)) out.set(m[1]!, path.join(t, f))
  }
  return out
}

/** The view files: one screen each. Drawn by the UI plugin. */
export function viewFiles(dir: string): string[] {
  const v = path.join(dir, "views")
  if (!fs.existsSync(v)) return []
  return fs
    .readdirSync(v)
    .filter((f) => /^[a-z][a-z0-9_-]*\.(tsx|jsx|ts|js)$/.test(f) && !f.endsWith(".d.ts"))
    .sort()
}

/** What a plugin may ask for beyond the wall. There is no other way past it: no plugin is trusted more than another. */
export const PERMISSIONS = { "local-network": "reach addresses on this machine or its private network (the ones in its \"reaches\")" } as const
/** local-network, or device:<power>: use a power a client offers (a phone's Bluetooth, a station's open-door). */
export type Permission = keyof typeof PERMISSIONS | `device:${string}`
/** A permission in words, for the owner's card and Activity. */
export function permissionWords(p: string): string {
  if (p.startsWith("device:")) return `${powerWords(p.slice(7))} on a device whose client offers it`
  return (PERMISSIONS as Record<string, string>)[p] ?? p
}
