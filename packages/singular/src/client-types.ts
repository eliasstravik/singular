// A client's types: clients/<name>/singular.d.ts, made from the plugins' own tool files (never from a running server),
// with only the tools that client reaches. TypeScript gets types, no generated code: the client package's
// createClient<Tools>() reads them. As Supabase's and Convex's generated types do.
import fs from "node:fs"
import path from "node:path"
import { readConfig } from "./config.ts"
import { Isolate } from "./isolate.ts"
import { portableTools } from "./portable.ts"
import { ownCode, pinOf, selectRuntime, snapshot } from "./runtime.ts"
import { readLock } from "./lock.ts"
import { brand } from "./brand.ts"
import type { ClientFile } from "./clients.ts"
import { readManifest, toolFiles } from "./manifest.ts"
import type { PluginInfo, Schema, ToolInfo } from "./types.ts"

/** Tools only a person's own browser reaches, never a client (as no agent link does). */
const ADMIN_PLUGINS = ["members", "accounts", "hosting"]

const ident = (x: string) => (/^[A-Za-z_$][\w$]*$/.test(x) ? x : JSON.stringify(x))

export function typeOf(s: Schema | undefined, indent = ""): string {
  if (!s) return "unknown"
  if (s.const !== undefined) return JSON.stringify(s.const)
  if (s.enum) return s.enum.map((e) => JSON.stringify(e)).join(" | ")
  if (s.oneOf || s.anyOf) return (s.oneOf ?? s.anyOf)!.map((x) => typeOf(x, indent)).join(" | ")
  const one = (t: string): string => {
    switch (t) {
      case "object": {
        const props = Object.entries(s.properties ?? {})
        if (!props.length) return "Record<string, unknown>"
        const req = new Set(s.required ?? [])
        return `{ ${props.map(([k, v]) => `${v.description ? `/** ${v.description.replace(/\*\//g, "* /")} */ ` : ""}${ident(k)}${req.has(k) ? "" : "?"}: ${typeOf(v, indent)}`).join("; ")} }`
      }
      case "array":
        return `Array<${typeOf(s.items, indent)}>`
      case "integer":
        return "number"
      default:
        return t
    }
  }
  if (Array.isArray(s.type)) return s.type.map(one).join(" | ")
  return s.type ? one(s.type) : "unknown"
}

/** The tools a client reaches, by the plugins' manifests: what its kind of person may call, within its reach. */
export function reachedTools(c: ClientFile, tools: ToolInfo[], plugins: Pick<PluginInfo, "name" | "dir" | "from">[]): ToolInfo[] {
  const r = c.reach ?? {}
  const out: ToolInfo[] = []
  for (const t of tools) {
    const p = plugins.find((x) => x.name === t.plugin)
    // The base's own tools (a device's answers, a build's hand-over) are the client package's business, not typed here.
    if (!p || p.from === "base" || ADMIN_PLUGINS.includes(t.plugin)) continue
    if (r.plugins && !r.plugins.includes(t.plugin)) continue
    if (r.tools && !r.tools.includes(t.name)) continue
    if (r.readOnly && t.does !== "View") continue
    let places: any = {}
    try {
      places = readManifest(p.dir).places ?? {}
    } catch {}
    const short = t.name.slice(t.plugin.length + 1)
    if (c.for === "device") {
      if (!(places.devices?.tools ?? []).includes(short)) continue
    }
    out.push(t)
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** The whole singular.d.ts for a client. The same input always makes the same file (a stale one fails the check). */
export function clientTypes(c: ClientFile, tools: ToolInfo[], plugins: Pick<PluginInfo, "name" | "dir" | "from">[]): string {
  const by = new Map<string, ToolInfo[]>()
  for (const t of reachedTools(c, tools, plugins)) by.set(t.plugin, [...(by.get(t.plugin) ?? []), t])
  const lines = [`// Made by \`${brand.command} client types\` from the plugins' own tool files: only what clients/${c.name} reaches. Do not edit.`, "export type Tools = {"]
  for (const [p, ts] of by) {
    lines.push(`  ${ident(p)}: {`)
    for (const t of ts) {
      const short = t.name.slice(p.length + 1)
      const input = t.input && !(t.input.type === "object" && !Object.keys(t.input.properties ?? {}).length) ? `input${t.input.required?.length ? "" : "?"}: ${typeOf(t.input)}` : "input?: Record<string, never>"
      lines.push(`    /** ${t.about.split("\n")[0]!.replace(/\*\//g, "* /")} (${t.does}) */`)
      lines.push(`    ${ident(short)}(${input}): Promise<${t.output ? typeOf(t.output) : "unknown"}>`)
    }
    lines.push("  }")
  }
  lines.push("}", "")
  return lines.join("\n")
}

/** The repo's tools, read from the plugins' tool files (no server, no database): each file's default export is its definition. */
export async function repoTools(root: string, pluginDirs: { spec: string; name: string; dir: string; from: "repo" | "base" | "package" }[]): Promise<ToolInfo[]> {
  const out: ToolInfo[] = []
  const config = readConfig(root)
  for (const p of pluginDirs) {
    const m = readManifest(p.dir)
    const policy = config.runtimes?.[p.spec]
    const runtime = selectRuntime(m, policy, !!config.runtimes, p.from === "repo" && ownCode(root, p.dir, Object.keys(readLock(root).plugins)))
    const snap = runtime === "node-v1" ? undefined : snapshot(p.dir, root, runtime, runtime === "application-v1" ? pinOf(policy) : undefined)
    let iso: Isolate | undefined
    try {
      const defs = new Map<string, ToolInfo>()
      const add = (name: string, def: any) => {
        if (def?.does && def?.about) defs.set(name, { name: `${p.name}.${name}`, plugin: p.name, does: def.does, about: def.about, ...(def.input ? { input: def.input } : {}), ...(def.output ? { output: def.output } : {}) })
      }
      if (runtime === "portable-v1") {
        for (const [name, { def }] of await portableTools(snap!.dir)) add(name, def)
      } else {
        const dir = snap?.dir ?? p.dir
        for (const [name, file] of toolFiles(dir)) {
          if (runtime === "node-v1") {
            iso ??= await Isolate.start({ name: p.name, root, dir, wall: "os", log: () => {}, tried: () => {}, exited: () => {}, fetch: async () => { throw new Error("No fetch during type generation.") } })
            add(name, await iso.import(file))
          } else add(name, (await import(file)).default)
        }
      }
      out.push(...defs.values())
    } finally {
      iso?.stop()
      if (snap) fs.rmSync(snap.home, { recursive: true, force: true })
    }
  }
  return out
}

/** Write each client's singular.d.ts; answers the files that changed. */
export function writeTypes(root: string, clients: ClientFile[], tools: ToolInfo[], plugins: Pick<PluginInfo, "name" | "dir" | "from">[]): string[] {
  const changed: string[] = []
  for (const c of clients) {
    if (!["desktop", "phone", "station", "tv", "extension", "other", "system", "widget"].includes(c.kind)) continue
    const file = path.join(root, "clients", c.name, "singular.d.ts")
    const text = clientTypes(c, tools, plugins)
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) continue
    fs.writeFileSync(file, text)
    changed.push(path.relative(root, file))
  }
  return changed
}
