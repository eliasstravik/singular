// The loader. Reads the config, loads the plugins in order and connects them. Owns nothing, draws nothing and
// names no plugin: what one plugin gives the others (Storage's db and files, say) goes through give() and onLoad().
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { brand } from "./brand.ts"
import { type Config, readConfig, resolveEntry } from "./config.ts"
import { type Manifest, ManifestError, readManifest, toolFiles } from "./manifest.ts"
import { inputProblems } from "./schema.ts"
import { ownCode, pinOf, selectRuntime, snapshot } from "./runtime.ts"
import { readLock } from "./lock.ts"
import { preparePage } from "./portable-page.ts"
import { portableTools } from "./portable.ts"
import { Isolate, sandbox } from "./isolate.ts"

/**
 * Which wall a plugin's own process runs in: the system's sandbox on a server (the real mode), Node's permission switch
 * in dev when the Linux sandbox is unavailable. SINGULAR_PLUGIN_WALL=node uses Node's alone (singular audit says so); =os asks for the
 * system's in dev too.
 */
/** Links in a plugin's folder that lead outside it (its node_modules left out), as paths inside the folder. */
export function linksOut(dir: string): string[] {
  const out: string[] = []
  let root: string
  try {
    root = fs.realpathSync(dir)
  } catch {
    return out
  }
  const walk = (d: string, depth: number) => {
    if (depth > 12) return
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name === "node_modules" || ent.name === ".git") continue
      const p = path.join(d, ent.name)
      if (ent.isSymbolicLink()) {
        let to: string
        try {
          to = fs.realpathSync(p)
        } catch {
          to = path.resolve(d, fs.readlinkSync(p))
        }
        if (to !== root && !to.startsWith(root + path.sep)) out.push(path.relative(dir, p))
      } else if (ent.isDirectory()) walk(p, depth + 1)
    }
  }
  walk(dir, 0)
  return out
}

export function pluginWall(mode: Mode): "os" | "node" {
  if (mode === "real") return "os"
  const w = process.env.SINGULAR_PLUGIN_WALL
  if (w === "node" || w === "os") return w
  return sandbox().ok ? "os" : "node"
}
import { dispatch, pluginRouter } from "./router.ts"
import { alertOut } from "./alert.ts"
import { type Log, logActor, requestLog } from "./logline.ts"
import { isLocal, allowedFor } from "./keys.ts"
import { type Answers, type CallInfo, type CallOpts, type CallOutcome, DOES, type Does, type Handler, type Mode, type Person, type PluginCtx, type PluginDef, type PluginInfo, type Question, type QuestionField, Refusal, type ToolDef, type ToolInfo, type Via } from "./types.ts"

type Owned<T> = { owner: string; value: T }

type Entry = PluginInfo & {
  spec: string
  snapshotHome?: string
  manifest?: Manifest
  def?: PluginDef
  tools: Map<string, { def: ToolDef; file: string }>
  /** What its wraps/ files could not give yet (an account to sign in, a service that did not answer). */
  wrapMissing?: string[]
  /** Its own process, where its code runs: every plugin but the base pack's. */
  iso?: Isolate
  restarting?: NodeJS.Timeout
  crashes?: number
}

/** What Accounts offers as need("wraps"): the tools a plugin's wraps/ files make of outside services. */
export type WrapsApi = { tools: (p: PluginInfo) => Promise<{ tools: Map<string, ToolDef>; missing: string[] }> }
/** What Accounts offers as need("accounts"), as far as the loader asks: the accounts a plugin names that nobody added. */
type AccountsSeen = { missing: (names: string[]) => string[] }

export type { ToolInfo }

/** In dev the person on the machine is the owner, without signing in. */
export const DEV_OWNER: Person = { id: "owner", name: "You", role: "Owner" }

let reloads = 0

export class Loader {
  readonly root: string
  readonly mode: Mode
  readonly dataDir: string
  /** The safe start: only the base pack loads, to get back in after a bad plugin. */
  readonly safe: boolean
  readonly log: Log
  private entries = new Map<string, Entry>()
  private gives: Owned<{ field: string; make: (p: PluginInfo, call?: { person: Person; via: Via; trigger?: string; does?: Does }) => unknown }>[] = []
  private starteds: Owned<() => void>[] = []
  private loads: Owned<(p: PluginInfo) => Promise<void> | void>[] = []
  private checks: Owned<(p: PluginInfo) => Promise<string[]> | string[]>[] = []
  private guards: Owned<(c: CallInfo) => Promise<void> | void>[] = []
  private afters: Owned<(c: CallInfo, o: CallOutcome) => Promise<void> | void>[] = []
  private routes: Owned<{ prefix: string; handler: Handler }>[] = []
  private offers: Owned<{ name: string; value: unknown }>[] = []
  /** This Singular's own address, set by whatever serves it. */
  address = ""
  private configValue?: Config
  /** Problems with the config itself; nothing runs while there is one. */
  fatal?: string

  constructor(root: string, opts: { mode: Mode; dataDir?: string; safe?: boolean; log?: Log }) {
    this.root = path.resolve(root)
    this.mode = opts.mode
    this.safe = !!opts.safe
    this.dataDir = opts.dataDir ?? path.join(this.root, brand.dir)
    this.log = opts.log ?? ((l) => console.log(l))
  }

  get config(): Config {
    if (!this.configValue) throw new Error("The config has not been read yet.")
    return this.configValue
  }

  /** The config's plugins that load: in the safe start, only the base pack's. */
  private listed(c: Config): string[] {
    return this.safe ? c.plugins.filter((p) => p.startsWith(brand.base)) : c.plugins
  }

  plugins(): PluginInfo[] {
    return [...this.entries.values()].map(info)
  }

  plugin(name: string): PluginInfo | undefined {
    const e = this.entries.get(name)
    return e && info(e)
  }

  /** Read the config and start every plugin in it, in order. A plugin that fails is reported and the rest go on. */
  async start(): Promise<{ ok: boolean; fatal?: string; plugins: PluginInfo[] }> {
    fs.mkdirSync(this.dataDir, { recursive: true })
    try {
      this.configValue = readConfig(this.root)
    } catch (e: any) {
      this.fatal = e.message
      return { ok: false, fatal: this.fatal, plugins: [] }
    }
    for (const spec of this.listed(this.config)) {
      const e = this.read(spec)
      if (this.entries.has(e.name)) {
        this.entries.set(`${e.name} (again)`, { ...e, name: `${e.name} (again)`, state: "failed", problem: `Two plugins are named "${e.name}". Rename one, or leave one out.` })
        continue
      }
      this.entries.set(e.name, e)
    }
    // Plugins with code start first, so what they give is there for every plugin as it loads.
    for (const e of this.entries.values()) {
      if (e.state === "running" && e.manifest?.main) await this.startCode(e)
      if (e.spec === `${brand.base}storage` && e.state === "failed") {
        this.fatal = e.problem ?? "Storage could not start. Check the database settings, then start Singular again."
        return { ok: false, fatal: this.fatal, plugins: this.plugins() }
      }
    }
    for (const e of this.entries.values()) if (e.state === "running") await this.load(e)
    this.findMissing()
    for (const { owner, value: f } of this.starteds.splice(0)) {
      const e = this.entries.get(owner)
      if (!e || e.state !== "running") continue
      try {
        await f()
      } catch (err: any) {
        e.state = "failed"
        e.problem = `At start: ${err?.message ?? err}`
        e.tools.clear()
        await this.stopCode(e)
        this.log(e.problem)
      }
    }
    return { ok: true, plugins: this.plugins() }
  }

  async stop() {
    const all = [...this.entries.values()].reverse()
    for (const e of all) clearTimeout(e.restarting)
    // Every plugin hears it is stopping before any plugin's own process ends, so none takes that end for a failure.
    for (const e of all) {
      try {
        await e.def?.stop?.()
      } catch (err: any) {
        this.log(`${e.name} did not stop cleanly: ${err?.message ?? err}`)
      }
      if (e.def) e.def = { ...e.def, stop: undefined }
    }
    for (const e of all) {
      e.iso?.stop(true)
      await this.stopCode(e)
    }
    this.entries.clear()
  }

  /** Load one plugin again after its files changed: its manifest, its tables, its tools. The others keep running. */
  async reload(name: string, retry?: Entry): Promise<PluginInfo | undefined> {
    // One reload of a plugin at a time: a second waits for the first, so none ends up with a stopped process.
    const before = this.reloading.get(name) ?? Promise.resolve()
    const next = before.catch(() => {}).then(() => this.reloadNow(name, retry))
    this.reloading.set(name, next)
    try {
      return await next
    } finally {
      if (this.reloading.get(name) === next) this.reloading.delete(name)
    }
  }

  private reloading = new Map<string, Promise<PluginInfo | undefined>>()

  private async reloadNow(name: string, retry?: Entry): Promise<PluginInfo | undefined> {
    const old = this.entries.get(name)
    if (!old || (retry && retry !== old)) return undefined
    // Its old process keeps answering calls until the new one is loaded.
    const oldIso = old.iso
    old.iso = undefined
    await this.stopCode(old)
    const e = this.read(old.spec)
    e.crashes = retry?.crashes
    if (e.state === "running" && e.name !== name) {
      e.state = "failed"
      e.problem = `Its name changed from "${name}" to "${e.name}". Change ${brand.config} too, then start again.`
    }
    e.name = name
    this.entries.set(name, e)
    if (e.state === "running" && e.manifest?.main) await this.startCode(e)
    if (e.state === "running") await this.load(e)
    oldIso?.stop()
    this.findMissing()
    return info(e)
  }

  /**
   * Read the config again and bring the running plugins in line with it: start the plugins it gained, stop the ones
   * it lost, and leave the rest running. A change to the base pack's lines starts everything again.
   */
  sync(): Promise<{ restarted: boolean; added: string[]; removed: string[]; fatal?: string }> {
    // One at a time: the dev watcher and a plugin's own change may both ask.
    const r = this.syncing.then(() => this.syncNow())
    this.syncing = r.catch(() => {})
    return r
  }
  private syncing: Promise<unknown> = Promise.resolve()

  private async syncNow(): Promise<{ restarted: boolean; added: string[]; removed: string[]; fatal?: string }> {
    let next: Config
    try {
      next = readConfig(this.root)
    } catch (e: any) {
      return { restarted: false, added: [], removed: [], fatal: e.message }
    }
    const old = this.configValue?.plugins ?? []
    const base = (l: string[]) => JSON.stringify(l.filter((s) => s.startsWith(brand.base)))
    if (!this.configValue || this.fatal || base(old) !== base(next.plugins) || JSON.stringify(this.configValue.runtimes) !== JSON.stringify(next.runtimes)) {
      await this.stop()
      this.fatal = undefined
      const r = await this.start()
      return { restarted: true, added: [], removed: [], ...(r.fatal ? { fatal: r.fatal } : {}) }
    }
    this.configValue = next
    const removed: string[] = []
    const added: string[] = []
    for (const e of [...this.entries.values()]) {
      if (this.listed(next).includes(e.spec)) continue
      await this.stopCode(e)
      this.entries.delete(e.name)
      removed.push(e.name)
    }
    for (const spec of this.listed(next)) {
      if ([...this.entries.values()].some((e) => e.spec === spec)) continue
      const e = this.read(spec)
      if (this.entries.has(e.name)) {
        this.entries.set(`${e.name} (again)`, { ...e, name: `${e.name} (again)`, state: "failed", problem: `Two plugins are named "${e.name}". Rename one, or leave one out.` })
        continue
      }
      this.entries.set(e.name, e)
      if (e.state === "running" && e.manifest?.main) await this.startCode(e)
      if (e.state === "running") await this.load(e)
      added.push(e.name)
    }
    this.findMissing()
    return { restarted: false, added, removed }
  }

  /** The plugin whose folder holds this file, if it is one of the repo's own. */
  pluginFor(file: string): string | undefined {
    const abs = path.resolve(this.root, file)
    for (const e of this.entries.values()) if (e.from === "repo" && (abs === (e.sourceDir ?? e.dir) || abs.startsWith((e.sourceDir ?? e.dir) + path.sep))) return e.name
    return undefined
  }

  tools(person?: Person): ToolInfo[] {
    const out: ToolInfo[] = []
    for (const e of this.entries.values()) {
      if (e.state !== "running") continue
      for (const [t, { def }] of e.tools) {
        if (person && def.roles && !def.roles.includes(person.role)) continue
        if (person && def.shown && !def.shown(person)) continue
        out.push({ name: `${e.name}.${t}`, plugin: e.name, does: def.does, about: def.about, input: def.input, ...(def.output ? { output: def.output } : {}), ...(def.guessed ? { guessed: true } : {}) })
      }
    }
    return out
  }

  /** What a plugin offers by name, or undefined. */
  need<T = any>(name: string): T | undefined {
    return this.offers.find((o) => o.value.name === name)?.value.value as T | undefined
  }

  /** The plugins' routes on Hono's router, made again only when the routes changed (a plugin came, went or reloaded). */
  private router?: { from: Owned<{ prefix: string; handler: Handler }>[]; app: ReturnType<typeof pluginRouter> }
  /** Answer a web request through the plugins' routes, longest address first. False when none answered. */
  async handle(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse): Promise<boolean> {
    const now = this.routes
    if (!this.router || this.router.from.length !== now.length || this.router.from.some((r, i) => r !== now[i])) this.router = { from: [...now], app: pluginRouter(now, (l) => this.log(l)) }
    return dispatch(this.router.app, req, res)
  }

  /** Run one tool as a person. A refusal says why and what to do next. */
  async call(name: string, input: unknown, person: Person, opts: CallOpts = {}): Promise<unknown> {
    logActor(person.id)
    try {
      return await this.runTool(name, input, person, opts)
    } catch (e: any) {
      if (e?.code !== "needs_answer") {
        this.log("Tool call failed", "error", { tool: name, actor: person.id, code: e?.code ?? "failed", trigger: opts.trigger })
        if (!opts.dryRun) void alertOut({ title: `${name} failed`, detail: String(e?.message ?? e), source: "tools", requestId: requestLog.getStore()?.requestId })
      }
      throw e
    }
  }

  private async runTool(name: string, input: unknown, person: Person, opts: CallOpts): Promise<unknown> {
    const dot = name.indexOf(".")
    // A call that comes while its plugin reloads waits for it: there is no moment its tools are missing.
    const reloading = dot > 0 ? this.reloading.get(name.slice(0, dot)) : undefined
    if (reloading) await reloading.catch(() => {})
    const e = dot > 0 ? this.entries.get(name.slice(0, dot)) : undefined
    const found = e?.tools.get(name.slice(dot + 1))
    // A tool shown only to some people is not there for the others.
    const t = found && (!found.def.shown || found.def.shown(person)) ? found : undefined
    if (!e || !t) {
      if (e && e.state !== "running") throw new Refusal("not_running", `${e.name} is not running: ${e.problem}`)
      const near = closest(name, this.tools(person).map((x) => x.name))
      throw new Refusal("no_such_tool", `There is no tool "${name}".${near.length ? ` Did you mean ${near.join(" or ")}?` : ""}`, { closest: near })
    }
    if (e.state !== "running") throw new Refusal("not_running", `${e.name} is not running: ${e.problem}`)
    const via = opts.via ?? "person"
    if (via === "agent" && t.def.roles && !t.def.roles.includes(person.role)) throw new Refusal("not_allowed", "Your role cannot use this action.")
    opts.check?.(name, t.def.does)
    const c: CallInfo = { tool: name, plugin: info(e), does: t.def.does, about: t.def.about, person, via, ...(opts.trigger ? { trigger: opts.trigger } : {}), ...(opts.link ? { link: opts.link } : {}), input }
    for (const g of this.guards) await g.value(c)
    // No input is an empty one, for a tool that takes none or whose input is an object (its required fields still say).
    if (input === undefined || input === null) input = !t.def.input || takesObject(t.def.input) ? {} : input
    c.input = input
    const problems = inputProblems(t.def.input, input)
    if (problems.length) throw new Refusal("bad_input", problems.join(" "), { problems })
    if (opts.dryRun) return { wouldRun: name, does: t.def.does, as: person.name, input: input ?? {} }
    let result: unknown
    try {
      result = (await t.def.run(input ?? {}, this.toolCtx(e, person, opts, t.def.does))) ?? null
    } catch (err: any) {
      const r = isRefusal(err) ? err : new Refusal("failed", `${name} failed: ${err?.message ?? String(err)}`)
      // A question is not a failure: the call runs again with the answer.
      if (t.def.activity !== false && r.code !== "needs_answer") await this.tellAfter(c, { ok: false, error: r })
      throw r
    }
    if (t.def.activity !== false) {
      let line: string | undefined
      try {
        line = typeof t.def.activity === "function" ? String(await t.def.activity(input ?? {}, result)) : undefined
      } catch {}
      await this.tellAfter(c, { ok: true, result, ...(line ? { line } : {}) })
    }
    return result
  }

  private async tellAfter(c: CallInfo, o: CallOutcome) {
    for (const a of this.afters) {
      try {
        await a.value(c, o)
      } catch (err: any) {
        this.log(`${a.owner}: after ${c.tool}: ${err?.message ?? err}`)
      }
    }
  }

  /** Every check lines the running plugins add for one plugin (Storage: its migrations only ever add). */
  async checkLines(p: PluginInfo): Promise<string[]> {
    const out: string[] = []
    for (const c of this.checks) {
      try {
        out.push(...(await c.value(p)))
      } catch (e: any) {
        out.push(`${c.owner} could not check it: ${e.message}`)
      }
    }
    return out
  }

  // ---------- inside ----------

  private read(spec: string): Entry {
    const fallback = spec.replace(/^base:/, "").replace(/^\.\/(plugins\/)?/, "")
    let dir = ""
    let from: Entry["from"] = "repo"
    try {
      ;({ dir, from } = resolveEntry(spec, this.root))
      let manifest = readManifest(dir, { base: from === "base" })
      const state = { spec, from, state: "running" as const, missing: [], tools: new Map() }
      if (from === "base") return { ...state, dir, name: manifest.name, title: manifest.title, manifest }
      const policy = this.config.runtimes?.[spec]
      const runtime = selectRuntime(manifest, policy, !!this.config.runtimes, from === "repo" && ownCode(this.root, dir, Object.keys(readLock(this.root).plugins)))
      if (runtime !== "node-v1") {
        const snap = snapshot(dir, this.root, runtime, runtime === "application-v1" ? pinOf(policy) : undefined)
        try {
          manifest = readManifest(snap.dir)
          if (manifest.runtime !== runtime) throw new Error("Runtime changed while loading.")
          if (runtime === "portable-v1" && (manifest.main || manifest.accounts?.length || manifest.uses?.length || manifest.reaches?.length || manifest.permissions?.length || manifest.tables || Object.keys(manifest.places ?? {}).some((k) => !["public", "sidebar", "chat"].includes(k)))) throw new Error("portable-v1 accepts only its documented tool grants and page placements.")
          if (runtime === "portable-v1") preparePage(snap.dir, manifest)
          return { ...state, dir: snap.dir, sourceDir: dir, snapshotHome: snap.home, name: manifest.name, title: manifest.title, manifest, runtime, revision: snap.revision }
        } catch (error) {
          fs.rmSync(snap.home, { recursive: true, force: true })
          throw error
        }
      }
      if (fs.existsSync(path.join(dir, "portable"))) throw new Error("portable/ requires portable-v1. Changing its runtime declaration cannot activate it as Node code.")
      return { ...state, dir, name: manifest.name, title: manifest.title, manifest, runtime, wall: policy || manifest.runtime ? "os" : pluginWall(this.mode) }
    } catch (e: any) {
      const problem = e instanceof ManifestError || e.name === "ConfigError" ? e.message : String(e?.message ?? e)
      return { spec, name: fallback, title: fallback, dir, from, state: "failed", problem, missing: [], tools: new Map() }
    }
  }

  private async startCode(e: Entry) {
    const file = path.join(e.dir, e.manifest!.main!)
    if (e.from !== "base" && e.runtime !== "application-v1") {
      e.state = "failed"
      e.problem = `"main" is for the base pack only: a plugin's own code runs in its own process, as tools/ and triggers/ files. Take "main" out of its plugin.json.`
      return
    }
    try {
      const mod = await import(marked(file, e.dir, ++reloads))
      e.def = (mod.default ?? mod) as PluginDef
      await e.def.start?.(this.pluginCtx(e))
    } catch (err: any) {
      await this.stopCode(e)
      e.tools.clear()
      e.state = "failed"
      e.problem = `It did not start: ${err?.message ?? String(err)}`
    }
  }

  private async stopCode(e: Entry) {
    clearTimeout(e.restarting)
    try {
      await e.def?.stop?.()
    } catch (err: any) {
      this.log(`${e.name} did not stop cleanly: ${err?.message ?? err}`)
    }
    e.def = undefined
    e.iso?.stop()
    e.iso = undefined
    this.forget(e.name)
    if (e.snapshotHome) fs.rmSync(e.snapshotHome, { recursive: true, force: true })
  }

  /** A plugin's own process: started walled off, with its fetch and its tries answered here. */
  private async isolate(e: Entry) {
    if (e.runtime !== "node-v1") throw new Error("Only a Node plugin can start the Linux worker.")
    if (e.iso) return e.iso
    const reaches = e.manifest?.reaches ?? []
    const tried = async (what: string) => {
      this.log(`${e.name}: refused: ${what}`)
      await this.need<{ write: (l: { title: string; detail: string; plugin?: string; ok?: boolean }) => Promise<void> }>("activity")
        ?.write({ title: `${e.title} was refused: ${what}`, detail: [e.title, "Refused", "a plugin reaches only its own tables, files, accounts and listed addresses"].join(" · "), plugin: e.name, ok: false })
        .catch(() => {})
    }
    const started = Date.now()
    e.iso = await Isolate.start({
      name: e.name,
      wall: e.wall!,
      dir: e.dir,
      root: this.root,
      log: (l) => this.log(`${e.name}: ${l}`),
      tried,
      fetch: async (url, init) => {
        let u: URL
        try {
          u = new URL(url)
        } catch {
          throw new Refusal("bad_input", `"${url}" is not an address.`)
        }
        if (!allowedFor(reaches.map((r) => r.replace(/^https?:\/\//, "").replace(/\/.*$/, "")), u)) {
          await tried(`fetching ${u.host}`)
          throw new Refusal("not_allowed", `${e.title} may reach only the addresses in its plugin.json ("reaches": ${JSON.stringify(reaches)}), not ${u.host}. Add it there, or use an account it names.`)
        }
        if (u.username || u.password) {
          await tried(`fetching an address with a name and password in it (${u.host})`)
          throw new Refusal("not_allowed", `${e.title} may not send a name and password in an address. Use an account it names: the vault adds the key on the way out.`)
        }
        // The machine itself and private networks: only with the owner's yes to the plugin's "local-network".
        if ((await isLocal(u)) && !(await this.need<{ granted: (plugin: string, p: string, reaches?: readonly string[]) => Promise<boolean> }>("permissions")?.granted(e.name, "local-network", e.manifest?.reaches))) {
          await tried(`fetching ${u.host}, on this machine or a private network`)
          throw new Refusal("not_allowed", `${u.host} is on this machine or a private network. ${e.title} reaches it only with "permissions": ["local-network"] in its plugin.json.`)
        }
        return fetch(u, { method: init.method, headers: init.headers, body: init.body as any, redirect: "manual" })
      },
      exited: (why) => {
        this.log(why)
        if (this.entries.get(e.name) !== e || e.restarting) return
        e.iso = undefined
        e.tools.clear()
        e.state = "failed"
        e.crashes = (Date.now() - started > 5 * 60_000 ? 0 : e.crashes ?? 0) + 1
        const delay = Math.min(60, 2 ** (e.crashes - 1))
        e.problem = `${why} Trying again in ${delay} seconds.`
        e.restarting = setTimeout(() => {
          void this.reload(e.name, e).catch((err) => this.log(`${e.name} could not restart: ${err}`))
        }, delay * 1000)
        e.restarting.unref()
      },
    })
    return e.iso
  }

  private forget(owner: string) {
    this.starteds = this.starteds.filter((f) => f.owner !== owner)
    this.gives = this.gives.filter((g) => g.owner !== owner)
    this.loads = this.loads.filter((g) => g.owner !== owner)
    this.checks = this.checks.filter((g) => g.owner !== owner)
    this.guards = this.guards.filter((g) => g.owner !== owner)
    this.afters = this.afters.filter((g) => g.owner !== owner)
    this.routes = this.routes.filter((g) => g.owner !== owner)
    this.offers = this.offers.filter((g) => g.owner !== owner)
  }

  private async load(e: Entry) {
    try {
      if (e.from !== "base") {
        const out = linksOut(e.dir)
        if (out.length) throw new Error(`${out[0]} is a link to a place outside the plugin's folder. A plugin holds its own files: copy the file in instead of linking to it.`)
      }
      if (e.runtime === "portable-v1") e.tools = await portableTools(e.dir)
      if (e.runtime === "node-v1" && (this.mode === "real" || this.config.runtimes || e.manifest?.runtime || toolFiles(e.dir).size || fs.existsSync(path.join(e.dir, "triggers")))) await this.isolate(e)
      for (const l of this.loads) await l.value(info(e))
      const mark = ++reloads
      for (const t of e.tools.keys()) if (toolFiles(e.dir).has(t)) throw new Error(`tools/${t} is also added by its code. Keep one.`)
      for (const [t, file] of toolFiles(e.dir)) {
        const def = (e.runtime === "node-v1" ? await (await this.isolate(e)).import(file) : (await import(marked(file, e.dir, mark))).default) as ToolDef
        if (!def || typeof def.run !== "function") throw new Error(`tools/${path.basename(file)} has no default export with a run function. Write: export default tool({ does, about, input, run })`)
        if (!DOES.includes(def.does)) throw new Error(`tools/${path.basename(file)} must say what it does: ${DOES.join(", ")}.`)
        e.tools.set(t, { def, file })
      }
      // An outside service as tools: one small file in wraps/ points at a tool server or an API description.
      e.wrapMissing = []
      if (fs.existsSync(path.join(e.dir, "wraps"))) {
        const wraps = this.need<WrapsApi>("wraps")
        if (!wraps) e.wrapMissing = [`Accounts (base:accounts), for its wraps/ files`]
        else {
          const w = await wraps.tools(info(e))
          for (const [t, def] of w.tools) {
            if (e.tools.has(t)) throw new Error(`wraps/ makes a tool "${t}" that it already has. Keep one, or give the wraps file a "prefix".`)
            e.tools.set(t, { def, file: "" })
          }
          e.wrapMissing = w.missing
        }
      }
    } catch (err: any) {
      e.tools.clear()
      await this.stopCode(e)
      e.state = "failed"
      if (!e.restarting) e.problem = err?.message ?? String(err)
    }
  }

  private findMissing() {
    const have = new Set(this.tools().map((t) => t.name))
    const accounts = this.need<AccountsSeen>("accounts")
    for (const e of this.entries.values()) {
      // A base part's accounts are optional (Skills reads a private repo with a github account only when told to).
      const names = e.from === "base" ? [] : (e.manifest?.accounts ?? [])
      e.missing = [...(e.manifest?.uses ?? []).filter((u) => !have.has(u)), ...(names.length ? (accounts ? accounts.missing(names) : names.map((n) => `the account "${n}"`)) : []), ...(e.wrapMissing ?? [])]
    }
  }

  private pluginCtx(e: Entry): PluginCtx {
    const owner = e.name
    return {
      name: owner,
      root: this.root,
      mode: this.mode,
      dataDir: this.dataDir,
      log: (line, level, fields) => this.log(line, level, { ...fields, plugin: owner }),
      give: (field, make) => {
        if (["person", "plugin", "mode", "via", "trigger", "link", "need", "ask"].includes(field)) throw new Error(`"${field}" is the loader's own field on a tool's context.`)
        this.gives.push({ owner, value: { field, make } })
      },
      onLoad: (fn) => void this.loads.push({ owner, value: fn }),
      onStarted: (fn) => void this.starteds.push({ owner, value: fn }),
      onCheck: (fn) => void this.checks.push({ owner, value: fn }),
      plugins: () => this.plugins(),
      from: (field) => {
        const g = this.gives.find((x) => x.value.field === field)
        if (!g) throw new Error(`Nothing here gives "${field}". Is the plugin that gives it in ${brand.config}, before ${owner}?`)
        return g.value.make(info(e)) as any
      },
      provide: (name, value) => {
        if (this.offers.some((o) => o.value.name === name && o.owner !== owner)) throw new Error(`"${name}" is offered by another plugin already.`)
        this.offers = this.offers.filter((o) => !(o.owner === owner && o.value.name === name))
        this.offers.push({ owner, value: { name, value } })
      },
      need: (name) => this.need(name),
      tool: (name, def) => {
        if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error(`"${name}" is not a tool name: lower case letters, digits, dashes and underscores.`)
        if (!DOES.includes(def.does)) throw new Error(`${owner}.${name} must say what it does: ${DOES.join(", ")}.`)
        e.tools.set(name, { def, file: "" })
      },
      untool: (name) => void e.tools.delete(name),
      guard: (fn) => void this.guards.push({ owner, value: fn }),
      after: (fn) => void this.afters.push({ owner, value: fn }),
      toolCtx: (plugin, person, opts = {}) => {
        const t = this.entries.get(plugin)
        if (!t || t.state !== "running") throw new Refusal("not_running", `${plugin} is not running.`)
        return this.toolCtx(t, person, opts)
      },
      importFresh: async (file, dir) => {
        // A plugin's own file loads in its own process: its functions are called there.
        const entry = [...this.entries.values()].find((x) => x.dir === dir && x.state === "running")
        if (!entry || !path.resolve(file).startsWith(path.resolve(dir) + path.sep)) throw new Error("Cannot import outside a running plugin.")
        if (entry.runtime === "portable-v1") throw new Error("portable-v1 cannot import Node modules.")
        if (entry.runtime === "node-v1") return { default: await (await this.isolate(entry)).import(file) }
        return import(marked(file, dir, ++reloads))
      },
      draw: async (plugin, key, code, args) => {
        const t = this.entries.get(plugin)
        if (!t || t.state !== "running" || t.from === "base") throw new Refusal("not_running", `${plugin} is not running.`)
        if (t.runtime === "application-v1") {
          const module = await import(`data:text/javascript;base64,${Buffer.from(await code()).toString("base64")}`)
          return module.draw(args)
        }
        return (await this.isolate(t)).draw(key, code, args)
      },
      route: (prefix, handler) => {
        if (!prefix.startsWith("/")) throw new Error(`An address starts with "/": not "${prefix}".`)
        this.routes.push({ owner, value: { prefix, handler } })
      },
      call: (tool, input, person, opts) => this.call(tool, input, person, opts),
      tools: (person) => this.tools(person),
      sync: () => this.sync(),
      reload: (name) => this.reload(name),
      address: () => this.address,
    }
  }

  private toolCtx(e: Entry, person: Person, opts: CallOpts, does?: Does) {
    // A plugin in its own process reaches no other plugin's code: it talks to them through their tools and events.
    const ctx: Record<string, unknown> = { person, plugin: e.name, mode: this.mode, via: opts.via ?? "person", ...(opts.trigger ? { trigger: opts.trigger } : {}), ...(opts.link ? { link: opts.link } : {}), ...(opts.as ? { as: opts.as } : {}), ...(opts.lock ? { lock: opts.lock } : {}), ...(opts.pass && e.from === "base" ? { pass: opts.pass } : {}), need: e.from === "base" ? (n: string) => this.need(n) : () => undefined }
    ctx.ask = async (q: Question) => askOf(q, opts.answers)
    for (const g of this.gives) ctx[g.value.field] = g.value.make(info(e), { person, via: opts.via ?? "person", ...(opts.trigger ? { trigger: opts.trigger } : {}), ...(opts.as ? { as: opts.as } : {}), ...(opts.lock ? { lock: opts.lock } : {}), ...(opts.pass ? { pass: opts.pass } : {}), ...(does ? { does } : {}) })
    return ctx as any
  }
}

/** A tool's question: its answer when the call carries one, else the call stops with the question (needs_answer). */
export function askOf(q: Question, answers?: Answers): Record<string, string> {
  if (!q || typeof q.question !== "string" || !q.question.trim()) throw new Refusal("failed", "ctx.ask needs a question: { question: \"Which size?\", fields: [...] }.")
  const fields: QuestionField[] = (q.fields?.length ? q.fields : [{ name: "answer", label: q.question, kind: "text" as const, required: true }]).map((f) => ({
    name: String(f.name),
    label: String(f.label ?? f.name),
    kind: f.kind === "choice" || f.kind === "number" ? f.kind : "text",
    ...(f.options ? { options: f.options.map(String) } : {}),
    required: f.required !== false,
  }))
  const key = String(q.key ?? q.question).slice(0, 200)
  // An answer is taken only as the fields asked, each as words; a required one left empty asks again.
  const got = answers?.[key]
  if (got && typeof got === "object") {
    const out: Record<string, string> = {}
    for (const f of fields) {
      const v = String((got as Record<string, unknown>)[f.name] ?? "").trim().slice(0, 2000)
      if (v && f.kind === "choice" && f.options?.length && !f.options.includes(v)) throw new Refusal("bad_input", `${f.label} is one of ${f.options.join(", ")}.`)
      if (v && f.kind === "number" && !Number.isFinite(Number(v))) throw new Refusal("bad_input", `${f.label} is a number.`)
      out[f.name] = v
    }
    if (fields.every((f) => !f.required || out[f.name])) return out
  }
  throw new Refusal("needs_answer", q.question, { question: { key, question: q.question.slice(0, 500), fields } })
}

/** A file's address with a reload mark, so a saved plugin loads fresh, with every file of its own folder. */
function marked(file: string, dir: string, mark: number) {
  return `${pathToFileURL(file).href}?reload=${mark}&scope=${encodeURIComponent(dir + path.sep)}`
}

function info(e: Entry): PluginInfo {
  return { name: e.name, title: e.title, ...(e.runtime ? { runtime: e.runtime } : {}), ...(e.wall ? { wall: e.wall } : {}), ...(e.revision ? { revision: e.revision } : {}), ...(e.sourceDir ? { sourceDir: e.sourceDir } : {}), dir: e.dir, from: e.from, state: e.state, ...(e.problem ? { problem: e.problem } : {}), missing: [...e.missing] }
}

function takesObject(s: { type?: string | string[] }): boolean {
  return s.type === "object" || (Array.isArray(s.type) && s.type.includes("object"))
}

function isRefusal(e: any): e is Refusal {
  return e instanceof Refusal || (e?.name === "Refusal" && typeof e.code === "string")
}

/** The names nearest to what was asked for: the same plugin's tools first, then by spelling. */
export function closest(want: string, names: string[]): string[] {
  const scored = names.map((n) => ({ n, d: distance(want, n) - (n.split(".")[0] === want.split(".")[0] ? 2 : 0) }))
  return scored
    .filter((s) => s.d <= Math.max(3, Math.floor(want.length / 2)))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map((s) => s.n)
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]!
    d[0] = i
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j]!
      d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = tmp
    }
  }
  return d[b.length]!
}
