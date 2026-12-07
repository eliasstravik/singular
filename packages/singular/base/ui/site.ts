import { serverText } from "../../src/i18n.ts"
// The Site: the business's website, made of every plugin's public/ pages (for anyone) and users/ pages (for its
// signed-in users). Files are addresses, as in Next.js, SvelteKit and Remix: public/classes/[id].tsx answers at
// <where the plugin sits>/classes/<id>. Each page is drawn on the server in its plugin's own process (its load, its
// meta, its HTML), so search engines and a browser without scripts read it, then the browser takes over. One plugin's
// public/_layout.tsx (the header, the menu, the footer) wraps every page. Deployed, the Site answers on its own
// domain and the team's app on another address; in dev both share one address and the Site is under /p.
import type { LanguageApi } from "./index.ts"
import type http from "node:http"
import fs from "node:fs"
import path from "node:path"
import { configPath, readConfig, type SiteConfig } from "../../src/config.ts"
import { type Db, type Person, type PluginCtx, type PluginInfo, Refusal } from "../../src/index.ts"
import type { Manifest } from "../../src/manifest.ts"
import { BodyTooLarge, ipOf, type PagesApi, readBody, redirect, sameOrigin, sendJson, siteHosts } from "../../src/page.ts"
import { vaultClient } from "../../src/vault.ts"
import { pageHtml } from "../../src/portable-page.ts"
import { buildServer, publicPages, viewFile } from "./compile.ts"
import { nudgeWindow, type startPublic } from "./public.ts"

type Pub = ReturnType<typeof startPublic>
type UsersApi = { who: (req: http.IncomingMessage) => Promise<Person | undefined> }

export type SiteHelpers = {
  db: () => Db
  business: () => string
  manifestOf: (p: PluginInfo) => Manifest | undefined
  isOff: (name: string) => Promise<boolean>
  boot: (data: Record<string, unknown>, title: string, head?: string) => string
  sendHtml: (res: http.ServerResponse, html: string, status?: number, headers?: Record<string, string | string[]>) => boolean
}

/** One page of the Site: which plugin, which folder, its name ("classes/[id]"), and its parts to match. */
export type SitePage = { plugin: string; folder: "public" | "users"; name: string; parts: string[] }
type Nav = { label: string; href: string }

/** What the Site offers the base's other code, as need("site"). */
export type SiteApi = {
  /** Is this request on the Site's own name (its domain, or an app's)? Never in dev without a domain. */
  onSite: (req: http.IncomingMessage) => boolean
  /** The Site's address: its domain when one is set, else this Singular's own. */
  address: () => string
  /** Answer a request on the Site's own name: its pages, /account and what they load; the team's addresses are not here. */
  serve: (req: http.IncomingMessage, res: http.ServerResponse, url: URL, rest: () => Promise<boolean>) => Promise<boolean>
  /** Every page of the Site, with the address it answers at (as on the Site's own name). */
  pages: () => { address: string; plugin: string; folder: string; name: string }[]
  /** Two pages on one address, or a mount naming a plugin that is not here: what singular check says. */
  problems: () => string[]
  /** The front page for someone outside on the team's address, when a plugin takes it. */
  front: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>
}

const SITE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: https:; font-src 'self' data: https:; media-src 'self' https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' http: https:"
/** The directives a Site page may widen with its own sources (export const csp = { "frame-src": ["https://cal.com"] }). */
const CSP_MORE = ["script-src", "style-src", "img-src", "font-src", "media-src", "connect-src", "frame-src", "form-action"]
/** A source a page may add: an https address only (a host, a *. host, a path), never a keyword like 'unsafe-inline'. */
const CSP_SOURCE = /^https:\/\/(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/[\w./~%-]*)?$/i
/** The Site's policy, with a page's own sources added to the directives it names. */
export function siteCsp(more: unknown): string {
  const parts = SITE_CSP.split("; ").map((d) => d.split(" "))
  if (!more || typeof more !== "object" || Array.isArray(more)) return SITE_CSP
  for (const [name, list] of Object.entries(more as Record<string, unknown>)) {
    if (!CSP_MORE.includes(name) || !Array.isArray(list)) continue
    const add = list.filter((x): x is string => typeof x === "string" && CSP_SOURCE.test(x))
    if (!add.length) continue
    let d = parts.find((x) => x[0] === name)
    if (!d) parts.push((d = [name, "'self'"]))
    for (const a of add) if (!d.includes(a)) d.push(a)
  }
  return parts.map((d) => d.join(" ")).join("; ")
}
/** The files a plugin's public/ folder may hold beside its pages, served at their own address, by type. */
const SITE_FILES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".webmanifest": "application/manifest+json",
}
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

export function startSite(ctx: PluginCtx, h: SiteHelpers, pub: Pub): SiteApi {
  // The config, read again when its file changes; the Site's names, this Singular's own.
  let read: { at: number; site: SiteConfig; hosts: Set<string> } | undefined
  const current = () => {
    let at = -1
    try {
      at = fs.statSync(configPath(ctx.root)).mtimeMs
    } catch {}
    if (read?.at === at) return read
    let site: SiteConfig = {}
    try {
      site = readConfig(ctx.root).site ?? {}
    } catch {}
    const hosts = new Set<string>()
    if (site.domain) hosts.add(site.domain.toLowerCase())
    // www.<domain> answers too, and sends people on to the domain itself.
    if (site.domain && !site.domain.toLowerCase().startsWith("www.")) hosts.add(`www.${site.domain.toLowerCase()}`)
    for (const a of Object.values(site.apps ?? {})) if (a.host) hosts.add(a.host.toLowerCase())
    // Known to the address check too (it refuses names this Singular does not have).
    for (const h of hosts) siteHosts.add(h)
    read = { at, site, hosts }
    return read
  }
  const config = () => current().site
  current()
  const users = () => ctx.need<UsersApi>("users")
  const pagesApi = () => ctx.need<PagesApi>("pages")!
  const mine = (p: PluginInfo) => p.from !== "base" && p.state === "running"

  /** Where each plugin's pages sit on the Site: the config's mounts, the front plugin at /, the rest at /<plugin>. */
  const mounts = () => {
    const m = new Map<string, string>()
    for (const p of ctx.plugins()) if (mine(p) && (publicPages(p.dir).length || publicPages(p.dir, "users").length)) m.set(p.name, (pub.publicOf(p) as any)?.front ? "/" : `/${p.name}`)
    for (const [at, plugin] of Object.entries(config().mount ?? {})) m.set(plugin, at)
    return m
  }
  const join = (at: string, rest: string) => (at === "/" ? `/${rest}` : rest ? `${at}/${rest}` : at).replace(/\/+$/, "") || "/"
  const pathOf = (name: string) => name.replace(/(^|\/)index$/, "")

  const all = (): (SitePage & { at: string })[] => {
    const m = mounts()
    const out: (SitePage & { at: string })[] = []
    for (const p of ctx.plugins()) {
      if (!mine(p) || !m.has(p.name)) continue
      for (const folder of ["public", "users"] as const)
        for (const name of publicPages(p.dir, folder)) {
          const at = join(m.get(p.name)!, pathOf(name))
          out.push({ plugin: p.name, folder, name, parts: at.split("/").filter(Boolean), at })
        }
    }
    // The most exact first: a fixed part beats a [part] at the same place.
    return out.sort((a, b) => {
      for (let i = 0; i < Math.max(a.parts.length, b.parts.length); i++) {
        const x = a.parts[i]
        const y = b.parts[i]
        if (x === undefined || y === undefined) return a.parts.length - b.parts.length
        const dx = x.startsWith("[") ? 1 : 0
        const dy = y.startsWith("[") ? 1 : 0
        if (dx !== dy) return dx - dy
      }
      return 0
    })
  }

  const match = (pages: (SitePage & { at: string })[], path: string) => {
    const parts = path.split("/").filter(Boolean).map((x) => {
      try {
        return decodeURIComponent(x)
      } catch {
        return "\u0000"
      }
    })
    for (const pg of pages) {
      if (pg.parts.length !== parts.length) continue
      const params: Record<string, string> = {}
      let ok = true
      for (let i = 0; i < parts.length && ok; i++) {
        const want = pg.parts[i]!
        if (want.startsWith("[")) {
          if (!parts[i] || parts[i]!.length > 200 || parts[i]!.includes("\u0000")) ok = false
          else params[want.slice(1, -1)] = parts[i]!
        } else if (want !== parts[i]) ok = false
      }
      if (ok) return { page: pg, params }
    }
    return undefined
  }

  const problems = () => {
    const out: string[] = []
    const seen = new Map<string, string>()
    for (const pg of all()) {
      const shape = pg.parts.map((x) => (x.startsWith("[") ? "[]" : x)).join("/")
      const was = seen.get(shape)
      if (was) out.push(`Two Site pages answer at ${pg.at}: ${was} and ${pg.plugin}/${pg.folder}/${pg.name}. Move one (its folder, or "site.mount" in the config).`)
      else seen.set(shape, `${pg.plugin}/${pg.folder}/${pg.name}`)
    }
    const names = new Set(ctx.plugins().map((p) => p.name))
    for (const [at, p] of Object.entries(config().mount ?? {})) if (!names.has(p)) out.push(`"site.mount" puts ${p} at ${at}, and there is no plugin ${p}.`)
    const layouts = ctx.plugins().filter((p) => mine(p) && layoutFile(p))
    if (layouts.length > 1) out.push(`${layouts.map((p) => p.name).join(" and ")} each have public/_layout.tsx: the Site has one layout. Keep one.`)
    return out
  }

  const layoutFile = (p: PluginInfo) => !!viewFile(p.dir, "_layout", "public")
  const layoutPlugin = () => ctx.plugins().find((p) => mine(p) && layoutFile(p))

  // ---------- where the request is ----------

  const hostOf = (req: http.IncomingMessage) => String(req.headers.host ?? "").toLowerCase().replace(/:\d+$/, "")
  const onSite = (req: http.IncomingMessage) => current().hosts.has(hostOf(req))
  const siteAddress = () => {
    const c = config()
    if (!c.domain) return ctx.address()
    const own = new URL(ctx.address() || "http://127.0.0.1")
    // Deployed on https, the domain on its own; on this computer (http, a port), the same port under the Site's name.
    return own.protocol === "https:" ? `https://${c.domain}` : `${own.protocol}//${c.domain}${own.port ? `:${own.port}` : ""}`
  }
  /** The address a plugin's pages sit at on this request's name: its mount on the Site, /p/<plugin> on the team's. */
  const baseFor = (req: http.IncomingMessage, plugin: string) => (onSite(req) ? (mounts().get(plugin) ?? `/${plugin}`).replace(/^\/$/, "") : `/p/${plugin}`)

  const nav = (req: http.IncomingMessage): Nav[] => {
    const out: Nav[] = []
    for (const p of ctx.plugins()) {
      if (!mine(p)) continue
      const items = ((h.manifestOf(p)?.places as any)?.site?.nav ?? []) as Nav[]
      for (const n of items) if (n && typeof n.label === "string" && typeof n.href === "string") out.push({ label: n.label, href: /^https?:\/\//.test(n.href) ? n.href : `${baseFor(req, p.name)}${n.href === "/" ? "" : n.href.startsWith("/") ? n.href : `/${n.href}`}` || "/" })
    }
    return out
  }

  // ---------- drawing ----------

  type Drawn = { data: unknown; meta: Record<string, unknown> | null; html: string }
  const draw = async (plugin: PluginInfo, folder: "public" | "users", name: string, args: Record<string, unknown>): Promise<Drawn> => {
    if (plugin.runtime === "portable-v1") return { html: pageHtml(plugin.dir, esc), data: null, meta: null }
    const b = await buildServer(plugin.name, plugin.dir, folder, name)
    return ctx.draw(plugin.name, b.key, async () => b.code, args)
  }
  const info = async (plugin: PluginInfo, folder: "public" | "users", name: string): Promise<{ revalidate: number; sitemap: { tool: string; id?: string } | null; csp?: unknown }> => {
    if (plugin.runtime === "portable-v1") return { revalidate: 0, sitemap: null }
    try {
      const b = await buildServer(plugin.name, plugin.dir, folder, name)
      return await ctx.draw(plugin.name, b.key, async () => b.code, { info: true })
    } catch {
      return { revalidate: 0, sitemap: null }
    }
  }
  const NOT_FOUND = { title: serverText("server.ui.site.thisPageIsNotHere"), lead: serverText("server.ui.site.checkTheAddressOrStartFrom") }

  /** Draw one Site page and send it. person: the signed-in user, or someone outside. */
  const sendPage = async (req: http.IncomingMessage, res: http.ServerResponse, hit: { page: SitePage; params: Record<string, string> }, opts: { token?: string; link?: unknown; path: string }) => {
    const ip = ipOf(req)
    if (await pub.limit.blocked(ip)) return pub.tooMany(res)
    await pub.limit.hit(ip)
    const { page, params } = hit
    const p = pub.find(page.plugin)
    const user = await users()?.who(req)
    // users/ pages are for signed-in users; public/ pages open while the plugin's Share lets anyone in.
    if (page.folder === "users") {
      if (!p || p.state !== "running" || (await h.isOff(p.name))) return pagesApi().send(res, { ...pub.NOT_AVAILABLE(), mark: h.business() }, 404)
      if (!user) return redirect(res, `/account/sign-in?next=${encodeURIComponent(opts.path)}`)
    } else if (!(await pub.open(page.plugin, page.name))) return pagesApi().send(res, { ...pub.NOT_AVAILABLE(), mark: h.business() }, 404)
    const plugin = p!
    const person: Person = user ?? pub.STRANGER
    const via = user ? "person" : "public"
    const call = async (tool: string, input?: unknown) => {
      const full = tool.includes(".") ? tool : `${plugin.name}.${tool}`
      return ctx.call(full, input ?? {}, person, { via, ...(opts.link ? { link: opts.link as any } : {}) })
    }
    const base = baseFor(req, plugin.name)
    const who = user ? { id: user.id, name: user.name } : null
    // The visitor's language (their browser's, else the business's) and their region's way, for the page's words.
    const fmt = await ctx.need<LanguageApi>("language")?.format({ accept: String(req.headers["accept-language"] ?? ""), plugin: plugin.name })
    const lang = fmt?.lang ?? "en"
    const shared = { params, user: who, url: opts.path, base, nav: nav(req), business: h.business(), path: opts.path, lang, locale: fmt?.locale ?? lang }
    // A page that says it may be kept (export const revalidate = 60) is drawn once a minute for everyone outside.
    const about = await info(plugin, page.folder, page.name)
    const keepFor = page.folder === "public" && !user && !opts.token ? about.revalidate : 0
    const cacheKey = `${plugin.name}|${page.name}|${opts.path}|${lang}`
    let drawn: Drawn | undefined
    if (keepFor > 0) {
      const had = await h.db().one<{ html: string; data: unknown; meta: any }>("select html, data, meta from site_cache where key = $1 and made_at > now() - make_interval(secs => $2)", [cacheKey, keepFor])
      if (had) drawn = { html: had.html, data: had.data, meta: had.meta }
    }
    if (!drawn) {
      try {
        drawn = await draw(plugin, page.folder, page.name, { ...shared, call })
      } catch (e: any) {
        // A page's load says a thing is not there (a Refusal "bad_input" or "not_found"): the page is a 404.
        if (e instanceof Refusal || e?.code) {
          if (["not_found", "bad_input"].includes(e.code)) return pagesApi().send(res, { ...NOT_FOUND, mark: h.business() }, 404)
          if (e.code === "needs_sign_in") return redirect(res, `/account/sign-in?next=${encodeURIComponent(opts.path)}`)
        }
        ctx.log(`${plugin.name}/${page.folder}/${page.name} did not draw: ${e?.message ?? e}`)
        if (ctx.mode === "real") return pagesApi().send(res, { ...pub.NOT_AVAILABLE(), mark: h.business() }, 503)
        drawn = { data: null, meta: null, html: "" }
      }
      if (keepFor > 0)
        await h.db().query("insert into site_cache (key, html, data, meta, made_at) values ($1, $2, $3::jsonb, $4::jsonb, now()) on conflict (key) do update set html = excluded.html, data = excluded.data, meta = excluded.meta, made_at = now()", [cacheKey, drawn.html, JSON.stringify(drawn.data ?? null), JSON.stringify(drawn.meta ?? null)])
    }
    // The layout wraps it, drawn in its own plugin's process; the page goes where the layout puts its children.
    const lp = layoutPlugin()
    let html = drawn.html
    if (lp) {
      try {
        const l = await draw(lp, "public", "_layout", { ...shared, base: baseFor(req, lp.name), user: who, slot: true, call: async () => undefined })
        html = l.html.includes("<singular-slot></singular-slot>") ? l.html.replace("<singular-slot></singular-slot>", () => `<div data-singular-page="">${html}</div>`) : l.html + html
      } catch (e: any) {
        ctx.log(`${lp.name}/public/_layout did not draw: ${e?.message ?? e}`)
        if (ctx.mode === "real") return pagesApi().send(res, { ...pub.NOT_AVAILABLE(), mark: h.business() }, 503)
      }
    } else
      html = `<div class="flex min-h-dvh flex-col bg-background"><main class="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-8 sm:px-6 sm:py-12">${html}</main><footer class="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 pb-8 text-base text-muted-foreground sm:px-6 sm:text-sm"><span class="truncate">${esc(h.business())}</span></footer></div>`
    const meta = (drawn.meta ?? {}) as { title?: string; description?: string; image?: string; noindex?: boolean }
    const title = meta.title ? String(meta.title) : `${plugin.title} · ${h.business()}`
    const canonical = `${siteAddress()}${opts.path}`
    const noindex = page.folder === "users" || !!opts.token || meta.noindex
    const appAt = appFor(opts.path)
    const head = [
      meta.description ? `<meta name="description" content="${esc(meta.description)}">` : "",
      `<meta property="og:title" content="${esc(title)}">`,
      meta.description ? `<meta property="og:description" content="${esc(meta.description)}">` : "",
      meta.image ? `<meta property="og:image" content="${esc(meta.image)}">` : "",
      `<meta property="og:site_name" content="${esc(h.business())}">`,
      noindex ? `<meta name="robots" content="noindex">` : `<link rel="canonical" href="${esc(canonical)}">`,
      `<link rel="stylesheet" href="/_ui/public/${plugin.name}.css">`,
      lp && lp.name !== plugin.name ? `<link rel="stylesheet" href="/_ui/public/${lp.name}.css">` : "",
      `<link rel="manifest" href="/_site/app.webmanifest${appAt ? `?at=${encodeURIComponent(appAt)}` : ""}">`,
      `<link rel="icon" href="/_ui/icon/app.svg" type="image/svg+xml">`,
      `<link rel="apple-touch-icon" href="/_ui/icon/app-180.png">`,
      `<meta name="apple-mobile-web-app-title" content="${esc(appAt ? config().apps![appAt]!.name : h.business())}">`,
      `<meta name="mobile-web-app-capable" content="yes">`,
    ].join("")
    const boot = h.boot(
      {
        surface: "public",
        business: h.business(),
        public: { plugin: plugin.name, page: page.name, folder: page.folder, title, lang, locale: fmt?.locale ?? lang, ...(opts.token ? { token: opts.token } : {}), params, data: drawn.data ?? null, base, path: opts.path, user: who, nav: nav(req), ...(lp ? { layout: lp.name, layoutBase: baseFor(req, lp.name) } : {}) },
      },
      title,
      head,
    )
    const out = boot.replace('<div id="root"></div>', () => `<div id="root">${html}</div>`).replace(/<html lang="[^"]*"/, `<html lang="${lang}"`)
    const csp = siteCsp(about.csp)
    return h.sendHtml(res, out, 200, { "content-security-policy": csp, "cache-control": user ? "private, no-store" : "no-cache", vary: "cookie, accept-language" })
  }

  const appFor = (path: string) => {
    const apps = Object.keys(config().apps ?? {}).sort((a, b) => b.length - a.length)
    return apps.find((a) => path === a || path.startsWith(`${a}/`))
  }

  // ---------- addresses ----------

  /** /p/<plugin>/<page…>[/<private link>]: the Site as the team's address shows it, and private links. */
  ctx.route("/p", async (req, res, url) => {
    if (req.method !== "GET") return false
    const m = /^\/p\/([a-z][a-z0-9-]*)(\/.*)?$/.exec(url.pathname)
    if (!m) return url.pathname === "/p" || url.pathname === "/p/" ? pagesApi().send(res, { ...pub.NOT_AVAILABLE(), mark: h.business() }, 404) : false
    const plugin = m[1]!
    const rest = (m[2] ?? "").replace(/\/+$/, "")
    const mine = all()
      .filter((x) => x.plugin === plugin)
      .map((x) => ({ ...x, parts: [plugin, ...pathOf(x.name).split("/").filter(Boolean)] }))
    const hit = match(mine, `/${plugin}${rest}`)
    if (hit && !(onSite(req) && config().domain)) return sendPage(req, res, hit, { path: url.pathname.replace(/\/+$/, "") })
    // A private link: a public page with a long random part only that link has.
    const t = /^\/([a-z][a-z0-9_-]*)\/([A-Za-z0-9_-]{20,})$/.exec(rest)
    if (t) {
      const page = t[1]!
      if (!(await pub.open(plugin, page))) return pagesApi().send(res, { ...pub.NOT_AVAILABLE(), mark: h.business() }, 404)
      const link = await pub.readLink(plugin, t[2]!)
      if (!link || link.page !== page) return pagesApi().send(res, { ...pub.GONE(), mark: h.business() }, 410)
      return sendPage(req, res, { page: { plugin, folder: "public", name: page, parts: [] }, params: {} }, { token: t[2]!, link, path: url.pathname })
    }
    // A file beside its pages: /p/<plugin>/og.png.
    if (rest && !(onSite(req) && config().domain) && (await sendFile(res, plugin, rest))) return true
    return pagesApi().send(res, { ...pub.NOT_AVAILABLE(), mark: h.business() }, 404)
  })

  // The calls a Site page makes: as its signed-in user, or as someone outside on a public page.
  ctx.route("/_site", async (req, res, url) => {
    if (url.pathname === "/_site/call" && req.method === "POST") {
      if (!sameOrigin(req) || req.headers["x-singular"] !== "1") return sendJson(res, 403, { ok: false, error: "not_allowed", message: serverText("server.ui.site.thatDidNotComeFromThis") })
      const ip = ipOf(req)
      if (await pub.limit.blocked(ip)) return sendJson(res, 429, { ok: false, error: "not_allowed", message: serverText("server.ui.site.tooManyTriesWaitAMinute") }, { "retry-after": "60" })
      await pub.limit.hit(ip)
      let b: Record<string, any>
      try {
        b = await readBody(req, 256 * 1024)
      } catch (e) {
        if (e instanceof BodyTooLarge) throw e
        return sendJson(res, 400, { ok: false, error: "bad_input", message: serverText("server.ui.site.sendJson") })
      }
      const plugin = String(b.plugin ?? "")
      const page = String(b.page ?? "index")
      const folder = b.folder === "users" ? "users" : "public"
      const tool = String(b.tool ?? "")
      const user = await users()?.who(req)
      const p = pub.find(plugin)
      if (!p || p.state !== "running" || (await h.isOff(p.name)) || !/^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)?$/.test(tool)) return sendJson(res, 200, { ok: false, error: "not_shared", message: pub.NOT_AVAILABLE().title })
      if (folder === "users" && !user) return sendJson(res, 401, { ok: false, error: "needs_sign_in", message: serverText("server.ui.site.signInAgain") })
      const portableForm = p.runtime === "portable-v1"
      if (portableForm && (folder !== "public" || tool.includes(".") && !tool.startsWith(plugin + "."))) return sendJson(res, 200, { ok: false, error: "not_shared", message: pub.NOT_AVAILABLE().title })
      if (folder === "public" && (!user || portableForm) && !(await pub.open(plugin, page))) return sendJson(res, 200, { ok: false, error: "not_shared", message: pub.NOT_AVAILABLE().title })
      let link: unknown
      if (b.token !== undefined) {
        link = await pub.readLink(plugin, String(b.token))
        if (!link || (link as any).page !== page) return sendJson(res, 200, { ok: false, error: "not_shared", message: pub.GONE().title })
      }
      try {
        const full = tool.includes(".") ? tool : `${plugin}.${tool}`
        const result = await ctx.call(full, b.input ?? {}, user ?? pub.STRANGER, { via: user && !portableForm ? "person" : "public", ...(link ? { link: link as any } : {}) })
        return sendJson(res, 200, { ok: true, result: result ?? null })
      } catch (e: any) {
        return sendJson(res, 200, { ok: false, error: e?.code ?? serverText("server.ui.site.failed"), message: String(e?.message ?? e) })
      }
    }
    if (url.pathname === "/_site/app.webmanifest" && req.method === "GET") {
      const at = url.searchParams.get("at")
      const app = at ? config().apps?.[at] : undefined
      const name = app?.name ?? h.business()
      const start = app ? at! : "/"
      const scope = app ? `${at}/` : "/"
      return pub.manifest(res, { id: start, name, short_name: name.slice(0, 12), description: `${name}, from ${h.business()}.`, start_url: start, scope, display: "standalone", background_color: "#ffffff", theme_color: "#ffffff", icons: pub.icons("app") })
    }
    if (url.pathname === "/_site/sw.js" && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "service-worker-allowed": "/", "x-content-type-options": "nosniff" })
      res.end(SITE_WORKER)
      return true
    }
    // A user's installed app asks to be nudged: the push address, kept for that user.
    if (url.pathname === "/_site/nudge" && req.method === "POST") {
      if (!sameOrigin(req) || req.headers["x-singular"] !== "1") return sendJson(res, 403, { ok: false, error: "not_allowed", message: serverText("server.ui.site.thatDidNotComeFromThis") })
      const user = await users()?.who(req)
      if (!user) return sendJson(res, 401, { ok: false, error: "needs_sign_in", message: serverText("server.ui.site.signInAgain") })
      const b = await readBody(req, 8 * 1024).catch(() => ({}) as Record<string, any>)
      const endpoint = String((b as any).endpoint ?? "")
      if ((b as any).off) {
        await h.db().query("delete from site_nudges where endpoint = $1 and user_id = $2", [endpoint, user.id])
        return sendJson(res, 200, { ok: true, result: { here: false } })
      }
      try {
        const u = new URL(endpoint)
        if (!/^https?:$/.test(u.protocol) || endpoint.length > 1000) throw new Error()
      } catch {
        return sendJson(res, 200, { ok: false, error: "bad_input", message: serverText("server.ui.site.thatIsNotABrowserS") })
      }
      await h.db().query("insert into site_nudges (endpoint, user_id) values ($1, $2) on conflict (endpoint) do update set user_id = $2, made_at = now()", [endpoint, user.id])
      const v = vaultClient()
      return sendJson(res, 200, { ok: true, result: { here: true, key: v ? await v.pushKey().catch(() => null) : null } })
    }
    if (url.pathname === "/_site/nudge-key" && req.method === "GET") {
      const v = vaultClient()
      return sendJson(res, 200, { ok: true, result: { key: v ? await v.pushKey().catch(() => null) : null } })
    }
    return false
  })

  // A nudge to a user's installed apps: it says only that there is something new; ctx.notify uses it first.
  ctx.provide("site-nudge", {
    async sendUser(id: string) {
      const v = vaultClient()
      if (!v) return false
      if (!(await nudgeWindow(h.db(), "user", id, 30))) return true
      let any = false
      const contact = siteAddress().startsWith("https:") ? siteAddress() : "mailto:nobody@invalid"
      for (const r of await h.db().query<{ endpoint: string }>("select endpoint from site_nudges where user_id = $1", [id])) {
        const a = await v.push(r.endpoint, contact).catch((e: any): { ok: boolean; gone?: boolean; message?: string } => ({ ok: false, message: String(e?.message ?? e) }))
        if (a.gone) await h.db().query("delete from site_nudges where endpoint = $1", [r.endpoint])
        else if (a.ok) any = true
      }
      return any
    },
  })

  ctx.route("/sitemap.xml", async (req, res) => {
    if (req.method !== "GET") return false
    const urls: string[] = []
    const on = onSite(req) || !config().domain
    for (const pg of all()) {
      if (pg.folder !== "public" || !(await pub.open(pg.plugin, pg.name))) continue
      const address = (x: string) => (onSite(req) ? `${siteAddress()}${x}` : `${ctx.address()}/p/${pg.plugin}${x.slice((mounts().get(pg.plugin) ?? "").replace(/^\/$/, "").length)}`)
      if (!pg.parts.some((x) => x.startsWith("["))) {
        urls.push(address(pg.at))
        continue
      }
      // A page with [id] names the tool that lists its ids: export const sitemap = { tool: "classes", id: "id" }.
      const p = pub.find(pg.plugin)!
      const i = await info(p, "public", pg.name)
      if (!i.sitemap?.tool) continue
      try {
        const rows = (await ctx.call(`${p.name}.${i.sitemap.tool}`, {}, pub.STRANGER, { via: "public" })) as any[]
        const key = pg.parts.find((x) => x.startsWith("["))!.slice(1, -1)
        for (const r of (Array.isArray(rows) ? rows : []).slice(0, 5000)) {
          const v = r?.[i.sitemap.id ?? key] ?? r?.id
          if (v === undefined || v === null) continue
          urls.push(address(pg.at.replace(`[${key}]`, encodeURIComponent(String(v)))))
        }
      } catch {}
    }
    res.writeHead(200, { "content-type": "application/xml; charset=utf-8", "cache-control": "no-cache" })
    res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${on ? urls.map((u) => `  <url><loc>${esc(u)}</loc></url>`).join("\n") : ""}\n</urlset>\n`)
    return true
  })
  ctx.route("/robots.txt", async (req, res) => {
    if (req.method !== "GET") return false
    const site = onSite(req) || !config().domain
    // The Site is for finding; the team's app and every account page are not. A deployed team address says so whole.
    const lines = site
      ? ["User-agent: *", "Disallow: /account", "Disallow: /_site/", "Disallow: /_ui/", ...all().filter((x) => x.folder === "users").map((x) => `Disallow: ${onSite(req) ? x.at : `/p/${x.plugin}`}`), "", `Sitemap: ${onSite(req) ? siteAddress() : ctx.address()}/sitemap.xml`]
      : ["User-agent: *", "Disallow: /"]
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" })
    res.end(`${[...new Set(lines)].join("\n")}\n`)
    return true
  })

  // What a request on the Site's own name may reach: its pages, accounts, and what pages load. Nothing of the team's.
  const SITE_OWN = /^\/(account(\/|$)|_site\/|_ui\/(public|users|assets|icon)\/|_ui\/icon|sitemap\.xml$|robots\.txt$|_mail\/events$|_singular\/status$|_live(\/|$)|oauth2?\/|\.well-known\/)/
  /**
   * A file beside a plugin's pages in public/ (an image, a font, a favicon), at its own address, while its pages are
   * open. Only the types in SITE_FILES; no code, no names starting with _ or a dot.
   */
  const sendFile = async (res: http.ServerResponse, plugin: string, rel: string): Promise<boolean> => {
    const parts = rel.split("/").filter(Boolean)
    if (!parts.length || parts.some((x) => !/^[A-Za-z0-9][\w.-]*$/.test(x))) return false
    const type = SITE_FILES[path.extname(parts[parts.length - 1]!).toLowerCase()]
    if (!type) return false
    const p = pub.find(plugin)
    if (!p || !mine(p)) return false
    const file = path.join(p.dir, "public", ...parts)
    let stat: fs.Stats
    try {
      stat = fs.statSync(file)
    } catch {
      return false
    }
    if (!stat.isFile()) return false
    const first = publicPages(p.dir)[0]
    if (!first || !(await pub.open(p.name, first))) return false
    res.writeHead(200, { "content-type": type, "content-length": String(stat.size), "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" })
    res.end(fs.readFileSync(file))
    return true
  }
  /** The file a path on the Site's own name names: under the mount of the plugin it falls in. */
  const siteFile = async (res: http.ServerResponse, at: string): Promise<boolean> => {
    const ordered = [...mounts().entries()].sort((a, b) => b[1].length - a[1].length)
    for (const [plugin, mount] of ordered) {
      if (mount !== "/" && at !== mount && !at.startsWith(`${mount}/`)) continue
      return sendFile(res, plugin, mount === "/" ? at : at.slice(mount.length))
    }
    return false
  }

  const serve = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL, rest: () => Promise<boolean>) => {
    // www.<domain>: the same Site, on the domain itself.
    const c = config()
    if (c.domain && hostOf(req) === `www.${c.domain.toLowerCase()}`) {
      res.writeHead(308, { location: `${siteAddress()}${url.pathname}${url.search}`, "cache-control": "no-cache" })
      res.end()
      return true
    }
    if (SITE_OWN.test(url.pathname)) {
      if (await rest()) return true
      return pagesApi().send(res, { ...NOT_FOUND, mark: h.business() }, 404)
    }
    if (req.method !== "GET") return pagesApi().send(res, { ...NOT_FOUND, mark: h.business() }, 404)
    const path = url.pathname.replace(/\/+$/, "") || "/"
    const hit = match(all(), path)
    if (!hit) {
      if (await siteFile(res, path)) return true
      return pagesApi().send(res, { ...NOT_FOUND, mark: h.business() }, 404)
    }
    return sendPage(req, res, hit, { path })
  }

  const api: SiteApi = {
    onSite,
    address: siteAddress,
    serve,
    pages: () => all().map((x) => ({ address: x.at, plugin: x.plugin, folder: x.folder, name: x.name })),
    problems,
    front: async (req, res) => {
      const f = await pub.front()
      if (!f) return false
      return sendPage(req, res, { page: { plugin: f.name, folder: "public", name: "index", parts: [] }, params: {} }, { path: "/" })
    },
  }
  ctx.provide("site", api)
  return api
}

/** The Site's worker: offline, a page opened before shows its last copy; a nudge says there is something new. */
const SITE_WORKER = `// The Site's worker: the last copy of each page for when the network is gone, and the nudge.
const CACHE = "singular-site-v1"
self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()))
self.addEventListener("fetch", (e) => {
  const r = e.request
  if (r.method !== "GET" || new URL(r.url).origin !== location.origin) return
  const u = new URL(r.url)
  // Never a copy of an account page, a call or an answer for one person.
  if (u.pathname.startsWith("/account") || u.pathname.startsWith("/_site/") || u.pathname.startsWith("/_live")) return
  const asset = u.pathname.startsWith("/_ui/assets/") || u.pathname.startsWith("/_ui/icon/")
  if (r.mode !== "navigate" && !asset && !u.pathname.startsWith("/_ui/public/") && !u.pathname.startsWith("/_ui/users/")) return
  e.respondWith((async () => {
    const c = await caches.open(CACHE)
    try {
      const fresh = await fetch(r)
      if (fresh.ok && !(fresh.headers.get("cache-control") || "").includes("private")) c.put(r, fresh.clone())
      return fresh
    } catch (err) {
      const had = await c.match(r)
      if (had) return had
      if (r.mode === "navigate") return new Response("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>Offline</title><body style='font-family:system-ui;padding:2rem'><h1>You are offline</h1><p>This page was not opened here before. It opens once you are back online.</p>", { headers: { "content-type": "text/html; charset=utf-8" } })
      throw err
    }
  })())
})
self.addEventListener("push", (e) => {
  e.waitUntil(self.registration.showNotification("Something new for you", { tag: "new", icon: "/_ui/icon/app-192.png", badge: "/_ui/icon/app-192.png", data: { url: "/" } }))
})
self.addEventListener("notificationclick", (e) => {
  e.notification.close()
  e.waitUntil(self.clients.openWindow("/"))
})
`
