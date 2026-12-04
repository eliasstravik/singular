import { serverText } from "../../src/i18n.ts"
// Public and installed: a plugin's public pages (/p/<plugin>/…) and private links, the installable web app (the whole
// Singular, or one plugin's page as its own app) with its icons and its worker, and the nudge.
import { createHash, randomBytes } from "node:crypto"
import type http from "node:http"
import { type Db, type Person, type PluginCtx, type PluginInfo, Refusal } from "../../src/index.ts"
import type { Manifest } from "../../src/manifest.ts"
import { BodyTooLarge, ipOf, type PagesApi, readBody, sameOrigin, sendJson } from "../../src/page.ts"
import { vaultClient } from "../../src/vault.ts"
import { Limiter } from "../members/secrets.ts"
import { buildView, publicPages, screenFiles, viewsCss } from "./compile.ts"
import { colourOf, iconPng, iconSvg, letterOf, MAIN } from "./icon.ts"

/** Someone outside, on a public page: no member's rights. */
const STRANGER: Person = { id: "outside", name: "Someone outside", role: "Guest" }

/** Strangers: at most 60 calls a minute from one address (a page counts as one). */
export const PUBLIC_PER_MINUTE = 60
const NOT_AVAILABLE = () => ({ title: serverText("server.ui.public.thisPageIsNotAvailable"), lead: serverText("server.ui.public.askWhoeverSentYouHereFor") })
const GONE = () => ({ title: serverText("server.ui.public.thisLinkNoLongerWorks"), lead: serverText("server.ui.public.itHasRunOutOrWas") })

/** What a plugin makes private links with: ctx.links in its tools. */
export type LinksCtx = {
  /** A public page's address with a long random part only this link has. `ends` makes it stop working then. */
  make: (page: string, opts?: { data?: unknown; ends?: Date | string }) => Promise<{ link: string; endsAt?: string }>
  /** Make a private link stop working (the whole link, or its random part). */
  end: (link: string) => Promise<boolean>
}

type PublicPlace = { tools?: string[]; accounts?: string[]; front?: boolean }
type Places = { sidebar?: false | { view?: string }; public?: true | PublicPlace; app?: boolean | { view: string } }

export type Helpers = {
  db: () => Db
  people: () => { who: (req: http.IncomingMessage) => Promise<Person | undefined>; mayUse: (p: Person, n: string) => Promise<boolean>; isPublic: (n: string) => Promise<boolean> } | undefined
  business: () => string
  /** The business's own look: its brand colour and logo (an address), when set. */
  brand: () => { name: string; color?: string; logo?: string }
  manifestOf: (p: PluginInfo) => Manifest | undefined
  viewsOf: (p: PluginInfo) => string[]
  isOff: (name: string) => Promise<boolean>
  boot: (data: Record<string, unknown>, title: string, head?: string) => string
  sendHtml: (res: http.ServerResponse, html: string, status?: number, headers?: Record<string, string | string[]>) => boolean
}

const hash = (t: string) => createHash("sha256").update(t).digest("base64url")
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

export function startPublic(ctx: PluginCtx, h: Helpers) {
  // Strangers' tries, counted in this plugin's own table: they hold across a restart and across boxes.
  const limit = new Limiter(PUBLIC_PER_MINUTE, 60_000, "public", { query: (s, p) => h.db().query(s, p) })
  const placesOf = (p: PluginInfo) => (h.manifestOf(p)?.places ?? {}) as Places
  const publicOf = (p: PluginInfo): PublicPlace | undefined => {
    const v = placesOf(p).public
    return v === true ? {} : v && typeof v === "object" ? v : undefined
  }
  const find = (name: string) => ctx.plugins().find((x) => x.name === name && x.from !== "base")

  /** Is this plugin's public page open: it has the place and the page, runs, is on, and its Share lets anyone in. */
  const open = async (name: string, page: string) => {
    const p = find(name)
    if (!p || p.state !== "running" || !publicOf(p) || !publicPages(p.dir).includes(page)) return undefined
    if (await h.isOff(p.name)) return undefined
    const people = h.people()
    if (!people || !(await people.isPublic(p.name))) return undefined
    return p
  }

  /** The plugin whose public index answers at the address's front page, when one is named and open. */
  const front = async () => {
    for (const p of ctx.plugins()) if (p.from !== "base" && publicOf(p)?.front && (await open(p.name, "index"))) return p
    return undefined
  }

  // ---------- private links ----------

  const readLink = async (plugin: string, token: string) => {
    if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) return undefined
    const r = await h.db().one<{ page: string; data: unknown; ends_at: Date | null }>("select page, data, ends_at from private_links where id = $1 and plugin = $2 and (ends_at is null or ends_at > now())", [hash(token), plugin])
    return r ? { page: r.page, data: r.data, ...(r.ends_at ? { endsAt: new Date(r.ends_at).toISOString() } : {}) } : undefined
  }

  ctx.give("links", (p): LinksCtx => ({
    async make(page, o = {}) {
      if (!publicPages(p.dir).includes(page)) throw new Refusal("bad_input", serverText("server.ui.public.hasNoPublicPageAddPublic", { title: p.title, page, page1: page }))
      const ends = o.ends === undefined ? null : new Date(o.ends)
      if (ends && Number.isNaN(+ends)) throw new Refusal("bad_input", serverText("server.ui.public.aPrivateLinkSEndIs"))
      // 32 random bytes: the part of the address nobody can guess.
      const token = randomBytes(32).toString("base64url")
      await h.db().query("insert into private_links (id, plugin, page, data, ends_at) values ($1, $2, $3, $4::jsonb, $5)", [hash(token), p.name, page, JSON.stringify(o.data ?? null), ends])
      await h.db().query("delete from private_links where ends_at < now() - interval '30 days'")
      return { link: `${ctx.address()}/p/${p.name}/${page}/${token}`, ...(ends ? { endsAt: ends.toISOString() } : {}) }
    },
    async end(link) {
      const token = link.split("/").pop() ?? ""
      return (await h.db().query("delete from private_links where id = $1 and plugin = $2 returning id", [hash(token), p.name])).length > 0
    },
  }))

  // ---------- public pages ----------

  const pages = () => ctx.need<PagesApi>("pages")!
  const tooMany = (res: http.ServerResponse) => pages().send(res, { title: serverText("server.ui.public.tooManyTries"), lead: serverText("server.ui.public.waitAMinuteThenTryAgain") }, 429, { "retry-after": "60" })

  // A public page's code, its styles, and the calls it makes: open only while its page is.
  const siteCode = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => {
    const js = /^\/_ui\/(public|users)\/([a-z][a-z0-9-]*)\/(.+)\.js$/.exec(url.pathname)
    if (js && req.method === "GET") {
      const folder = js[1] as "public" | "users"
      const pageName = decodeURIComponent(js[3]!)
      // A users/ page's code is open while its plugin runs: what it shows comes from tools, as the signed-in user.
      const p = folder === "users" ? (find(js[2]!)?.state === "running" && publicPages(find(js[2]!)!.dir, "users").includes(pageName) ? find(js[2]!) : undefined) : pageName === "_layout" ? find(js[2]!) : await open(js[2]!, pageName)
      let code: string
      try {
        if (!p) throw new Error("This page is not available.")
        code = await buildView(p.name, p.dir, pageName, { folder, minify: ctx.mode === "real" })
      } catch (e: any) {
        code = `globalThis.__singular.fail(${JSON.stringify(`${js[2]}/${folder}:${pageName}`)}, ${JSON.stringify(ctx.mode === "dev" ? (e?.errors?.[0]?.text ?? e?.message ?? String(e)) : "This page is not available.")});`
      }
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" })
      res.end(code)
      return true
    }
    const css = /^\/_ui\/public\/([a-z][a-z0-9-]*)\.css$/.exec(url.pathname)
    if (css && req.method === "GET") {
      const p = find(css[1]!)
      res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" })
      res.end(p ? await viewsCss([...screenFiles(p.dir, "public"), ...screenFiles(p.dir, "users")]) : "")
      return true
    }
    if (url.pathname === "/_ui/public/call" && req.method === "POST") {
      if (!sameOrigin(req) || req.headers["x-singular"] !== "1") return sendJson(res, 403, { ok: false, error: "not_allowed", message: serverText("server.ui.public.thatDidNotComeFromThis") })
      const ip = ipOf(req)
      if (await limit.blocked(ip)) return sendJson(res, 429, { ok: false, error: "not_allowed", message: serverText("server.ui.public.tooManyTriesWaitAMinute") }, { "retry-after": "60" })
      await limit.hit(ip)
      let b: Record<string, any>
      try {
        b = await readBody(req, 256 * 1024)
      } catch (e) {
        if (e instanceof BodyTooLarge) throw e
        return sendJson(res, 400, { ok: false, error: "bad_input", message: serverText("server.ui.public.sendJson") })
      }
      const name = String(b.plugin ?? "")
      const tool = String(b.tool ?? "")
      const page = String(b.page ?? "index")
      const p = await open(name, page)
      if (!p || !/^[a-z][a-z0-9_-]*$/.test(tool)) return sendJson(res, 200, { ok: false, error: "not_shared", message: NOT_AVAILABLE().title })
      let link: Awaited<ReturnType<typeof readLink>>
      if (b.token !== undefined) {
        link = await readLink(p.name, String(b.token))
        if (!link || link.page !== page) return sendJson(res, 200, { ok: false, error: "not_shared", message: GONE().title })
      }
      try {
        const result = await ctx.call(`${p.name}.${tool}`, b.input ?? {}, STRANGER, { via: "public", ...(link ? { link } : {}) })
        return sendJson(res, 200, { ok: true, result: result ?? null })
      } catch (e: any) {
        return sendJson(res, 200, { ok: false, error: e?.code ?? serverText("server.ui.public.failed"), message: String(e?.message ?? e) })
      }
    }
    return false
  }
  ctx.route("/_ui/public", siteCode)
  ctx.route("/_ui/users", siteCode)

  // ---------- the installable web app ----------

  /** The page a plugin's own app opens on, or undefined when it has none (places.app false, or no screens). */
  const appView = (p: PluginInfo) => {
    const a = placesOf(p).app
    if (a === false) return undefined
    const views = h.viewsOf(p)
    const v = (a && typeof a === "object" ? a.view : undefined) ?? (placesOf(p).sidebar as any)?.view ?? views[0]
    return v && views.includes(v) ? v : undefined
  }

  /** The tags that name the app's manifest and icons, for a page's head: the whole app's, or one plugin's. */
  const iconHead = (plugin?: PluginInfo) => {
    const name = plugin ? plugin.name : "app"
    const title = plugin ? plugin.title : h.business()
    return [
      `<link rel="manifest" href="/_ui/app${plugin ? `/${plugin.name}` : ""}.webmanifest" crossorigin="use-credentials">`,
      // The business's logo is the tab's icon when it has one; one plugin's own app keeps its letter.
      !plugin && h.brand().logo ? `<link rel="icon" href="${esc(h.brand().logo)}">` : `<link rel="icon" href="/_ui/icon/${name}.svg" type="image/svg+xml">`,
      `<link rel="apple-touch-icon" href="/_ui/icon/${name}-180.png">`,
      `<meta name="apple-mobile-web-app-title" content="${esc(title)}">`,
      `<meta name="mobile-web-app-capable" content="yes">`,
      `<meta name="apple-mobile-web-app-capable" content="yes">`,
      `<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">`,
      `<meta name="theme-color" content="#0a0a0a" media="(prefers-color-scheme: dark)">`,
    ].join("")
  }

  /** The head for a page in the frame: a plugin's own page names that plugin's app, any other the whole one's. */
  const headFor = async (person: Person | undefined, pathname: string) => {
    const first = pathname.split("/")[1] ?? ""
    const p = find(first)
    if (person && p && p.state === "running" && appView(p) && (await h.people()?.mayUse(person, p.name)) !== false) return iconHead(p)
    return iconHead()
  }

  const icons = (name: string) => [
    { src: `/_ui/icon/${name}-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
    { src: `/_ui/icon/${name}-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
    { src: `/_ui/icon/${name}-512-mask.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    { src: `/_ui/icon/${name}.svg`, sizes: "any", type: "image/svg+xml", purpose: "any" },
  ]

  const manifest = (res: http.ServerResponse, m: Record<string, unknown>) => {
    res.writeHead(200, { "content-type": "application/manifest+json; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff" })
    res.end(JSON.stringify(m))
    return true
  }

  const appRoute = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => {
    if (req.method !== "GET") return false
    if (url.pathname === "/_ui/app.webmanifest") {
      const name = h.business()
      return manifest(res, { id: "/", name, short_name: name.slice(0, 12), description: `${name}'s own app.`, start_url: "/", scope: "/", display: "standalone", background_color: "#ffffff", theme_color: "#ffffff", icons: icons("app") })
    }
    const m = /^\/_ui\/app\/([a-z][a-z0-9-]*)\.webmanifest$/.exec(url.pathname)
    if (!m) return false
    // One plugin's page as its own app: only for someone it is shared with.
    const person = await h.people()?.who(req)
    const p = find(m[1]!)
    if (!person || !p || p.state !== "running" || !appView(p) || !(await h.people()?.mayUse(person, p.name))) return sendJson(res, 404, { error: "not_found", message: serverText("server.ui.public.noAppAnswersAtThisAddress") })
    return manifest(res, {
      id: `/${p.name}`,
      name: p.title,
      short_name: p.title.slice(0, 12),
      description: `${p.title}, at ${h.business()}.`,
      start_url: `/${p.name}?app=${p.name}`,
      scope: `/${p.name}`,
      display: "standalone",
      background_color: "#ffffff",
      theme_color: "#ffffff",
      icons: icons(p.name),
    })
  }
  ctx.route("/_ui/app.webmanifest", appRoute)
  ctx.route("/_ui/app", appRoute)

  ctx.route("/_ui/icon", async (req, res, url) => {
    if (req.method !== "GET") return false
    const m = /^\/_ui\/icon\/([a-z][a-z0-9-]*?)(?:-(180|192|512)(-mask)?)?\.(png|svg)$/.exec(url.pathname)
    if (!m || (m[4] === "png") !== !!m[2]) return false
    const p = m[1] === "app" ? undefined : find(m[1]!)
    if (m[1] !== "app" && !p) return false
    const letter = letterOf(p ? p.title : h.business())
    const own = !p && h.brand().color ? h.brand().color!.match(/[0-9a-f]{2}/gi)!.map((x) => parseInt(x, 16)) : undefined
    const colour = p ? colourOf(p.name) : own && own.length === 3 ? (own as [number, number, number]) : MAIN
    const body = m[4] === "svg" ? iconSvg({ letter, colour }) : iconPng({ letter, colour, size: Number(m[2]), maskable: !!m[3] || m[2] === "180" })
    res.writeHead(200, { "content-type": m[4] === "svg" ? "image/svg+xml" : "image/png", "cache-control": "public, max-age=3600", "x-content-type-options": "nosniff" })
    res.end(body)
    return true
  })

  // The app's worker: it shows the nudge, and opens Approvals when it is tapped. It keeps no copy of any page.
  ctx.route("/_ui/sw.js", async (req, res) => {
    if (req.method !== "GET") return false
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "service-worker-allowed": "/", "x-content-type-options": "nosniff" })
    res.end(WORKER)
    return true
  })

  // ---------- the nudge ----------

  const contact = () => (ctx.address().startsWith("https:") ? ctx.address() : "mailto:nobody@invalid")
  ctx.provide("nudge", {
    /** Nudge these members' installed apps: "Something is waiting for you". At most one a minute per member. */
    async send(ids: string[]) {
      const v = vaultClient()
      if (!v) return
      for (const id of ids) {
        if (!(await nudgeWindow(h.db(), "member", id, 60))) continue
        for (const r of await h.db().query<{ endpoint: string }>("select endpoint from nudges where member = $1", [id])) {
          const a = await v.push(r.endpoint, contact()).catch((e: any): { ok: boolean; status?: number; gone?: boolean; message?: string } => ({ ok: false, gone: false, message: String(e?.message ?? e) }))
          if (a.gone) await h.db().query("delete from nudges where endpoint = $1", [r.endpoint])
          else if (a.ok) await h.db().query("update nudges set nudged_at = now() where endpoint = $1", [r.endpoint])
          else ctx.log(`a nudge did not go out: ${a.message ?? a.status}`)
        }
      }
    },
  })

  const endpointOf = (x: unknown) => {
    const e = String(x ?? "")
    try {
      const u = new URL(e)
      if ((u.protocol === "https:" || u.protocol === "http:") && e.length <= 1000) return e
    } catch {}
    throw new Refusal("bad_input", serverText("server.ui.public.thatIsNotABrowserS"))
  }
  ctx.tool("nudges", {
    does: "View",
    about: "Nudges: whether this browser (by its push address) nudges you when an approval waits for your yes, how many of your devices do, and the sender key a browser subscribes with.",
    input: { type: "object", properties: { endpoint: { type: "string" } } },
    run: async (i: { endpoint?: string }, c) => {
      const v = vaultClient()
      const rows = await h.db().query<{ endpoint: string }>("select endpoint from nudges where member = $1", [c.person.id])
      return { key: v ? await v.pushKey().catch(() => null) : null, devices: rows.length, here: !!i.endpoint && rows.some((r) => r.endpoint === i.endpoint) }
    },
  })
  ctx.tool("nudge_on", {
    does: "Edit",
    activity: false,
    about: 'Let this browser nudge you: it shows only "Something is waiting for you" when an approval waits for your yes, never what it is.',
    input: { type: "object", properties: { endpoint: { type: "string" }, device: { type: "string" } }, required: ["endpoint"] },
    run: async (i: { endpoint: string; device?: string }, c) => {
      const e = endpointOf(i.endpoint)
      await h.db().query("insert into nudges (endpoint, member, device) values ($1, $2, $3) on conflict (endpoint) do update set member = $2, device = $3, made_at = now()", [e, c.person.id, String(i.device ?? "").slice(0, 120)])
      return { here: true }
    },
  })
  ctx.tool("nudge_off", {
    does: "Edit",
    activity: false,
    about: "Stop this browser nudging you.",
    input: { type: "object", properties: { endpoint: { type: "string" } }, required: ["endpoint"] },
    run: async (i: { endpoint: string }, c) => {
      await h.db().query("delete from nudges where endpoint = $1 and member = $2", [String(i.endpoint ?? ""), c.person.id])
      return { here: false }
    },
  })

  return { front, headFor, iconHead, publicOf, appView, open, readLink, find, limit, icons, manifest, tooMany, STRANGER, NOT_AVAILABLE, GONE }
}

/** The installed app's worker. A push carries nothing: it always says the same words. */
const WORKER = `// Singular's worker: the nudge, and nothing else.
self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()))
self.addEventListener("push", (e) => {
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
    for (const c of open) c.postMessage({ singular: "waiting" })
    if (self.navigator.setAppBadge) self.navigator.setAppBadge().catch(() => {})
    await self.registration.showNotification("Something is waiting for you", { tag: "waiting", renotify: false, icon: "/_ui/icon/app-192.png", badge: "/_ui/icon/app-192.png", data: { url: "/approvals" } })
  })())
})
self.addEventListener("notificationclick", (e) => {
  e.notification.close()
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
    for (const c of open) if ("focus" in c) { c.navigate ? c.navigate("/approvals").catch(() => {}) : null; return c.focus() }
    return self.clients.openWindow("/approvals")
  })())
})
`


export async function nudgeWindow(db: Db, kind: "member" | "user", person: string, seconds: number): Promise<boolean> {
  return !!(await db.one(
    `insert into nudge_windows (kind, person) values ($1, $2)
     on conflict (kind, person) do update set sent_at = now()
     where nudge_windows.sent_at <= now() - $3 * interval '1 second' returning person`,
    [kind, person, seconds],
  ))
}
