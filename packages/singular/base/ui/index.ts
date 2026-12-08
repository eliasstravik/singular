// The screens. One web app, drawn with the kit (Vercel's UI SDK, in shadcn's look), serves the frame (a sidebar that
// lists the plugins, Plugins, Settings), every plugin's screens, and the pages a
// person meets outside it (sign in, links, letting an agent in). The same app runs inside a chat app, one screen at a
// time with Expand. Everything it shows comes through tools, as the person, so Share holds on every screen.
import { type Format, formatFor, frameMessages, type Lang, langName, languages, loadPacks, messagesIn, serverLang, serverText } from "../../src/i18n.ts"
import fs from "node:fs"
import type http from "node:http"
import os from "node:os"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { brand } from "../../src/brand.ts"
import { readConfig } from "../../src/config.ts"
import { type Db, type Person, plugin, type PluginInfo, Refusal, type Schema } from "../../src/index.ts"
import { type Manifest, readManifest, toolFiles, viewFiles } from "../../src/manifest.ts"
import { BodyTooLarge, type PageState, type PagesApi, plainParts, readBody, redirect, sameOrigin, sendJson } from "../../src/page.ts"
import { buildView, publicPages, screenFiles, viewFile, viewProblem, viewsCss } from "./compile.ts"
import { startPublic } from "./public.ts"
import { startSite } from "./site.ts"
import { embedOrigin, frameAncestors } from "../../src/embed.ts"
import { filesOrigin } from "../../src/filestore.ts"
import { createHash, randomBytes } from "node:crypto"
import type { PluginsApi } from "../plugins/index.ts"
import type { TriggersApi } from "../triggers/index.ts"

const DIST = path.join(import.meta.dirname, "dist")
const PKG = path.join(import.meta.dirname, "..", "..")

/** What the UI offers the other plugins' code, as need("ui"). */
/** Formats for the server's own words, as need("language"). */
export type LanguageApi = { business: () => Lang; format: (o?: { person?: Person; accept?: string; plugin?: string }) => Promise<Format> }

export type UiApi = {
  /** The whole app as one page, for a chat app to show (an MCP App's resource). */
  chatPage: () => string
  /** One screen, built, for a chat: its code, its styles and its title. Only for a person it is shared with. */
  screen: (person: Person, plugin: string, view?: string) => Promise<Screen>
  /** The plugin's other screens' code, built, to load ahead of a move to them (the same checks as screen). */
  others: (person: Person, plugin: string, view: string) => Promise<{ view: string; code: string }[]>
  /** The view a plugin names to show a tool's answer in the chat, if any. */
  chatView: (tool: string) => string | undefined
  /** A plugin's first screen, the one its page opens on (/<plugin>), by its name; undefined when it has none. */
  firstView: (plugin: string) => string | undefined
  /** The frame's own pages this person may open, which a chat shows too: Plugins, Settings' sections. */
  pages: (person: Person) => Promise<BasePage[]>
  /**
   * A one-time sign-in for the whole site inside a chat's page (an embedded site), good for a minute: undefined where
   * the site cannot open inside a chat (not deployed with a real https address).
   */
}

/** One of the frame's own pages: its name for show ("plugins", "members"), its title and its path in the web app. */
export type BasePage = { name: string; title: string; path: string }

/** One screen, built: its code and styles, and its plugin's tools (a screen in a chat offers them as its app tools). */
export type Screen = {
  plugin: string
  view: string
  title: string
  code: string
  css: string
  tools: { name: string; does: string; about: string; input?: Schema }[]
  /** The plugin's own words (messages/<lang>.json), with the code: its screen never draws before them. */
  messages: Partial<Record<Lang, Record<string, string>>>
  /** Every screen the plugin has: the page may load the others ahead, for a quick move between them. */
  views: string[]
}

type People = {
  embeddedSession?: (member: string) => Promise<string | undefined>
  who: (req: http.IncomingMessage) => Promise<Person | undefined>
  signedIn: (req: http.IncomingMessage) => Promise<boolean>
  carry?: (req: http.IncomingMessage) => Promise<string[]>
  mayUse: (person: Person, plugin: string) => Promise<boolean>
  makerOf: (plugin: string) => Promise<Person | undefined>
  person: (id: string) => Promise<Person | undefined>
  sharingOutside: () => Promise<boolean>
  admins: () => Promise<Person[]>
  isPublic: (plugin: string) => Promise<boolean>
  emailOf?: (id: string) => Promise<string | undefined>
}

/** A plugin's places, as its manifest names them. */
export type Places = {
  sidebar?: false | { view?: string; count?: string }
  settings?: { title: string; view: string }
  chat?: Record<string, string>
  public?: true | { tools?: string[]; accounts?: string[]; front?: boolean }
  app?: boolean | { view: string }
}

const SECTIONS = [
  { id: "you", title: serverText("server.ui.you") },
  { id: "members", title: serverText("server.ui.members") },
  { id: "users", title: serverText("server.ui.users") },
  { id: "accounts", title: serverText("server.ui.accounts") },
  { id: "services", title: serverText("server.ui.services") },
  { id: "mail", title: serverText("server.ui.mail") },
  { id: "system", title: serverText("server.ui.system") },
  { id: "clients", title: serverText("server.ui.clients") },
  { id: "skills", title: serverText("server.ui.skills") },
  { id: "programs", title: serverText("server.ui.programs") },
  { id: "calls", title: serverText("server.ui.calls") },
  { id: "activity", title: serverText("server.ui.activity") },
]
const PREFS: Record<string, string[]> = { theme: ["system", "light", "dark"], handover: ["claude", "claude-code", "chatgpt", "codex", "copy"], language: ["auto"] }
const DEFAULT_PREFS: Record<string, string> = { theme: "system", handover: "claude-code", language: "auto" }

/** A person's own sidebar: plugins they hid, the group each plugin is moved to, and the groups they made. */
export type SidebarLayout = { hidden: string[]; groups: Record<string, string>; made: string[] }
const EMPTY_SIDEBAR: SidebarLayout = { hidden: [], groups: {}, made: [] }

/** The business as the sidebar shows it. logo is the address of its picture, when one is set. */
export type Brand = { name: string; tagline?: string; color?: string; logo?: string }
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"]
const LOGO_MAX = 512 * 1024

// Files kept in object storage are fetched (pictures, video, sound) and sent (uploads) by signed links straight to it:
// its origin joins 'self' for those, and only for those.
const FILES = filesOrigin()
const files = FILES ? ` ${FILES}` : ""
const SECURITY = {
  "content-security-policy": `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:${files}; media-src 'self'${files}; font-src 'self'; connect-src 'self'${files}; frame-ancestors 'none'; base-uri 'none'; form-action 'self' http: https:`,
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029")
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

export default plugin({
  start(ctx) {
    // The business's language packs (languages/<lang>.json in the repo).
    loadPacks(ctx.root)
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const people = () => ctx.need<People>("people")
    const configName = () => {
      try {
        return readConfig(ctx.root).name
      } catch {
        return brand.name
      }
    }
    // Refresh the business details from the shared database, sharing concurrent reads.
    type BrandRow = { name: string | null; tagline: string | null; color: string | null; logo_type: string | null; logo: string | null; logo_hash: string | null; language?: string | null }
    let brandRow: BrandRow | undefined
    let brandRead: Promise<BrandRow | undefined> | undefined
    const readBrand = () =>
      (brandRead ??= db()
        .one<BrandRow>("select name, tagline, color, logo_type, logo, logo_hash, language from business where id = 1")
        .then((r) => (brandRow = r))
        .catch(() => undefined)
        .finally(() => { brandRead = undefined }))
    ctx.onStarted(() => void readBrand())
    const business = () => brandRow?.name || configName()
    /** The business's language: for anyone who picked none, and for mail and the Site. */
    const availableLanguages = () => {
      loadPacks(ctx.root)
      return languages()
    }
    const businessLang = (): Lang => availableLanguages().includes(brandRow?.language ?? "") ? brandRow!.language as Lang : "en"
    // Formats for the server's own words (mail, the Site, lines in lists): a member's choice, else the request's
    // languages, else the business's.
    ctx.provide("language", {
      business: () => businessLang(),
      format: async (o: { person?: Person; accept?: string; plugin?: string } = {}) => {
        await readBrand()
        const choice = o.person ? (await db().one<{ value: string }>("select value from prefs where member = $1 and key = 'language'", [o.person.id]).catch(() => undefined))?.value : undefined
        const p = o.plugin ? ctx.plugins().find((x) => x.name === o.plugin) : undefined
        const business = businessLang()
        return formatFor({ choice, accept: o.accept, business, ...(p?.dir ? { plugin: messagesIn(path.join(p.dir, "messages")) } : {}) })
      },
    } satisfies LanguageApi)
    const brandOf = (): Brand => ({
      name: business(),
      ...(brandRow?.tagline ? { tagline: brandRow.tagline } : {}),
      ...(brandRow?.color ? { color: brandRow.color } : {}),
      ...(brandRow?.logo_hash ? { logo: `/_ui/logo?v=${brandRow.logo_hash}` } : {}),
    })
    const version = () => JSON.parse(fs.readFileSync(path.join(PKG, "package.json"), "utf8")).version as string
    const manifests = new Map<string, { at: number; m?: Manifest }>()
    const manifestOf = (p: PluginInfo): Manifest | undefined => {
      const file = path.join(p.dir, "plugin.json")
      let at = -1
      try {
        at = fs.statSync(file).mtimeMs
      } catch {}
      const had = manifests.get(p.name)
      if (had && had.at === at) return had.m
      let m: Manifest | undefined
      try {
        m = readManifest(p.dir, { base: p.from === "base" })
      } catch {}
      manifests.set(p.name, { at, m })
      return m
    }
    const placesOf = (p: PluginInfo) => (manifestOf(p)?.places ?? {}) as Places
    const viewsOf = (p: PluginInfo) => (p.dir ? viewFiles(p.dir).map((f) => f.replace(/\.[^.]+$/, "")) : [])
    const own = (p: PluginInfo) => p.from !== "base"
    /** A plugin's first screen, the one /<plugin> opens: its sidebar view, else its app's, else its first view file. */
    const firstView = (p: PluginInfo) => {
      const views = viewsOf(p)
      const pl = placesOf(p)
      const named = [(pl.sidebar as any)?.view, (pl.app as any)?.view].find((v) => typeof v === "string" && views.includes(v))
      return (named as string | undefined) ?? views[0]
    }
    const isAdmin = (p: Person) => p.role === "Owner" || p.role === "Admin"
    const mayUse = async (person: Person, name: string) => (await people()?.mayUse(person, name)) ?? true
    const plugins = () => ctx.need<PluginsApi>("plugins")
    const isOff = async (name: string) => (await plugins()?.isOff(name)) ?? false

    // ---------- the app's page ----------

    let template: { html: string; at: number } | undefined
    const appHtml = () => {
      const file = path.join(DIST, "index.html")
      const at = fs.statSync(file).mtimeMs
      if (!template || template.at !== at) template = { html: fs.readFileSync(file, "utf8"), at }
      return template.html
    }
    const boot = (data: Record<string, unknown>, title: string, fallback?: PageState, head = "") => {
      let html = appHtml().replace(/<html lang="[^"]*">/, `<html lang="${esc(data.lang ?? serverLang())}">`).replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>${head}`)
      html = html.replace("</head>", `<script type="application/json" id="singular-boot">${json(data)}</script></head>`)
      if (fallback) {
        const plain = plainParts(fallback)
        html = html.replace("</head>", `<noscript><style>${plain.css}</style></noscript></head>`).replace('<div id="root"></div>', `<div id="root"></div><noscript>${plain.main}</noscript>`)
      }
      return html
    }
    const sendHtml = (res: http.ServerResponse, html: string, status = 200, headers: Record<string, string | string[]> = {}) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...security(), ...headers })
      res.end(html)
      return true
    }

    ctx.provide("pages", {
      send: (res, state, status = 200, headers = {}) => sendHtml(res, boot({ surface: "page", page: state, business: state.mark ?? business() }, state.title, state, pub.iconHead()), status, headers),
    } satisfies PagesApi)

    const pub = startPublic(ctx, {
      db,
      people,
      business,
      brand: () => {
        void readBrand()
        return brandOf()
      },
      manifestOf,
      viewsOf,
      isOff,
      boot: (data, title, head) => boot(data, title, undefined, head),
      sendHtml,
    })

    const site = startSite(ctx, { db, business, manifestOf, isOff, boot: (data, title, head) => boot(data, title, undefined, head), sendHtml }, pub)

    let chat: { html: string; at: number } | undefined
    const chatPage = () => {
      const at = fs.statSync(path.join(DIST, "index.html")).mtimeMs
      if (chat?.at === at) return chat.html
      // Everything inline: a chat app shows the page in a frame of its own, with no way back to this address.
      let html = appHtml()
      html = html.replace(/<link rel="stylesheet"[^>]*href="\/_ui\/assets\/([^"]+)"[^>]*>/g, (_m, f) => `<style>${fs.readFileSync(path.join(DIST, "assets", f), "utf8").replace(/url\([^)]*\.woff2?\)/g, "none")}</style>`)
      html = html.replace(/<script type="module"[^>]*src="\/_ui\/assets\/([^"]+)"[^>]*><\/script>/g, (_m, f) => `<script type="module">${fs.readFileSync(path.join(DIST, "assets", f), "utf8").replace(/<\/script/gi, "<\\/script")}</script>`)
      html = html.replace(/<link rel="modulepreload"[^>]*>/g, "")
      html = html.replace("</head>", `<script type="application/json" id="singular-boot">${json({ surface: "chat" })}</script></head>`)
      chat = { html, at }
      return html
    }

    const screen = async (person: Person, name: string, view?: string): Promise<Screen> => {
      const p = ctx.plugins().find((x) => x.name === name)
      if (!p || !own(p) || p.state !== "running") throw new Refusal("no_such_tool", serverText("server.ui.thereIsNoPluginWithScreens", { name }))
      if (!(await mayUse(person, p.name))) throw new Refusal("not_shared", serverText("server.ui.isNotSharedWithYouAsk", { title: p.title }))
      const views = viewsOf(p)
      const v = view || firstView(p)
      if (!v || !views.includes(v)) throw new Refusal("no_such_tool", serverText("server.ui.hasNoScreenItHas", { title: p.title, view, value: views.join(", ") || "none" }))
      const code = await buildView(p.name, p.dir, v, { minify: ctx.mode === "real" })
      const tools = ctx
        .tools(person)
        .filter((t) => t.plugin === p.name)
        .map((t) => ({ name: t.name, does: t.does, about: t.about, ...(t.input ? { input: t.input } : {}) }))
      return { plugin: p.name, view: v, title: p.title, code, css: await viewsCss(screenFiles(p.dir)), tools, messages: messagesIn(path.join(p.dir, "messages")), views }
    }

    const others = async (person: Person, name: string, view: string) => {
      const p = ctx.plugins().find((x) => x.name === name)
      if (!p || !own(p) || p.state !== "running") throw new Refusal("no_such_tool", serverText("server.ui.thereIsNoPluginWithScreens", { name }))
      if (!(await mayUse(person, p.name))) throw new Refusal("not_shared", serverText("server.ui.isNotSharedWithYouAsk", { title: p.title }))
      const out: { view: string; code: string }[] = []
      for (const v of viewsOf(p).filter((x) => x !== view)) out.push({ view: v, code: await buildView(p.name, p.dir, v, { minify: ctx.mode === "real" }) })
      return out
    }

    const pages = async (person: Person): Promise<BasePage[]> => {
      const has = (n: string) => ctx.plugins().some((p) => p.name === n && p.state === "running")
      const out: BasePage[] = []
      if (has("plugins")) out.push({ name: "plugins", title: serverText("server.ui.plugins"), path: "/plugins" })
      for (const s of SECTIONS) {
        const open = s.id === "you" || (s.id === "members" || s.id === "services" ? has(s.id) && person.role !== "Guest" : s.id === "system" ? isAdmin(person) : s.id === "clients" ? has("clients") && isAdmin(person) : s.id === "skills" ? has("skills") && person.role !== "Guest" && person.kind !== "user" : s.id === "programs" ? has("triggers") && has("agent") && person.role !== "Guest" && person.kind !== "user" : s.id === "calls" ? has("agent") && person.kind !== "user" : has(s.id) && (s.id !== "activity" || isAdmin(person)))
        if (open) out.push({ name: s.id === "you" ? "settings" : s.id, title: s.id === "you" ? serverText("server.ui.settings") : s.title, path: `/settings/${s.id}` })
      }
      return out
    }

    // ---------- the whole site inside a chat's page (an embedded site) ----------
    /** The page headers: on a deployed Singular, the chat app's sandbox for this connection may frame its pages. */
    const security = () => {
      const may = frameAncestors(ctx.mode, ctx.address())
      if (!may.length) return SECURITY
      const { "x-frame-options": _gone, ...rest } = SECURITY
      return { ...rest, "content-security-policy": SECURITY["content-security-policy"].replace("frame-ancestors 'none'", `frame-ancestors 'self' ${may.join(" ")}`) }
    }
    ctx.provide("ui", {
      chatPage,
      screen,
      others,
      pages,
      firstView: (name) => {
        const p = ctx.plugins().find((x) => x.name === name)
        return p ? firstView(p) : undefined
      },
      chatView: (tool) => {
        const [name, t] = tool.split(".")
        const p = ctx.plugins().find((x) => x.name === name)
        return p ? placesOf(p).chat?.[t!] : undefined
      },
    } satisfies UiApi)

    // ---------- what the frame shows, as tools ----------

    const prefs = async (person: Person) => {
      const rows = await db().query<{ key: string; value: string }>("select key, value from prefs where member = $1", [person.id])
      const own = Object.fromEntries(rows.filter((r) => r.key !== "sidebar").map((r) => [r.key, r.value]))
      let sidebar: SidebarLayout = EMPTY_SIDEBAR
      try {
        const s = rows.find((r) => r.key === "sidebar")
        if (s) sidebar = { ...EMPTY_SIDEBAR, ...JSON.parse(s.value) }
      } catch {}
      return { ...DEFAULT_PREFS, ...own, sidebar }
    }

    const frame = async (person: Person) => {
      const sidebar: Record<string, unknown>[] = []
      const sections: { id: string; title: string; plugin?: string; view?: string }[] = []
      for (const p of ctx.plugins()) {
        if (!own(p)) continue
        if (p.state !== "running") {
          if (isAdmin(person)) sidebar.push({ name: p.name, title: p.title, problem: p.problem })
          continue
        }
        if (!(await mayUse(person, p.name))) continue
        // Switched off: out of the sidebar for everyone.
        if (await isOff(p.name)) continue
        const places = placesOf(p)
        const views = viewsOf(p)
        if (places.settings && views.includes(places.settings.view)) sections.push({ id: p.name, title: places.settings.title, plugin: p.name, view: places.settings.view })
        if (places.sidebar === false || !views.length) continue
        let count: number | undefined
        if (places.sidebar?.count) {
          try {
            const r: any = await ctx.call(`${p.name}.${places.sidebar.count}`, {}, person, { via: "person" })
            const n = typeof r === "number" ? r : r?.count
            if (typeof n === "number" && n > 0) count = n
          } catch {}
        }
        const category = manifestOf(p)?.category?.trim()
        const icon = manifestOf(p)?.icon
        sidebar.push({ name: p.name, title: p.title, view: firstView(p), ...(icon ? { icon } : {}), ...(category ? { category } : {}), ...(count ? { count } : {}) })
      }
      const has = (n: string) => ctx.plugins().some((p) => p.name === n && p.state === "running")
      const base = SECTIONS.filter((s) => {
        if (s.id === "you") return true
        if (s.id === "members") return has("members") && person.role !== "Guest"
        if (s.id === "system") return isAdmin(person)
        // The people the business serves: the team (never a guest); how mail is sent: owner and admins.
        if (s.id === "users") return has("users") && person.role !== "Guest"
        if (s.id === "mail") return has("mail") && isAdmin(person)
        if (s.id === "services") return has("services") && has("accounts") && person.role !== "Guest"
        // The business's apps, stations and connectors: owner and admins.
        if (s.id === "clients") return has("clients") && isAdmin(person)
        // The business's own skills for agents: the team reads them, the owner and admins change them.
        if (s.id === "skills") return has("skills") && person.role !== "Guest" && person.kind !== "user"
        // Saved programs: each member's own (the owner and admins see everyone's).
        if (s.id === "programs") return has("triggers") && has("agent") && person.role !== "Guest" && person.kind !== "user"
        // Each person's own agent calls (owners and admins see everyone's there).
        if (s.id === "calls") return has("agent") && person.kind !== "user"
        return has(s.id) && (s.id !== "activity" || isAdmin(person))
      })
      await readBrand()
      const email = await people()?.emailOf?.(person.id).catch(() => undefined)
      const admins = (await people()?.admins()) ?? []
      const ask = admins.find((a) => a.role === "Admin" && a.id !== person.id) ?? admins.find((a) => a.id !== person.id)
      return {
        business: business(),
        ask: ask ? ask.name : "the owner",
        mode: ctx.mode,
        version: version(),
        me: { id: person.id, name: person.name, role: person.role, ...(email ? { email } : {}) },
        sidebar,
        settings: [...base, ...sections],
        plugins: has("plugins"),
        fresh: !ctx.plugins().some(own),
        brand: brandOf(),
        prefs: await prefs(person),
        pluginCatalog: !!process.env.SINGULAR_BROWSE_URL,
        language: businessLang(),
        address: ctx.address(),
      }
    }

    const pluginInfo = async (person: Person, name: unknown) => {
      const p = ctx.plugins().find((x) => x.name === name)
      if (!p || !own(p)) throw new Refusal("no_such_tool", serverText("server.ui.thereIsNoPlugin", { name }))
      const maker = await people()?.makerOf(p.name)
      if ((p.state === "running" && !(await mayUse(person, p.name))) || (p.state !== "running" && !isAdmin(person)))
        throw new Refusal("not_shared", serverText("server.ui.youCanTOpenThisAsk", { value: maker && maker.id !== person.id ? maker.name : "an admin" }))
      const mine = maker?.id === person.id
      return {
        name: p.name,
        title: p.title,
        ...(manifestOf(p)?.icon ? { icon: manifestOf(p)!.icon } : {}),
        about: manifestOf(p)?.about ?? "",
        state: p.state,
        ...(p.problem ? { problem: p.problem } : {}),
        missing: p.missing,
        // Its first screen first: the one /<plugin> opens, here and in a chat.
        views: [firstView(p), ...viewsOf(p).filter((v) => v !== firstView(p))].filter((v): v is string => !!v),
        maker: maker ? { id: maker.id, name: mine ? "you" : maker.name } : null,
        mine,
        mayShare: person.role !== "Guest",
        mayChange: ctx.mode === "dev" && (mine || isAdmin(person)),
        mayMenu: person.role !== "Guest",
        off: await isOff(p.name),
        app: p.state === "running" && !!pub.appView(p),
        ...(p.state === "running" && pub.publicOf(p) && publicPages(p.dir).length ? { publicPages: { address: `${ctx.address()}/p/${p.name}`, open: (await people()?.isPublic(p.name)) ?? false } } : {}),
      }
    }

    const lastChange = (dir: string) => {
      try {
        const out = execFileSync("git", ["log", "-1", "--format=%cI%x09%an", "--", "."], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
        if (!out) return undefined
        const [at, by] = out.split("\t")
        return { at: at!, by: by! }
      } catch {
        return undefined
      }
    }

    const from = (p: PluginInfo) => {
      const o = plugins()?.origin(p.name)
      if (o) return `${o.from}, pinned to ${o.commit.slice(0, 7)}`
      return p.from === "repo" ? `Built here, in ${business()}'s repo` : p.from === "package" ? "Added as a package" : "The base pack"
    }

    const details = async (person: Person, name: unknown) => {
      const info = await pluginInfo(person, name)
      const p = ctx.plugins().find((x) => x.name === name)!
      const m = manifestOf(p)
      const parts: string[] = []
      const n = (k: number, one: string, many = one + "s") => `${k} ${k === 1 ? one : many}`
      const views = viewsOf(p)
      if (views.length) parts.push(views.length === 1 ? "A page" : n(views.length, "page"))
      const tools = p.state === "running" ? ctx.tools().filter((t) => t.plugin === p.name).length : toolFiles(p.dir).size
      if (tools) parts.push(n(tools, "tool"))
      const migs = fs.existsSync(path.join(p.dir, "migrations")) ? fs.readdirSync(path.join(p.dir, "migrations")).filter((f) => f.endsWith(".sql")).length : 0
      if (migs) parts.push(n(migs, "table change"))
      let shared = ""
      try {
        const s: any = await ctx.call("members.share", { plugin: p.name }, person)
        const named = s.people.filter((x: any) => x.id !== s.maker?.id).map((x: any) => (x.id === person.id ? "you" : x.role === "Guest" ? `${x.name} (guest)` : x.name))
        const general = s.general === "business" ? `Anyone at ${business()}` : s.general === "link" ? "Anyone with the link" : ""
        shared = [general, named.length ? named.join(", ") : ""].filter(Boolean).join(", and ") || "Only its maker"
      } catch {}
      const last = lastChange(p.dir)
      return {
        ...info,
        rows: [
          ["Made by", info.maker ? (info.mine ? "You" : info.maker.name) : "Nobody here"],
          ...(shared ? [["Shared with", shared]] : []),
          ["From", from(p)],
          ["Parts", parts.join(", ") || "Nothing yet"],
          ["Reaches", m?.reaches?.length ? m.reaches.join(", ") : "Nothing outside"],
          // What it names that nothing here offers yet: a plain row here, never a call-out on its screen.
          ...(p.missing.length ? [["Needs", p.missing.join(", ")]] : []),
          ...(info.publicPages ? [["Public pages", info.publicPages.open ? `Open to anyone at ${info.publicPages.address.replace(/^https?:\/\//, "")}` : "Closed: they open when General access is Anyone with the link"]] : []),
          ...(last ? [["Last changed", `${new Date(last.at).toISOString()}|${last.by}`]] : []),
        ],
        triggers: (await ctx.need<TriggersApi>("triggers")?.list(p.name, person).catch(() => [])) ?? [],
      }
    }

    const system = async (person: Person) => {
      if (!isAdmin(person)) throw new Refusal("not_allowed", serverText("server.ui.systemIsForTheOwnerAnd"))
      const hosting = await ctx.need<{ facts: () => Promise<{ timeZone: string; backups?: string; ready?: string; deletable: boolean; safe: boolean }> }>("hosting")?.facts()
      const address = ctx.address()
      const reach = ctx.mode === "dev" ? "" : address.startsWith("https:") ? " · public, with a certificate" : " · private, on your own network"
      return {
        state: ctx.mode === "dev" ? "Dev" : "Real",
        runsOn: ctx.mode === "dev" ? `${os.hostname()}, this computer, for building` : (process.env.SINGULAR_RUNS_ON ?? os.hostname()),
        address: address.replace(/^https?:\/\//, "") + reach,
        filesKept: "On this computer's disk",
        version: version(),
        sharingOutside: (await people()?.sharingOutside()) ?? true,
        owner: person.role === "Owner",
        triggerJobs: !!ctx.need("triggers"),
        ...(hosting ? { hosting } : {}),
      }
    }

    const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({ type: "object", properties, required })
    ctx.tool("frame", { does: "View", about: "What the frame shows you: the business, you, the plugins in your sidebar with their counts, your Settings sections, the business's name, second line, colour and logo.", run: (_i, c) => frame(c.person) })
    ctx.tool("plugin", { does: "View", about: "A plugin's page as the frame shows it: its screens, its maker, and what you may do around it.", input: obj({ plugin: { type: "string" } }), run: (i, c) => pluginInfo(c.person, i.plugin) })
    ctx.tool("details", { does: "View", about: "A plugin's Details: who made it, who has it, where it is from, its parts, what it reaches, when it last changed.", input: obj({ plugin: { type: "string" } }), run: (i, c) => details(c.person, i.plugin) })
    ctx.tool("system", {
      roles: ["Owner", "Admin"], does: "View", about: "Where this Singular runs, its address, its version, and Sharing outside (owners and admins).", run: (_i, c) => system(c.person) })
    ctx.tool("languages", {
      does: "View",
      about: "The languages there are: English, built in, and each language pack in the repo's languages/ folder (<lang>.json: the frame's messages from English's, translated, same ids). Each named in itself.",
      run: async () => availableLanguages().map((l) => ({ tag: l, name: langName(l) })),
    })
    ctx.tool("messages", {
      does: "View",
      about: "A plugin's own message files (messages/<lang>.json), by language, for its screens' words; with frame (a language's tag) and no plugin, the frame's own pack in that language.",
      input: { type: "object", properties: { plugin: { type: "string" }, frame: { type: "string" } } },
      run: async (i, c) => {
        loadPacks(ctx.root)
        if (!i.plugin && typeof i.frame === "string") return { [i.frame]: frameMessages()[i.frame] ?? {} }
        const p = ctx.plugins().find((x) => x.name === i.plugin)
        if (!p || !p.dir || !(await people()?.mayUse?.(c.person, p.name).catch(() => false) ?? true)) return {}
        return messagesIn(path.join(p.dir, "messages"))
      },
    })
    ctx.tool("prefs", { does: "View", about: "Your own choices for the screens: the theme, and which agent app the hand-over button opens.", run: (_i, c) => prefs(c.person) })
    ctx.tool("set_pref", {
      does: "Edit",
      activity: false,
      about: `Change one of your own choices: theme ("system", "light", "dark"), handover (the agent app that opens: "claude", "claude-code", "chatgpt", "codex", or "copy" to only copy) or language ("auto": your browser's, then the business's; or a language there is: ui.languages).`,
      input: obj({ key: { type: "string", enum: Object.keys(PREFS) }, value: { type: "string" } }),
      run: async (i, c) => {
        const allowed = i.key === "language" ? ["auto", ...availableLanguages()] : PREFS[i.key]
        if (!allowed?.includes(i.value)) throw new Refusal("bad_input", serverText("server.ui.isOneOf", { key: i.key, value: allowed?.join(", ") }))
        await db().query("insert into prefs (member, key, value) values ($1, $2, $3) on conflict (member, key) do update set value = excluded.value", [c.person.id, i.key, i.value])
        return prefs(c.person)
      },
    })

    ctx.tool("sidebar", {
      does: "Edit",
      activity: false,
      about: "Your own sidebar: the plugins you hid (hidden), the group each plugin is moved to (groups: plugin -> group) and the groups you made (made). Send the whole layout.",
      input: obj({
        hidden: { type: "array", items: { type: "string" } },
        groups: { type: "object", additionalProperties: true, description: "plugin name -> group name" },
        made: { type: "array", items: { type: "string" } },
      }),
      run: async (i, c) => {
        const names = (x: unknown, what: string) => {
          if (!Array.isArray(x) || x.length > 100 || x.some((v) => typeof v !== "string" || !v.trim() || v.length > 40)) throw new Refusal("bad_input", serverText("server.ui.isAListOfAtMost", { what }))
          return [...new Set(x.map((v: string) => v.trim()))]
        }
        const hidden = names(i.hidden, "hidden")
        const made = names(i.made, "made")
        const g = i.groups
        if (!g || typeof g !== "object" || Array.isArray(g) || Object.keys(g).length > 100 || Object.values(g).some((v) => typeof v !== "string" || !v.trim() || v.length > 40))
          throw new Refusal("bad_input", serverText("server.ui.groupsMapsAPluginToA"))
        const groups = Object.fromEntries(Object.entries(g as Record<string, string>).map(([k, v]) => [k, v.trim()]))
        const layout: SidebarLayout = { hidden, groups, made }
        await db().query("insert into prefs (member, key, value) values ($1, 'sidebar', $2) on conflict (member, key) do update set value = excluded.value", [c.person.id, JSON.stringify(layout)])
        return layout
      },
    })
    ctx.tool("business", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      activity: () => serverText("server.ui.changedTheBusinessSNameOr"),
      about: `Owners and admins: the business as the sidebar shows it. name (1-60), tagline (a short second line, at most 80; "" clears), color (#rrggbb; "" clears), logo (a data: URL of a PNG, JPEG or WebP, at most 512 KB; "" or null removes it), language (one of ui.languages: for anyone who picked none, and for mail and the Site). Send only what changes.`,
      input: {
        type: "object",
        properties: { name: { type: "string" }, tagline: { type: "string" }, color: { type: "string" }, logo: { type: ["string", "null"] }, language: { type: "string" } },
      },
      run: async (i, c) => {
        if (!isAdmin(c.person)) throw new Refusal("not_allowed", serverText("server.ui.onlyTheOwnerAndAdminsChange"))
        await readBrand()
        const next: BrandRow = { name: null, tagline: null, color: null, logo_type: null, logo: null, logo_hash: null, language: null, ...(brandRow ?? {}) }
        if (i.language !== undefined) {
          if (!availableLanguages().includes(String(i.language))) throw new Refusal("bad_input", serverText("server.ui.theLanguageIsOneThereIs", { value: languages().join(", ") }))
          next.language = i.language
        }
        if (i.name !== undefined) {
          const n = String(i.name ?? "").trim()
          if (!n || n.length > 60) throw new Refusal("bad_input", serverText("server.ui.theNameIsToLettersLong"))
          next.name = n === configName() ? null : n
        }
        if (i.tagline !== undefined) {
          const t = String(i.tagline ?? "").trim()
          if (t.length > 80) throw new Refusal("bad_input", serverText("server.ui.theSecondLineIsAtMost"))
          next.tagline = t || null
        }
        if (i.color !== undefined) {
          const col = String(i.color ?? "").trim().toLowerCase()
          if (col && !/^#[0-9a-f]{6}$/.test(col)) throw new Refusal("bad_input", serverText("server.ui.theColourIsWrittenLikeEb"))
          next.color = col || null
        }
        if (i.logo !== undefined) {
          const l = i.logo === null ? "" : String(i.logo)
          if (!l) Object.assign(next, { logo_type: null, logo: null, logo_hash: null })
          else {
            const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(l)
            if (!m || !LOGO_TYPES.includes(m[1]!)) throw new Refusal("bad_input", serverText("server.ui.theLogoIsAPngJpeg"))
            const bytes = Buffer.from(m[2]!, "base64")
            if (!bytes.length || bytes.length > LOGO_MAX) throw new Refusal("bad_input", serverText("server.ui.theLogoIsAtMostKb"))
            const sniff = m[1] === "image/png" ? bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) : m[1] === "image/jpeg" ? bytes[0] === 0xff && bytes[1] === 0xd8 : bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP"
            if (!sniff) throw new Refusal("bad_input", serverText("server.ui.thatFileIsNotThePicture"))
            Object.assign(next, { logo_type: m[1], logo: bytes.toString("base64"), logo_hash: createHash("sha256").update(bytes).digest("hex").slice(0, 12) })
          }
        }
        await db().query(
          "insert into business (id, name, tagline, color, logo_type, logo, logo_hash, language, changed_at) values (1, $1, $2, $3, $4, $5, $6, $7, now()) on conflict (id) do update set name = excluded.name, tagline = excluded.tagline, color = excluded.color, logo_type = excluded.logo_type, logo = excluded.logo, logo_hash = excluded.logo_hash, language = excluded.language, changed_at = now()",
          [next.name, next.tagline, next.color, next.logo_type, next.logo, next.logo_hash, next.language ?? null],
        )
        brandRow = next
        return brandOf()
      },
    })

    // A plugin's places, checked by `singular check`: the screens they name exist and build.
    ctx.onCheck(async (p) => {
      if (!own(p) || !p.dir) return []
      const out: string[] = []
      const views = viewsOf(p)
      const places = placesOf(p)
      const has = (v: string | undefined, where: string) => {
        if (v !== undefined && !views.includes(v)) out.push(`${where} names the screen "${v}", and there is no views/${v}.tsx.`)
      }
      if (places.sidebar) has(places.sidebar.view, "places.sidebar")
      if (places.sidebar && places.sidebar.count && !toolFiles(p.dir).has(places.sidebar.count) && !ctx.tools().some((t) => t.name === `${p.name}.${places.sidebar && places.sidebar.count}`))
        out.push(`places.sidebar.count names the tool "${places.sidebar.count}", and ${p.name} has no such tool.`)
      if (places.settings) has(places.settings.view, "places.settings")
      for (const [t, v] of Object.entries(places.chat ?? {})) {
        has(v, `places.chat.${t}`)
        if (!toolFiles(p.dir).has(t) && !ctx.tools().some((x) => x.name === `${p.name}.${t}`)) out.push(`places.chat names the tool "${t}", and ${p.name} has no such tool.`)
      }
      if (views.includes("details")) out.push(`views/details is the frame's own page for every plugin (its Details). Name the screen something else.`)
      // Public pages: the place names them, the tools and accounts it names are the plugin's own, and each page builds.
      const pubPlace = places.public === true ? {} : places.public
      const pages = publicPages(p.dir)
      if (pubPlace && !pages.length) out.push(`places.public is set, and there is no page in public/: add public/index.tsx.`)
      if (!pubPlace && pages.length) out.push(`public/ has pages, and places.public is not set: add "public": true (or its tools) to places in plugin.json.`)
      for (const t of pubPlace?.tools ?? []) if (!toolFiles(p.dir).has(t) && !ctx.tools().some((x) => x.name === `${p.name}.${t}`)) out.push(`places.public.tools names "${t}", and ${p.name} has no such tool.`)
      const accounts = manifestOf(p)?.accounts ?? []
      for (const a of pubPlace?.accounts ?? []) if (!accounts.includes(a)) out.push(`places.public.accounts names "${a}", which is not in its "accounts".`)
      if (pubPlace?.front && !pages.includes("index")) out.push(`places.public.front needs public/index.tsx: it is the page at the front of the address.`)
      if (pubPlace?.front) {
        const other = ctx.plugins().find((x) => x.name !== p.name && x.from !== "base" && (placesOf(x).public as any)?.front)
        if (other) out.push(`places.public.front: ${other.name} answers at the front page already. Only one plugin can.`)
      }
      if (places.app && typeof places.app === "object") has(places.app.view, "places.app")
      if (pubPlace) for (const pg of pages) {
        const problem = await viewProblem(p.name, p.dir, pg, "public")
        if (problem) out.push(problem)
      }
      for (const pg of publicPages(p.dir, "users")) {
        const problem = await viewProblem(p.name, p.dir, pg, "users")
        if (problem) out.push(problem)
      }
      // The Site: two pages on one address, a mount naming no plugin, two layouts.
      for (const line of site.problems()) if (line.includes(` ${p.name}/`) || line.includes(`${p.name} at`) || line.includes(` ${p.name} `) || line.startsWith(`${p.name} `)) out.push(line)
      for (const v of views) {
        const problem = await viewProblem(p.name, p.dir, v)
        if (problem) out.push(problem)
      }
      return out
    })

    // ---------- addresses ----------

    const staticFile = (res: http.ServerResponse, file: string) => {
      const type = ({ ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml", ".png": "image/png" } as Record<string, string>)[path.extname(file)] ?? "application/octet-stream"
      res.writeHead(200, { "content-type": `${type}${type.startsWith("text/") ? "; charset=utf-8" : ""}`, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" })
      res.end(fs.readFileSync(file))
      return true
    }

    ctx.route("/_ui", async (req, res, url) => {
      const p = url.pathname
      if (req.method === "GET" && p === "/_ui/THIRD_PARTY_NOTICES.txt") {
        const file = path.join(DIST, "THIRD_PARTY_NOTICES.txt")
        if (!fs.existsSync(file)) return false
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff" })
        res.end(fs.readFileSync(file))
        return true
      }
      if (req.method === "GET" && p.startsWith("/_ui/assets/")) {
        const f = path.basename(p)
        const file = path.join(DIST, "assets", f)
        if (!/^[\w.-]+$/.test(f) || !fs.existsSync(file)) return false
        return staticFile(res, file)
      }
      if (p === "/_ui/embed") return sendJson(res, 404, { error: "not_found", message: "Screens use the signed-in connection." })
      if (p === "/_ui/logo" && req.method === "GET") {
        // The business's logo: shown on the sign-in page too, so anyone may load it.
        const b = await readBrand()
        if (!b?.logo || !b.logo_type) return sendJson(res, 404, { ok: false, error: "not_found", message: serverText("server.ui.thereIsNoLogo") })
        res.writeHead(200, { "content-type": b.logo_type, "cache-control": url.searchParams.get("v") === b.logo_hash ? "public, max-age=31536000, immutable" : "no-cache", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" })
        res.end(Buffer.from(b.logo, "base64"))
        return true
      }
      const person = await people()?.who(req)
      if (p === "/_ui/call" && req.method === "POST") {
        if (!sameOrigin(req) || req.headers["x-singular"] !== "1") return sendJson(res, 403, { ok: false, error: "not_allowed", message: serverText("server.ui.thatDidNotComeFromThis") })
        if (!person) return sendJson(res, 401, { ok: false, error: "needs_sign_in", message: serverText("server.ui.signInAgain") })
        let body: Record<string, any>
        try {
          body = await readBody(req, 1024 * 1024)
        } catch (e) {
          if (e instanceof BodyTooLarge) throw e
          return sendJson(res, 400, { ok: false, error: "bad_input", message: serverText("server.ui.sendJson") })
        }
        // answers: the person's answer to a question the tool asked before (needs_answer), from the page's own form.
        const answers = body.answers && typeof body.answers === "object" && !Array.isArray(body.answers) ? body.answers : undefined
        try {
          return sendJson(res, 200, { ok: true, result: (await ctx.call(String(body.tool ?? ""), body.input ?? {}, person, { via: "person", ...(answers ? { answers } : {}) })) ?? null })
        } catch (e: any) {
          return sendJson(res, 200, { ok: false, error: e?.code ?? serverText("server.ui.failed"), message: String(e?.message ?? e), ...(e?.detail ? { detail: e.detail } : {}) })
        }
      }
      const m = /^\/_ui\/screen\/([a-z][a-z0-9-]*)\/([a-z][a-z0-9_-]*)\.js$/.exec(p)
      if (m && req.method === "GET") {
        if (!person) return sendJson(res, 401, { ok: false, error: "needs_sign_in", message: serverText("server.ui.signInAgain") })
        try {
          const s = await screen(person, m[1]!, m[2]!)
          res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" })
          // Its plugin's words first, so the screen never draws a message's id in place of its words.
          res.end(`globalThis.__singular.messages?.(${JSON.stringify(s.plugin)}, ${JSON.stringify(s.messages).replace(/</g, "\\u003c")});\n${s.code}`)
        } catch (e: any) {
          const text = `globalThis.__singular.fail(${JSON.stringify(`${m[1]}/${m[2]}`)}, ${JSON.stringify(e?.errors?.[0]?.text ?? e?.message ?? String(e))});`
          res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" })
          res.end(text)
        }
        return true
      }
      if (p === "/_ui/screens.css" && req.method === "GET") {
        if (!person) return sendJson(res, 401, { ok: false, error: "needs_sign_in", message: serverText("server.ui.signInAgain") })
        const files = ctx.plugins().filter((x) => own(x) && x.state === "running").flatMap((x) => screenFiles(x.dir))
        res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" })
        res.end(await viewsCss(files))
        return true
      }
      return false
    })

    // Every other page a person opens is the app: the frame, a plugin's page, Plugins, Settings.
    ctx.route("/", async (req, res, url) => {
      if (req.method !== "GET" || !String(req.headers.accept ?? "").includes("text/html")) return false
      if (url.pathname.startsWith("/_") || url.pathname.startsWith("/.well-known")) return false
      const person = await people()?.who(req)
      if (!person) {
        // A plugin named for the front page answers there for anyone; members sign in at /sign-in.
        if (url.pathname === "/" && (await site.front(req, res))) return true
        return redirect(res, `/sign-in${url.pathname !== "/" ? `?next=${encodeURIComponent(url.pathname + url.search)}` : ""}`)
      }
      const signedIn = (await people()?.signedIn(req)) ?? false
      // A browser signed in before the sign-in engine moves to it here, on the first page it opens.
      const moved = (await people()?.carry?.(req)) ?? []
      if (moved.length) res.setHeader("set-cookie", moved)
      await readBrand()
      return sendHtml(res, boot({ surface: "web", signedIn, live: !!ctx.need("live"), business: business() }, business(), undefined, await pub.headFor(person, url.pathname)))
    })
  },
})
