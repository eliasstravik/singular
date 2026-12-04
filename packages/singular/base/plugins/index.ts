import { snapshot } from "../../src/runtime.ts"
import { serverText } from "../../src/i18n.ts"
// Plugins: what this Singular has and where each plugin came from. Add one made outside from its repo, pinned to the
// exact commit in the lock file; Browse the public repos that carry the topic tag; switch one off or remove it; and
// build one through the agent connection: each person writes a draft, and plugins.save checks it, commits it to the
// repo under their name and loads it. Every change to the code goes through the repo.
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { brand } from "../../src/brand.ts"
import { BASE_DIR, configPath, readConfig } from "../../src/config.ts"
import { copyDir, fetchRepo, HostError, parseSpec, pluginsIn, shown, type Spec } from "../../src/host.ts"
import { checkRepo, checkStatic } from "../../src/inspect.ts"
import { hashDir, listFiles, type Lock, readLock, writeLock } from "../../src/lock.ts"
import { type Manifest, NAME, permissionWords, readManifest, RESERVED, toolFiles, viewFiles } from "../../src/manifest.ts"
import { type Approved, type Db, type Person, plugin, type PluginInfo, Refusal, type Schema } from "../../src/index.ts"
import type { ApprovalsApi } from "../approvals/index.ts"
import type { PeopleApi } from "../members/index.ts"
import type { StorageApi } from "../storage/index.ts"

const run = promisify(execFile)
const PKG = path.join(import.meta.dirname, "..", "..")
/** Browse asks the code host again after this long. */
const BROWSE_FRESH = 60 * 60 * 1000
const MAX_FILE = 512 * 1024
const MAX_FILES = 300

/** What the Plugins plugin offers the other plugins' code, as need("plugins"). */
export type PluginsApi = {
  isOff: (plugin: string) => Promise<boolean>
  /** Where a plugin came from, when it was added from outside. */
  origin: (plugin: string) => { from: string; commit: string; ref: string } | undefined
}

type Row = {
  name: string
  title: string
  icon?: string
  category?: string
  line: string
  on: boolean
  shared: boolean
  state: "running" | "failed"
  maySwitch: boolean
  mayRemove: boolean
  maker?: string
  from: string
}

export default plugin({
  start(ctx) {
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const people = () => ctx.need<PeopleApi>("people")
    const cache = path.join(ctx.dataDir, "fetched")
    const version = () => JSON.parse(fs.readFileSync(path.join(PKG, "package.json"), "utf8")).version as string
    const business = () => {
      try {
        return readConfig(ctx.root).name
      } catch {
        return brand.name
      }
    }
    const lock = () => readLock(ctx.root, version())
    const isAdmin = (p: Person) => p.role === "Owner" || p.role === "Admin"
    const own = () => ctx.plugins().filter((p) => p.from !== "base")
    const find = (name: unknown) => ctx.plugins().find((p) => p.name === name)
    const baseNames = () => fs.readdirSync(BASE_DIR).filter((f) => fs.existsSync(path.join(BASE_DIR, f, "plugin.json")))
    const manifestOf = (p: PluginInfo): Manifest | undefined => {
      try {
        return readManifest(p.dir)
      } catch {
        return undefined
      }
    }
    const makerOf = async (name: string) => (await people()?.makerOf(name)) ?? undefined
    const mayUse = async (person: Person, name: string) => (await people()?.mayUse(person, name)) ?? true
    const mayManage = async (person: Person, name: string) => isAdmin(person) || (await makerOf(name))?.id === person.id

    // One change to the repo at a time.
    let line: Promise<unknown> = Promise.resolve()
    const one = <T>(fn: () => Promise<T>): Promise<T> => {
      const r = line.then(fn)
      line = r.catch(() => {})
      return r
    }

    // ---------- switched off ----------

    const isOff = async (name: string) => !!(await db().one("select 1 from switched_off where plugin = $1", [name]))

    ctx.guard(async (c) => {
      if (c.plugin.from === "base") return
      if (await isOff(c.plugin.name)) throw new Refusal("not_running", serverText("server.plugins.isSwitchedOffItsMakerOr", { title: c.plugin.title }))
    })

    ctx.provide("plugins", {
      isOff,
      origin: (name) => {
        const p = lock().plugins[name]
        return p && { from: shown(p), commit: p.commit, ref: p.ref }
      },
    } satisfies PluginsApi)

    // ---------- permissions: what a plugin may do beyond the wall ----------
    // No plugin is trusted more than another. One asks in its manifest ("permissions"); the owner says yes once, on
    // the Approvals page; the wall opens exactly that much, and Activity says so. A permission it stops asking for goes.

    const reachScope = (reaches: readonly string[] = []) => [...new Set(reaches)].sort()
    const grantScope = (permission: string, reaches?: readonly string[]) => JSON.stringify(permission === "local-network" ? reachScope(reaches) : [])
    const granted = async (plugin: string, permission: string, reaches?: readonly string[]) =>
      !!(await db().one("select 1 from permissions where plugin = $1 and permission = $2 and scope = $3", [plugin, permission, grantScope(permission, reaches)]))
    ctx.provide("permissions", { granted })
    const owner = async () => (await people()?.admins())?.find((a) => a.role === "Owner")
    const askPermissions = async (p: PluginInfo) => {
      if (p.from === "base") return
      const manifest = manifestOf(p)
      const wanted = [...new Set(manifest?.permissions ?? [])].sort()
      const reaches = reachScope(manifest?.reaches)
      const had = await db().query<{ permission: string; scope: string | null }>("select permission, scope from permissions where plugin = $1", [p.name])
      for (const h of had) {
        if (!wanted.includes(h.permission as any) || h.scope !== grantScope(h.permission, reaches)) {
          await db().query("delete from permissions where plugin = $1 and permission = $2 and scope is not distinct from $3", [p.name, h.permission, h.scope])
        }
      }
      const missing = wanted.filter((w) => !had.some((h) => h.permission === w && h.scope === grantScope(w, reaches)))
      const signature = JSON.stringify({ missing, reaches })
      const open = await db().one<{ wanted: string; approval: string }>("select wanted, approval from permission_asks where plugin = $1", [p.name])
      const ap = ctx.need<ApprovalsApi>("approvals")
      const who = await owner()
      if (open && open.wanted === signature && missing.length && who && (await ap?.get(open.approval, who))?.state === "waiting") return
      if (open) {
        await ap?.withdraw(open.approval).catch(() => {})
        await db().query("delete from permission_asks where plugin = $1 and approval = $2", [p.name, open.approval])
      }
      if (!ap || !who || !missing.length) return
      const id = await ap.ask({
        tool: "plugins.permit",
        input: { plugin: p.name, permissions: missing, reaches },
        person: who,
        answeredBy: "self",
        via: "person",
        kind: "Plugin",
        title: serverText("server.plugins.let", { title: p.title, value: missing.map((m) => permissionWords(m).split(" (")[0]).join(" and ") }),
        about: `${p.title} asks to ${missing.map((m) => permissionWords(m)).join("; ")}. Addresses: ${reaches.join(", ") || "none"}.`,
      })
      await db().query("insert into permission_asks (plugin, wanted, approval) values ($1, $2, $3) on conflict (plugin) do update set wanted = excluded.wanted, approval = excluded.approval", [p.name, signature, id])
    }
    if (!process.env.SINGULAR_CANDIDATE) ctx.onLoad((p) => askPermissions(p).catch((e) => ctx.log(`asking for ${p.name}'s permissions: ${e?.message ?? e}`)))
    ctx.tool("permit", {
      does: "Edit",
      about: "The owner's yes to what a plugin asks for beyond the wall (its manifest's permissions), given on the Approvals page. No tool answers an approval.",
      input: { type: "object", properties: { plugin: { type: "string" }, permissions: { type: "array", items: { type: "string" } }, reaches: { type: "array", items: { type: "string" } } }, required: ["plugin", "permissions"] },
      activity: (i: any) => serverText("server.plugins.let2", { plugin: find(i.plugin)?.title ?? i.plugin, value: (i.permissions ?? []).map((m: string) => permissionWords(m)).join(" and ") }),
      run: async (i, c) => {
        if (!c.approved) throw new Refusal("not_allowed", serverText("server.plugins.aPluginSPermissionsAreGiven"))
        if (c.person.role !== "Owner") throw new Refusal("not_allowed", serverText("server.plugins.onlyTheOwnerLetsAPlugin"))
        const p = find(i.plugin)
        if (!p) throw new Refusal("bad_input", serverText("server.plugins.thereIsNoPlugin", { plugin: i.plugin }))
        const manifest = manifestOf(p)
        const reaches = reachScope(manifest?.reaches)
        if (!Array.isArray(i.reaches) || JSON.stringify(i.reaches) !== JSON.stringify(reaches)) throw new Refusal("bad_input", serverText("server.plugins.thePluginSAddressesChangedAnswer"))
        const asked: string[] = manifest?.permissions ?? []
        const give = (i.permissions as string[]).filter((x) => asked.includes(x))
        await db().tx(async (tx) => {
          for (const g of give) await tx.query("insert into permissions (plugin, permission, granted_by, scope) values ($1, $2, $3, $4) on conflict (plugin, permission) do update set scope = excluded.scope, granted_by = excluded.granted_by, granted_at = now()", [p.name, g, c.person.id, grantScope(g, reaches)])
          await tx.query("delete from permission_asks where plugin = $1 and approval = $2", [p.name, c.approved!.id])
        })
        return { plugin: p.name, permissions: give, message: serverText("server.plugins.mayNow", { title: p.title, value: give.map((g) => permissionWords(g)).join(" and ") }) }
      },
    })

    // An added plugin is pinned: its files match what was copied, or `check` says so.
    ctx.onCheck((p) => {
      const pin = lock().plugins[p.name]
      if (!pin || !p.dir || !fs.existsSync(p.dir)) return []
      if (hashDir(p.sourceDir ?? p.dir) === pin.hash) return []
      return [`plugins/${p.name}/ changed since it was added from ${shown(pin)} at ${pin.commit.slice(0, 7)}. A plugin added from outside changes through its repo: add it again at a newer version. To make it your own instead, take its line out of ${brand.lock}.`]
    })

    // ---------- the repo ----------

    const git = (args: string[]) => run("git", args, { cwd: ctx.root, timeout: 60_000, maxBuffer: 8 << 20 })
    const inGit = async () => {
      try {
        return (await git(["rev-parse", "--show-toplevel"])).stdout.trim().length > 0
      } catch {
        return false
      }
    }
    /** Commit these paths (only these) under the person's name. Undefined when this is no git repository. */
    const commit = async (paths: string[], message: string, person: Person): Promise<string | undefined> => {
      if (!(await inGit())) return undefined
      const tracked = async (p: string) => (await git(["ls-files", "--", p])).stdout.trim().length > 0
      const keep: string[] = []
      for (const p of paths) if (fs.existsSync(path.join(ctx.root, p)) || (await tracked(p))) keep.push(p)
      if (!keep.length) return undefined
      await git(["add", "-A", "--", ...keep])
      const staged = (await git(["diff", "--cached", "--name-only", "--", ...keep])).stdout.split("\n").filter(Boolean)
      if (!staged.length) return undefined
      const who = async (k: string) => {
        try {
          return (await git(["config", k])).stdout.trim()
        } catch {
          return ""
        }
      }
      const id = (await who("user.name")) && (await who("user.email")) ? [] : ["-c", `user.name=${brand.name}`, "-c", `user.email=${brand.command}@localhost`]
      const email = await people()?.emailOf(person.id)
      // The person at the computer in dev signs with the repo's own git name.
      const author = email && person.name && !email.endsWith("@localhost") ? ["--author", `${person.name.replace(/[<>]/g, "")} <${email}>`] : []
      await git([...id, "commit", "-q", "-m", message, ...author, "--", ...staged])
      return (await git(["rev-parse", "HEAD"])).stdout.trim()
    }

    const change = async (person: Person, apply: (dir: string) => void, paths: string[], message: string) => {
      apply(ctx.root)
      const sha = await commit(paths, message, person)
      return sha ? { commit: sha } : {}
    }

    const rel = (dir: string) => path.relative(ctx.root, dir).split(path.sep).join("/")

    /**
     * A throwaway copy of the repo with a change in it, checked as `singular check` would: the manifest against the
     * code on a fresh database, then the plugin's own checks. Nothing in the repo changes.
     */
    const checkCopy = async (change: (copy: string) => void, names: string[]): Promise<string[]> => {
      const copy = fs.mkdtempSync(path.join(os.tmpdir(), `${brand.command}-staged-`))
      try {
        fs.cpSync(ctx.root, copy, { recursive: true, filter: (src) => ![".git", "node_modules", brand.dir].includes(path.relative(ctx.root, src).split(path.sep)[0]!) })
        if (fs.existsSync(path.join(ctx.root, "node_modules"))) fs.symlinkSync(path.join(ctx.root, "node_modules"), path.join(copy, "node_modules"), "dir")
        change(copy)
        const r = await checkRepo(copy, names)
        if (r.fatal) return [r.fatal]
        const out: string[] = []
        for (const p of r.plugins) {
          for (const l of p.problems) out.push(`${p.name}: ${l}`)
          if (p.checks && !p.checks.ok) out.push(`${p.name}: its own checks failed:`, ...failing(p.checks.output))
        }
        return out
      } finally {
        fs.rmSync(copy, { recursive: true, force: true })
      }
    }

    // ---------- the Plugins page ----------

    const words = (names: string[]) => (names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`)

    const list = async (person: Person, local: boolean) => {
      const developer = local && ctx.mode === "dev"
      const rows: Row[] = []
      const pins = lock().plugins
      for (const p of own()) {
        const shared = p.state === "running" ? await mayUse(person, p.name) : isAdmin(person)
        if (!shared && !isAdmin(person)) continue
        const s = await people()?.shareOf(p.name)
        const maker = s?.maker
        const mine = maker?.id === person.id
        const makerName = mine ? "you" : (maker?.name ?? "someone who has left")
        const pin = pins[p.name]
        const m = manifestOf(p)
        const reaches = m?.reaches?.length ? `Reaches ${words(m.reaches)}.` : "Reaches nothing outside."
        let line: string
        if (!shared) line = `Not shared with you. Made by ${makerName}. ${reaches} Ask ${makerName} to open it.`
        else {
          const made = pin ? `Added by ${makerName} from ${shown(pin)}.` : `Made by ${makerName}.`
          let reach = ""
          if (s?.general === "business") reach = `Anyone at ${business()}.`
          else if (s?.general === "link") reach = "Anyone with the link."
          else {
            const names = [...(s?.people ?? []).filter((x) => x.id !== maker?.id && x.id !== person.id).map((x) => x.name), ...(maker && maker.id !== person.id ? [maker.name] : [])]
            const youIn = mine || (s?.people ?? []).some((x) => x.id === person.id)
            reach = names.length ? `Invited: ${words([...names, ...(youIn ? ["you"] : [])])}.` : youIn ? "Only you." : ""
          }
          line = p.state === "failed" ? `${made} It did not load: ${p.problem}` : `${m?.about ?? ""} ${made} ${reach}`.trim()
        }
        rows.push({ name: p.name, title: p.title, ...(m?.icon ? { icon: m.icon } : {}), ...(m?.category ? { category: m.category } : {}), line, on: !(await isOff(p.name)), shared, state: p.state, maySwitch: developer && (mine || isAdmin(person)), mayRemove: developer && (mine || isAdmin(person)), ...(maker ? { maker: mine ? "you" : maker.name } : {}), from: pin ? shown(pin) : "built here" })
      }
      return { business: business(), rows, count: rows.filter((r) => r.shared).length, fresh: own().length === 0, mayAdd: developer && person.role !== "Guest", mayBrowse: !!process.env.SINGULAR_BROWSE_URL && developer && person.role !== "Guest" }
    }

    const setSwitch = async (person: Person, name: unknown, on: unknown) => {
      const p = find(name)
      if (!p || p.from === "base") throw new Refusal("bad_input", serverText("server.plugins.thereIsNoPluginToSwitch", { name }))
      if (!(await mayManage(person, p.name))) throw new Refusal("not_allowed", serverText("server.plugins.onlyItsMakerAndAdminsCan"))
      if (on) await db().query("delete from switched_off where plugin = $1", [p.name])
      else await db().query("insert into switched_off (plugin, by_member) values ($1, $2) on conflict (plugin) do nothing", [p.name, person.id])
      return { plugin: p.name, on: !!on, message: on ? serverText("server.plugins.isOnAgain", { title: p.title }) : serverText("server.plugins.isSwitchedOffItLeftThe", { title: p.title }) }
    }

    // ---------- Browse ----------

    type Listed = { repo: string; name: string; about: string; by: string; stars: number }

    const browse = async (person: Person, refresh: boolean) => {
      if (person.role === "Guest") throw new Refusal("not_allowed", serverText("server.plugins.aGuestCannotAddPlugins"))
      const browseUrl = process.env.SINGULAR_BROWSE_URL
      if (!browseUrl) return { list: [], topic: brand.topic }
      const had = await db().one<{ list: Listed[]; at: string }>("select list, at from browse where id = 1")
      const age = had ? Date.now() - +new Date(had.at) : Infinity
      let list = had?.list
      let at = had ? new Date(had.at).toISOString() : undefined
      let problem: string | undefined
      if (!had || refresh || age > BROWSE_FRESH) {
        try {
          const r = await fetch(browseUrl, { headers: { accept: "application/vnd.github+json", "user-agent": brand.command }, signal: AbortSignal.timeout(10_000) })
          if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? "the code host asks to wait a while" : `the code host answered ${r.status}`)
          const body: any = await r.json()
          const items: any[] = Array.isArray(body?.items) ? body.items : []
          list = items
            .filter((x) => typeof x?.full_name === "string" && !x.private)
            .map((x) => ({ repo: x.full_name, name: titleOf(String(x.name ?? x.full_name.split("/")[1])), about: String(x.description ?? "").slice(0, 300), by: String(x.owner?.login ?? x.full_name.split("/")[0]), stars: Number(x.stargazers_count ?? 0) }))
          at = new Date().toISOString()
          await db().query("insert into browse (id, list, at) values (1, $1::jsonb, now()) on conflict (id) do update set list = excluded.list, at = excluded.at", [JSON.stringify(list)])
        } catch (e: any) {
          problem = String(e?.message ?? e)
        }
      }
      const pins = Object.entries(lock().plugins)
      const shownList = (list ?? []).map((x) => {
        const here = pins.find(([, p]) => p.repo.toLowerCase() === x.repo.toLowerCase())
        return { ...x, ...(here ? { added: here[0] } : {}) }
      })
      if (!list) return { offline: true, list: [], message: serverText("server.plugins.thePluginListCanTBe"), why: problem, topic: brand.topic }
      return { list: shownList, at, topic: brand.topic, ...(problem ? { stale: true, message: serverText("server.plugins.thePluginListCanTBe2"), why: problem } : {}) }
    }

    // ---------- adding from a repo ----------

    const parts = (dir: string) => {
      const out: string[] = []
      const n = (k: number, one: string, many = one + "s") => (k === 1 ? `a ${one}` : `${k} ${many}`)
      const views = viewFiles(dir).length
      if (views) out.push(n(views, "screen"))
      const tools = toolFiles(dir).size
      if (tools) out.push(n(tools, "tool"))
      const mig = path.join(dir, "migrations")
      const tables = fs.existsSync(mig) ? fs.readdirSync(mig).filter((f) => f.endsWith(".sql")).reduce((k, f) => k + (fs.readFileSync(path.join(mig, f), "utf8").match(/\bcreate\s+table\b/gi)?.length ?? 0), 0) : 0
      if (tables) out.push(n(tables, "table"))
      const trig = path.join(dir, "triggers")
      const triggers = fs.existsSync(trig) ? fs.readdirSync(trig).filter((f) => /\.(ts|js|mjs)$/.test(f)).length : 0
      if (triggers) out.push(n(triggers, "trigger"))
      const sk = path.join(dir, "skills")
      if (fs.existsSync(sk) && fs.readdirSync(sk).length) out.push(n(fs.readdirSync(sk).length, "skill"))
      const s = out.join(", ")
      return s ? s[0]!.toUpperCase() + s.slice(1) : "Nothing yet"
    }

    function portableLabels(files: Iterable<string>, read: (file: string) => string | undefined) {
      const labels: string[] = []
      for (const file of [...files].filter((f) => /^portable\/[a-z][a-z0-9_-]*\.json$/.test(f)).sort()) {
        const text = read(file)
        if (text === undefined) continue
        let tool: { grants?: unknown; does?: string; asks?: boolean } | null
        try { tool = JSON.parse(text) } catch { throw new Refusal("failed_check", `${file} must contain valid tool metadata.`) }
        if (!Array.isArray(tool?.grants) || !tool.grants.every((g: unknown) => typeof g === "string")) throw new Refusal("failed_check", `${file} needs a grants list.`)
        labels.push(`${file.slice(0, -5)} (${tool.does}; grants: ${tool.grants.join(", ") || "none"}${tool.asks ? "; asks first" : ""})`)
      }
      return labels
    }

    /** Fetch a repo and say what adding it brings, without adding anything. */
    const look = async (person: Person, given: unknown) => {
      if (person.role === "Guest") throw new Refusal("not_allowed", serverText("server.plugins.aGuestCannotAddPlugins"))
      const { spec, commit: sha, found } = await fetchFound(given)
      const pins = lock().plugins
      return {
        repo: spec.repo,
        from: shown(spec),
        commit: sha,
        by: spec.owner,
        ...(found.pack ? { pack: found.pack } : {}),
        plugins: found.plugins.map((f) => {
          const m = readManifest(f.dir)
          const there = find(m.name)
          const pin = pins[m.name]
          return {
            name: m.name,
            title: m.title,
            about: m.about,
            parts: parts(f.dir),
            reaches: m.reaches?.length ? words(m.reaches) : "Nothing outside",
            ...(there ? { here: pin && pin.repo === spec.repo ? "update" : "taken" } : {}),
          }
        }),
        ...(person.role === "Member" ? { asks: "An admin says yes first: it is code written outside." } : {}),
      }
    }

    const fetchFound = async (given: unknown) => {
      let spec: Spec
      try {
        spec = parseSpec(given)
      } catch (e: any) {
        throw new Refusal("bad_input", e.message)
      }
      try {
        const { dir, commit: sha } = await fetchRepo(spec, cache)
        const found = pluginsIn(dir, spec)
        for (const f of found.plugins) {
          try {
            readManifest(f.dir)
          } catch (e: any) {
            throw new HostError(`${f.folder || spec.repo}: ${e.message}`)
          }
        }
        return { spec, dir, commit: sha, found }
      } catch (e: any) {
        if (e instanceof HostError) throw new Refusal("failed", e.message)
        throw e
      }
    }

    const installCard = ({ spec, found, commit: sha }: Awaited<ReturnType<typeof fetchFound>>) => {
      const what = found.pack?.title || (found.plugins.length === 1 ? readManifest(found.plugins[0]!.dir).title : `${found.plugins.length} plugins`)
      const permissions = found.plugins.map((p) => ({ ...p, m: readManifest(p.dir) })).filter((it) => it.m.runtime === "portable-v1").flatMap((it) => {
        const snap = snapshot(it.dir, ctx.root, "portable-v1")
        try {
          return portableLabels(listFiles(snap.dir), (f) => fs.readFileSync(path.join(snap.dir, f), "utf8")).map((label) => it.m.name + "/" + label)
        } finally { fs.rmSync(snap.home, { recursive: true, force: true }) }
      })
      return {
        kind: "Add plugin",
        title: serverText("server.plugins.addFromOutside", { what }),
        about: `Install ${what} from ${shown(spec)} at commit ${sha.slice(0, 12)}.${permissions.length ? "\n" + permissions.join("\n") : ""}`,
        input: { repo: `${spec.repo}${spec.folder ? `/${spec.folder}` : ""}@${sha}` },
      }
    }

    const add = async (person: Person, given: unknown, approved?: Approved) => {
      if (person.role === "Guest") throw new Refusal("not_allowed", serverText("server.plugins.aGuestCannotAddPlugins"))
      const fetched = await fetchFound(given)
      const { spec, commit: sha, found } = fetched
      const pins = lock().plugins
      const items = found.plugins.map((f) => ({ ...f, m: readManifest(f.dir) }))
      for (const it of items) {
        const there = find(it.m.name)
        if (baseNames().includes(it.m.name) || RESERVED.includes(it.m.name)) throw new Refusal("bad_input", serverText("server.plugins.isNamedWhichKeepsForItself", { title: it.m.title, name: it.m.name, name1: brand.name }))
        if (there && !(pins[it.m.name]?.repo === spec.repo)) throw new Refusal("bad_input", serverText("server.plugins.hasAPluginNamedAlreadyRemove", { business: business(), name: it.m.name }))
        if (there && !(await mayManage(person, it.m.name))) throw new Refusal("not_allowed", serverText("server.plugins.isHereAlreadyOnlyItsMaker", { title: there.title }))
      }
      const what = found.pack?.title || (items.length === 1 ? items[0]!.m.title : `${items.length} plugins`)
      // Outside code: a Member's Add asks an admin first.
      if (person.role === "Member" && !(approved && isAdmin(approved.by))) {
        const approvals = ctx.need<ApprovalsApi>("approvals")
        if (!approvals) throw new Refusal("not_allowed", serverText("server.plugins.addingCodeWrittenOutsideNeedsAn"))
        const id = await approvals.ask({ ...installCard(fetched), tool: "plugins.add", person, answeredBy: "admins", via: "person" })
        return { waitingForApproval: true, id, message: serverText("server.plugins.anAdminSaysYesFirstIs", { what, business: business() }) }
      }
      return one(async () => {
        const problems = await checkCopy(
          (copy) => {
            const c = JSON.parse(fs.readFileSync(path.join(copy, brand.config), "utf8"))
            for (const it of items) {
              copyDir(it.dir, path.join(copy, "plugins", it.m.name))
              if (!c.plugins.includes(`./plugins/${it.m.name}`)) c.plugins.push(`./plugins/${it.m.name}`)
            }
            fs.writeFileSync(path.join(copy, brand.config), JSON.stringify(c, null, 2))
          },
          items.map((it) => it.m.name),
        )
        if (problems.length) throw new Refusal("failed_check", serverText("server.plugins.nothingWasAddedDidNotPass", { what }), { lines: problems })
        const paths: string[] = [brand.config, brand.lock, ...items.map((it) => `plugins/${it.m.name}`)]
        const apply = (root: string) => {
          const l: Lock = readLock(root, version())
          const c = JSON.parse(fs.readFileSync(configPath(root), "utf8"))
          for (const it of items) {
            const to = path.join(root, "plugins", it.m.name)
            copyDir(it.dir, to)
            if (!c.plugins.includes(`./plugins/${it.m.name}`)) c.plugins.push(`./plugins/${it.m.name}`)
            l.plugins[it.m.name] = { repo: spec.repo, folder: it.folder, ref: spec.ref, commit: sha, hash: hashDir(to), ...(found.pack ? { pack: spec.repo } : {}) }
          }
          fs.writeFileSync(configPath(root), JSON.stringify(c, null, 2) + "\n")
          writeLock(root, l)
        }
        const before = new Set(items.filter((it) => find(it.m.name)).map((it) => it.m.name))
        const done = await change(person, apply, paths, `Add ${what} from ${shown(spec)} at ${sha.slice(0, 7)}`)
        // For a plugin added from outside, its maker is whoever added it.
        for (const it of items) if (!before.has(it.m.name)) await people()?.setMaker(it.m.name, person.id)
        const sha2 = done.commit
        await ctx.sync()
        for (const n of before) await ctx.reload(n)
        return {
          added: items.map((it) => {
            const p = find(it.m.name)
            return { name: it.m.name, title: it.m.title, state: p?.state ?? "failed", ...(p?.problem ? { problem: p.problem } : {}) }
          }),
          from: shown(spec),
          pinned: sha,
          ...(sha2 ? { commit: sha2 } : {}),
          message: serverText("server.plugins.isInPinnedToAndYours", { what, business: business(), value: sha.slice(0, 7) }),
        }
      })
    }

    // ---------- removing ----------

    const remove = async (person: Person, name: unknown, alsoData: unknown) => {
      const p = find(name)
      if (!p) throw new Refusal("bad_input", serverText("server.plugins.thereIsNoPlugin2", { name }))
      if (p.from === "base") throw new Refusal("bad_input", serverText("server.plugins.isPartOfTheBasePack", { title: p.title, config: brand.config }))
      if (!(await mayManage(person, p.name))) throw new Refusal("not_allowed", serverText("server.plugins.onlyItsMakerAndAdminsCan2"))
      return one(async () => {
        const pinned = !!lock().plugins[p.name]
        const source = p.sourceDir ?? p.dir
        const inside = source && (source + path.sep).startsWith(ctx.root + path.sep)
        const relDir = inside ? rel(source) : ""
        const apply = (root: string) => {
          const c = JSON.parse(fs.readFileSync(configPath(root), "utf8"))
          c.plugins = (c.plugins as string[]).filter((s) => {
            const t = s.replace(/\/$/, "")
            return !(t === `./plugins/${p.name}` || t === `plugins/${p.name}` || (t.startsWith(".") && path.resolve(root, t) === path.join(root, relDir || "\0")))
          })
          if (c.runtimes) for (const spec of Object.keys(c.runtimes)) if (!c.plugins.includes(spec)) delete c.runtimes[spec]
          fs.writeFileSync(configPath(root), JSON.stringify(c, null, 2) + "\n")
          if (pinned) {
            const l = readLock(root, version())
            delete l.plugins[p.name]
            writeLock(root, l)
          }
          if (relDir) fs.rmSync(path.join(root, relDir), { recursive: true, force: true })
        }
        const done = await change(person, apply, [brand.config, ...(pinned ? [brand.lock] : []), ...(relDir ? [relDir] : [])], `Remove ${p.title}`)
        const sha = done.commit
        await ctx.sync()
        await db().query("delete from drafts where plugin = $1", [p.name])
        await db().query("delete from switched_off where plugin = $1", [p.name])
          if (alsoData) await ctx.need<StorageApi>("storage")?.drop(p.name)
        return {
          removed: p.name,
          dataDeleted: !!alsoData,
          ...(sha ? { commit: sha } : {}),
          message: serverText("server.plugins.isRemovedItsCodeLeftThe", { title: p.title, value: alsoData ? " Its data and files are deleted." : " Its data stays." }),
        }
      })
    }

    // ---------- building through the connection ----------

    type Draft = { path: string; text: string | null; gone: boolean }

    const cleanPath = (given: unknown) => {
      const p = String(given ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "")
      const segs = p.split("/")
      if (!p || p.length > 200 || segs.some((s) => !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(s))) throw new Refusal("bad_input", serverText("server.plugins.isNotAFileInA", { given }))
      return p
    }

    /** The plugin a builder may work on: an existing one of the repo's own, or a new name. */
    const target = async (person: Person, given: unknown, writing: boolean) => {
      if (person.role === "Guest") throw new Refusal("not_allowed", serverText("server.plugins.aGuestCannotBuildPlugins"))
      const name = String(given ?? "").trim()
      if (!NAME.test(name)) throw new Refusal("bad_input", serverText("server.plugins.aPluginSNameIsLower", { given }))
      const p = find(name)
      if (p?.from === "base" || baseNames().includes(name)) throw new Refusal("not_allowed", serverText("server.plugins.isPartOfTheBasePack2", { value: p?.title ?? name, name: brand.name }))
      if (RESERVED.includes(name)) throw new Refusal("bad_input", serverText("server.plugins.isAnAddressTheFrameKeeps", { name, value: RESERVED.join(", ") }))
      const pin = lock().plugins[name]
      if (pin && writing) throw new Refusal("not_allowed", serverText("server.plugins.wasAddedFromItChangesThrough", { value: p?.title ?? name, value1: shown(pin), lock: brand.lock }))
      if (p && !(await mayUse(person, name))) throw new Refusal("not_shared", serverText("server.plugins.isNotSharedWithYouAsk", { title: p.title }))
      if (p?.runtime === "application-v1" && writing) throw new Refusal("not_allowed", "Edit pinned application code through the reviewed deployment repository.")
      const dir = p?.sourceDir ?? (p?.dir || path.join(ctx.root, "plugins", name))
      if (!(dir + path.sep).startsWith(ctx.root + path.sep)) throw new Refusal("not_allowed", serverText("server.plugins.livesOutsideThisRepo", { value: p?.title ?? name }))
      return { name, p, dir, isNew: !p }
    }

    const draftsOf = (member: string, name: string) => db().query<Draft>("select path, text, gone from drafts where member = $1 and plugin = $2 order by path", [member, name])

    const readFile = async (person: Person, given: unknown, file: unknown) => {
      const t = await target(person, given, false)
      const drafts = await draftsOf(person.id, t.name)
      if (file === undefined || file === null || file === "") {
        const files = new Map<string, { path: string; size: number; draft?: string }>()
        for (const f of listFiles(t.dir)) files.set(f.split(path.sep).join("/"), { path: f.split(path.sep).join("/"), size: fs.statSync(path.join(t.dir, f)).size })
        for (const d of drafts) {
          if (d.gone) {
            if (files.has(d.path)) files.set(d.path, { ...files.get(d.path)!, draft: "removed" })
          } else files.set(d.path, { path: d.path, size: Buffer.byteLength(d.text ?? ""), draft: files.has(d.path) ? "changed" : "new" })
        }
        return {
          plugin: t.name,
          isNew: t.isNew && !fs.existsSync(t.dir),
          files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
          ...(drafts.length ? { draft: `${drafts.length} file${drafts.length === 1 ? "" : "s"} in your draft, not saved yet: plugins.save checks them and puts them in the repo.` } : {}),
          ...(t.isNew && !fs.existsSync(t.dir) ? { note: `There is no plugin "${t.name}" yet: write its plugin.json and one view, then plugins.save. It starts private to you.` } : {}),
        }
      }
      const p = cleanPath(file)
      const d = drafts.find((x) => x.path === p)
      if (d?.gone) throw new Refusal("bad_input", serverText("server.plugins.isRemovedInYourDraft", { p }))
      if (d) return { plugin: t.name, path: p, text: d.text, draft: true }
      const abs = path.join(t.dir, p)
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Refusal("bad_input", serverText("server.plugins.hasNoFile", { name: t.name, p }))
      const buf = fs.readFileSync(abs)
      if (buf.length > MAX_FILE || buf.includes(0)) return { plugin: t.name, path: p, size: buf.length, note: "Not a text file, or too big to read here." }
      return { plugin: t.name, path: p, text: buf.toString("utf8") }
    }

    const writeFile = async (person: Person, given: unknown, file: unknown, text: unknown) => {
      const t = await target(person, given, true)
      const p = cleanPath(file)
      const body = String(text ?? "")
      if (Buffer.byteLength(body) > MAX_FILE) throw new Refusal("bad_input", serverText("server.plugins.isTooBigAtMostKb", { p, value: MAX_FILE / 1024 }))
      const count = (await db().one<{ n: number }>("select count(*)::int as n from drafts where member = $1 and plugin = $2", [person.id, t.name]))!.n
      if (count >= MAX_FILES) throw new Refusal("bad_input", serverText("server.plugins.yourDraftOfHasFilesAlready", { name: t.name, MAX_FILES }))
      await db().query("insert into drafts (member, plugin, path, text, gone) values ($1, $2, $3, $4, false) on conflict (member, plugin, path) do update set text = excluded.text, gone = false, at = now()", [person.id, t.name, p, body])
      return { plugin: t.name, path: p, saved: false, message: serverText("server.plugins.inYourDraftOfPluginsSave", { name: t.name }) }
    }

    const removeFile = async (person: Person, given: unknown, file: unknown) => {
      const t = await target(person, given, true)
      const p = cleanPath(file)
      const inRepo = fs.existsSync(path.join(t.dir, p))
      if (inRepo) await db().query("insert into drafts (member, plugin, path, text, gone) values ($1, $2, $3, null, true) on conflict (member, plugin, path) do update set text = null, gone = true, at = now()", [person.id, t.name, p])
      else {
        const r = await db().query("delete from drafts where member = $1 and plugin = $2 and path = $3 returning path", [person.id, t.name, p])
        if (!r.length) throw new Refusal("bad_input", serverText("server.plugins.hasNoFile", { name: t.name, p }))
      }
      return { plugin: t.name, path: p, saved: false, message: inRepo ? serverText("server.plugins.removedInYourDraftOfPlugins", { name: t.name }) : serverText("server.plugins.takenOutOfYourDraft") }
    }

    const discard = async (person: Person, given: unknown) => {
      const name = String(given ?? "")
      const r = await db().query("delete from drafts where member = $1 and plugin = $2 returning path", [person.id, name])
      return { plugin: name, discarded: r.length }
    }

    /** A draft on a copy of the repo: the manifest names its folder and every check passes, or failed_check with the lines. */
    const checkDraft = async (t: { name: string; dir: string; isNew: boolean; p?: PluginInfo }, drafts: Draft[]) => {
      const title = t.p?.title ?? t.name
      const relDir = rel(t.dir)
      const apply = (root: string) => {
        const dir = path.join(root, relDir)
        for (const d of drafts) {
          const f = path.join(dir, d.path)
          if (d.gone) {
            fs.rmSync(f, { force: true })
            // A folder its last file left goes too (a skill's folder with no SKILL.md would fail the checks), as in git.
            for (let up = path.dirname(f); up.startsWith(dir + path.sep) && fs.existsSync(up) && !fs.readdirSync(up).length; up = path.dirname(up)) fs.rmdirSync(up)
          } else {
            fs.mkdirSync(path.dirname(f), { recursive: true })
            fs.writeFileSync(f, d.text ?? "")
          }
        }
        if (t.isNew) {
          const c = JSON.parse(fs.readFileSync(path.join(root, brand.config), "utf8"))
          if (!c.plugins.includes(`./${relDir}`)) c.plugins.push(`./${relDir}`)
          fs.writeFileSync(path.join(root, brand.config), JSON.stringify(c, null, 2) + "\n")
        }
      }
      // The manifest's name is the folder's.
      const mText = drafts.find((d) => d.path === "plugin.json")?.text ?? (fs.existsSync(path.join(t.dir, "plugin.json")) ? fs.readFileSync(path.join(t.dir, "plugin.json"), "utf8") : undefined)
      if (mText === undefined) throw new Refusal("failed_check", serverText("server.plugins.needsAPluginJson", { name: t.name }), { lines: [`plugin.json is missing: { "name": "${t.name}", "title": "…", "about": "…" }`] })
      try {
        const m = JSON.parse(mText)
        if (m?.name !== t.name) throw new Refusal("failed_check", serverText("server.plugins.pluginJsonNamesItAndIts", { name: m?.name, name1: t.name }), { lines: [`plugin.json: "name" must be "${t.name}".`] })
      } catch (e: any) {
        if (e instanceof Refusal) throw e
        throw new Refusal("failed_check", serverText("server.plugins.pluginJsonIsNotValidJson"), { lines: [`plugin.json: ${e.message}`] })
      }
      const problems = await checkCopy(apply, [t.name])
      if (problems.length) throw new Refusal("failed_check", serverText("server.plugins.notSavedDidNotPassIts", { title }), { lines: problems })
      return apply
    }

    /** A draft checked without running any of it: the manifest, the SQL, that each file reads, no link out. */
    const checkDraftStatic = async (t: { name: string; dir: string }, drafts: Draft[]) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${brand.command}-draft-`))
      try {
        const dir = path.join(tmp, t.name)
        if (fs.existsSync(t.dir)) fs.cpSync(t.dir, dir, { recursive: true, verbatimSymlinks: true })
        else fs.mkdirSync(dir)
        for (const d of drafts) {
          const f = path.join(dir, d.path)
          if (d.gone) fs.rmSync(f, { force: true })
          else {
            fs.mkdirSync(path.dirname(f), { recursive: true })
            fs.writeFileSync(f, d.text ?? "")
          }
        }
        const problems = (await checkStatic(dir)).map((l) => `${t.name}: ${l}`)
        if (problems.length) throw new Refusal("failed_check", serverText("server.plugins.notSavedDidNotPassIts2", { name: t.name }), { lines: problems })
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
      }
    }

    /** A draft's fingerprint: an agent's save is asked for this exact draft, and runs only while it is the same. */
    const draftHash = (drafts: Draft[]) => createHash("sha256").update(JSON.stringify(drafts.map((d) => [d.path, d.gone, d.text]))).digest("hex").slice(0, 32)

    /**
     * The card for an agent's save: every file it changes, each tool's label, the accounts it names and the addresses it
     * reaches, as the plugin will be once saved. Pinned to the draft's fingerprint.
     */
    const saveCard = async (person: Person, given: unknown, note: unknown) => {
      const t = await target(person, given, true)
      const drafts = await draftsOf(person.id, t.name)
      if (!drafts.length) throw new Refusal("bad_input", serverText("server.plugins.nothingToSaveYourDraftOf", { name: t.name }))
      // What can be checked without running any of its code, first: the person is asked only about a draft that reads.
      // Its code (loading its tools, its own checks) runs only after the yes, in the wall.
      await checkDraftStatic(t, drafts)
      const textOf = (f: string) => {
        const d = drafts.find((x) => x.path === f)
        if (d) return d.gone ? undefined : (d.text ?? "")
        const abs = path.join(t.dir, f)
        return fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : undefined
      }
      const files = new Set([...(fs.existsSync(t.dir) ? listFiles(t.dir).map((f) => f.split(path.sep).join("/")) : []), ...drafts.map((d) => d.path)])
      const lines = [`Files: ${drafts.map((d) => `${d.path} (${d.gone ? "removed" : fs.existsSync(path.join(t.dir, d.path)) ? "changed" : "new"})`).join(", ")}`]
      const tools = [...files].filter((f) => /^(tools|triggers)\/[^/]+\.(ts|js|mts|mjs)$/.test(f) && textOf(f) !== undefined).map((f) => `${f.replace(/\.[^.]+$/, "")} (${/does:\s*["'`](\w+)["'`]/.exec(textOf(f)!)?.[1] ?? "no label"})`)
      tools.push(...portableLabels(files, textOf))
      if (tools.length) lines.push(`Tools and triggers: ${tools.join(", ")}`)
      let m: Partial<Manifest> = {}
      try {
        m = JSON.parse(textOf("plugin.json") ?? "{}")
      } catch {}
      lines.push(`Accounts: ${m.accounts?.length ? m.accounts.join(", ") : "none"}`)
      lines.push(`Reaches: ${m.reaches?.length ? m.reaches.join(", ") : "nothing outside"}`)
      if ([...files].some((f) => f.startsWith("wraps/"))) lines.push("Wraps an outside service (wraps/)")
      if (note) lines.push(`Message: ${String(note).slice(0, 200)}`)
      const title = t.p?.title ?? m.title ?? t.name
      return {
        kind: "Code",
        title: serverText("server.plugins.save", { value: t.isNew ? "the new plugin" : "a change to", title }),
        about: `Your agent wrote code that runs inside the business once saved.\n${lines.join("\n")}`,
        input: { plugin: t.name, ...(note ? { message: String(note) } : {}), draft: draftHash(drafts) },
      }
    }

    const save = async (person: Person, given: unknown, note: unknown, approved?: Approved, pinned?: unknown) => {
      const t = await target(person, given, true)
      const drafts = await draftsOf(person.id, t.name)
      if (!drafts.length) throw new Refusal("bad_input", serverText("server.plugins.nothingToSaveYourDraftOf", { name: t.name }))
      // Said yes to one draft: it runs only while the draft is that one.
      if (pinned !== undefined && pinned !== draftHash(drafts)) throw new Refusal("declined", serverText("server.plugins.notSavedTheDraftOfChanged", { name: t.name }))
      const title = t.p?.title ?? t.name
      // Changing a plugin someone else made needs that maker's or an admin's yes.
      if (!t.isNew) {
        const maker = await makerOf(t.name)
        const mine = maker?.id === person.id
        const yes = approved && (isAdmin(approved.by) || approved.by.id === maker?.id)
        if (!mine && !isAdmin(person) && !yes) {
          const approvals = ctx.need<ApprovalsApi>("approvals")
          if (!approvals) throw new Refusal("not_allowed", serverText("server.plugins.wasMadeByChangingItNeeds", { title, value: maker?.name ?? "someone else" }))
          const id = await approvals.ask({
            tool: "plugins.save",
            input: { plugin: t.name, ...(note ? { message: String(note) } : {}), draft: draftHash(drafts) },
            person,
            answeredBy: "maker",
            maker: maker?.id,
            via: "agent",
            kind: "Change",
            title: serverText("server.plugins.saveSChangeTo", { name: person.name, title }),
            about: (await saveCard(person, given, note)).about,
          })
          return { waitingForApproval: true, id, message: serverText("server.plugins.wasMadeByTheyOrAn", { title, value: maker?.name ?? "someone else" }) }
        }
      }
      return one(async () => {
        const apply = await checkDraft(t, drafts)
        const relDir = rel(t.dir)
        const message = note ? String(note).slice(0, 200) : t.isNew ? `Make ${title}` : `Change ${title}`
        const done = await change(person, apply, [relDir, ...(t.isNew ? [brand.config] : [])], message)
        if (t.isNew) await people()?.setMaker(t.name, person.id)
        await db().query("delete from drafts where member = $1 and plugin = $2", [person.id, t.name])
        const sha = done.commit
        if (t.isNew) await ctx.sync()
        const loaded = find(t.name) ? await ctx.reload(t.name) : undefined
        return {
          plugin: t.name,
          saved: true,
          ...(sha ? { commit: sha } : {}),
          state: loaded?.state ?? "failed",
          ...(loaded?.problem ? { problem: loaded.problem } : {}),
          message:
            loaded?.state === "running"
              ? serverText("server.plugins.isSavedAndLoaded", { title: loaded.title, value: sha ? ` (commit ${sha.slice(0, 7)})` : "", value1: t.isNew ? " It is private to you until you share it." : "" })
              : serverText("server.plugins.savedButItDidNotLoad", { value: loaded?.problem ?? "unknown" }),
        }
      })
    }

    // ---------- earlier versions ----------

    /** A plugin's saves in the repo, newest first: each commit that changed its folder. */
    const versions = async (person: Person, given: unknown) => {
      const t = await target(person, given, false)
      if (!t.p) throw new Refusal("bad_input", serverText("server.plugins.thereIsNoPlugin2", { name: t.name }))
      if (!(await inGit())) return { plugin: t.name, versions: [], message: serverText("server.plugins.thisRepoIsNotInGit") }
      const out = (await git(["log", "-n", "30", "--format=%H%x09%an%x09%aI%x09%s", "--", rel(t.dir)])).stdout.split("\n").filter(Boolean)
      return {
        plugin: t.name,
        versions: out.map((l, i) => {
          const [commit, by, at, ...m] = l.split("\t")
          return { commit: commit!, short: commit!.slice(0, 7), by: by!, at: at!, message: m.join("\t"), ...(i === 0 ? { now: true } : {}) }
        }),
      }
    }
    /** The plugin's files at an earlier save, against now: what rolling back writes and removes. */
    const filesAt = async (t: { name: string; dir: string }, to: string) => {
      const relDir = rel(t.dir)
      const then = (await git(["ls-tree", "-r", "--name-only", to, "--", relDir])).stdout.split("\n").filter(Boolean)
      if (!then.length) throw new Refusal("bad_input", serverText("server.plugins.hadNoFilesAt", { name: t.name, value: to.slice(0, 7) }))
      const write: { path: string; text: string }[] = []
      for (const f of then) write.push({ path: f.slice(relDir.length + 1), text: (await git(["show", `${to}:${f}`])).stdout })
      const now = fs.existsSync(t.dir) ? listFiles(t.dir).map((f) => f.split(path.sep).join("/")) : []
      const gone = now.filter((f) => !write.some((w) => w.path === f))
      const changed = write.filter((w) => {
        const abs = path.join(t.dir, w.path)
        return !fs.existsSync(abs) || fs.readFileSync(abs, "utf8") !== w.text
      })
      return { write, gone, changed }
    }
    const pickVersion = async (person: Person, given: unknown, to: unknown) => {
      const v = await versions(person, given)
      const want = String(to ?? "").trim().toLowerCase()
      const hit = want.length >= 4 ? v.versions.find((x) => x.commit.startsWith(want)) : undefined
      if (!hit) throw new Refusal("bad_input", serverText("server.plugins.hasNoSavePluginsVersionsLists", { plugin: v.plugin, to, value: v.versions.slice(0, 5).map((x) => x.short).join(", ") || "none" }))
      if (hit.now) throw new Refusal("bad_input", serverText("server.plugins.isAtAlready", { plugin: v.plugin, short: hit.short }))
      return hit
    }
    const rollCard = async (person: Person, given: unknown, to: unknown) => {
      const t = await target(person, given, true)
      const v = await pickVersion(person, given, to)
      const f = await filesAt(t, v.commit)
      const title = t.p?.title ?? t.name
      return {
        kind: "Code",
        title: serverText("server.plugins.rollBackTo", { title, short: v.short }),
        about: `${title}'s code goes back to the save of ${v.at.slice(0, 10)} by ${v.by}: "${v.message}". A new save, checked first; its data stays as it is.\nFiles: ${[...f.changed.map((x) => `${x.path} (back)`), ...f.gone.map((x) => `${x} (removed)`)].join(", ").slice(0, 600) || "none differ"}`,
        input: { plugin: t.name, to: v.commit },
      }
    }
    const rollBack = async (person: Person, given: unknown, to: unknown, approved?: Approved) => {
      const t = await target(person, given, true)
      const v = await pickVersion(person, given, to)
      if ((await draftsOf(person.id, t.name)).length) throw new Refusal("bad_input", serverText("server.plugins.youHaveAnUnsavedDraftOf", { name: t.name }))
      const f = await filesAt(t, v.commit)
      if (!f.changed.length && !f.gone.length) return { plugin: t.name, saved: false, message: serverText("server.plugins.isTheSameAsAtAlready", { name: t.p?.title ?? t.name, short: v.short }) }
      for (const w of f.changed) await db().query("insert into drafts (member, plugin, path, text, gone) values ($1, $2, $3, $4, false)", [person.id, t.name, w.path, w.text])
      for (const g of f.gone) await db().query("insert into drafts (member, plugin, path, text, gone) values ($1, $2, $3, null, true)", [person.id, t.name, g])
      try {
        const r: any = await save(person, t.name, `Roll back to ${v.short}: ${v.message}`.slice(0, 200), approved)
        if (r?.waitingForApproval) return r
        return { ...r, rolledBackTo: v.commit }
      } catch (e) {
        // A roll back that fails its checks leaves nothing behind.
        await db().query("delete from drafts where member = $1 and plugin = $2", [person.id, t.name])
        throw e
      }
    }

    // ---------- tools ----------

    const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({ type: "object", properties, required })
    const pluginArg: Schema = { type: "string", description: "The plugin's name, as in its folder plugins/<name>/." }
    const repoArg: Schema = { type: "string", description: "owner/repo on the code host, or owner/repo/folder, with @branch or @tag to pick a version." }
    ctx.tool("list", { does: "View", about: "The Plugins page: each plugin in this Singular, who made it, who has it, and whether it is on; owners and admins also see those not shared with them.", run: (_i, c) => list(c.person, c.via === "person") })
    // A deployed app runs the plugins shipped in its image.
    if (ctx.mode === "real") return
    ctx.tool("browse", {
      does: "View",
      about: "Browse the configured plugin catalog, when the business has one. If it is temporarily unavailable, shows the last list it gave.",
      input: { type: "object", properties: { refresh: { type: "boolean", description: "Ask the code host again now." } } },
      run: (i, c) => browse(c.person, !!i?.refresh),
    })
    ctx.tool("look", { does: "View", about: "What adding a plugin from a repo brings, before adding it: its plugins, their parts, what they reach, the commit it would be pinned to.", input: obj({ repo: repoArg }), run: (i, c) => look(c.person, i.repo) })
    ctx.tool("add", {
      does: "Edit", asks: async (i) => installCard(await fetchFound(i.repo)),
      activity: (i: any, r: any) => (r?.waitingForApproval ? serverText("server.plugins.askedAnAdminToAddThe", { repo: i.repo }) : serverText("server.plugins.addedThePluginFrom", { repo: i.repo })),
      about: `Add a plugin (or a pack of them) made outside, from its repo, pinned to its exact commit in ${brand.lock}. Its checks run first; if one fails, nothing is added. A Member's Add asks an admin first. It starts private to whoever added it.`,
      input: obj({ repo: repoArg }),
      run: (i, c) => add(c.person, i.repo, c.approved),
    })
    ctx.tool("switch", { does: "Edit", asks: true,
      activity: (i: any) => serverText("server.plugins.switched", { plugin: find(i.plugin)?.title ?? i.plugin, value: i.on ? "on" : "off" }), about: "Switch a plugin off (out of the sidebar for everyone, its tools stop, its data stays) or on again. Its maker and admins.", input: obj({ plugin: pluginArg, on: { type: "boolean" } }), run: (i, c) => setSwitch(c.person, i.plugin, i.on) })
    ctx.tool("remove", {
      does: "Delete",
      activity: (i: any, r: any) => (r?.waitingForApproval ? serverText("server.plugins.askedToRemove", { plugin: i.plugin }) : serverText("server.plugins.removed", { plugin: i.plugin, value: i.data ? ", with its data and files" : "" })),
      about: "Remove a plugin: its code leaves the repo as a new version, so it can be put back. Its data and files stay unless data is true. Its maker and admins.",
      input: obj({ plugin: pluginArg, data: { type: "boolean", description: "Also delete its data and files." } }, ["plugin"]),
      run: (i, c) => remove(c.person, i.plugin, i.data),
    })
    ctx.tool("read_file", {
      does: "View",
      about: "Read a plugin's files as you see them, your unsaved draft over the repo: without a path, the list of its files. Building a plugin starts here: a new name reads as an empty plugin.",
      input: obj({ plugin: pluginArg, path: { type: "string", description: 'A file in the plugin, like "views/list.tsx". Leave out to list them.' } }, ["plugin"]),
      run: (i, c) => readFile(c.person, i.plugin, i.path),
    })
    ctx.tool("write_file", {
      does: "Edit",
      activity: (i: any) => serverText("server.plugins.wroteInTheirDraftOf", { path: i.path, plugin: i.plugin }),
      about: "Write one whole file of a plugin into your own draft (a new plugin starts this way: plugin.json and one view are all it needs). Nothing changes for anyone until plugins.save.",
      input: obj({ plugin: pluginArg, path: { type: "string" }, text: { type: "string", description: "The whole file." } }),
      run: (i, c) => writeFile(c.person, i.plugin, i.path, i.text),
    })
    ctx.tool("remove_file", { does: "Edit",
      activity: (i: any) => serverText("server.plugins.removedInTheirDraftOf", { path: i.path, plugin: i.plugin }), about: "Remove one file of a plugin in your own draft; plugins.save removes it from the repo.", input: obj({ plugin: pluginArg, path: { type: "string" } }), run: (i, c) => removeFile(c.person, i.plugin, i.path) })
    ctx.tool("discard", { does: "Edit",
      activity: (i: any) => serverText("server.plugins.threwAwayTheirDraftOf", { plugin: i.plugin }), about: "Throw away your unsaved draft of a plugin.", input: obj({ plugin: pluginArg }), run: (i, c) => discard(c.person, i.plugin) })
    ctx.tool("versions", {
      does: "View",
      about: "A plugin's earlier saves, newest first (the first is how it is now): commit, who, when and its message. plugins.roll_back puts one back.",
      input: obj({ plugin: pluginArg }),
      run: (i, c) => versions(c.person, i.plugin),
    })
    ctx.tool("roll_back", {
      does: "Edit",
      activity: (i: any, r: any) => (r?.waitingForApproval ? serverText("server.plugins.askedToRollBack", { plugin: find(i.plugin)?.title ?? i.plugin }) : serverText("server.plugins.rolledBackTo", { plugin: find(i.plugin)?.title ?? i.plugin, value: String(i.to).slice(0, 7) })),
      about: "Put a plugin's code back to an earlier save, in one call: a new save (checked first, committed under your name, loaded), its data left as it is. An agent's roll back waits for its person's yes; one of someone else's plugins asks them or an admin.",
      input: obj({ plugin: pluginArg, to: { type: "string", description: "The save to go back to: its commit, from plugins.versions (7 characters are enough)." } }),
      asks: (i, c) => rollCard(c.person, i.plugin, i.to),
      run: (i, c) => rollBack(c.person, i.plugin, i.to, c.approved),
    })
    ctx.tool("save", {
      does: "Edit",
      activity: (i: any, r: any) => (r?.waitingForApproval ? serverText("server.plugins.askedToSaveAChangeTo", { plugin: find(i.plugin)?.title ?? i.plugin }) : serverText("server.plugins.saved", { plugin: find(i.plugin)?.title ?? i.plugin, value: i.message ? `: ${String(i.message).slice(0, 80)}` : "" })),
      about: "Save your draft of a plugin (an agent's save waits for its person's yes, with every file, tool label, account and address on the card): its checks run (failed_check gives the lines that failed, and the draft is kept), it is committed to the repo under your name, and the answer comes once it is loaded (or says why not). A change to a plugin someone else made asks them or an admin first.",
      input: obj({ plugin: pluginArg, message: { type: "string", description: "What changed, in a few words: the commit's message." }, draft: { type: "string", description: "Set by Singular when an agent's save is asked for: the exact draft the person said yes to." } }, ["plugin"]),
      asks: (i, c) => saveCard(c.person, i.plugin, i.message),
      run: (i, c) => save(c.person, i.plugin, i.message, c.approved, i.draft),
    })
  },
})

/**
 * What a failed check run says went wrong, without the noise: each failing test's name and its error (from the test
 * runner's "failing tests" part, with no stack lines and no totals), else the end of what it printed.
 */
export function failing(output: string): string[] {
  const all = output.replace(/\x1b\[[0-9;]*m/g, "").split("\n")
  const from = all.findIndex((l) => /^\s*✖ failing tests:/.test(l))
  const lines = (from >= 0 ? all.slice(from + 1) : all).filter((l) => l.trim() && !/^\s+at\s/.test(l) && !/^ℹ /.test(l) && !/^\s*(code|generatedMessage|operator):/.test(l))
  return (from >= 0 ? lines.slice(0, 40) : lines.slice(-30)).map((l) => l.replace(/\s+$/, ""))
}

function titleOf(name: string) {
  return name
    .replace(/^singular-/, "")
    .split(/[-_]/)
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ")
}
