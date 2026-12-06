// How the screens reach Singular. In the browser: this Singular's own address, as the signed-in person. In a chat:
// through the chat app, which calls the agent connection's tools as that same person. Every screen goes through one
// of the two, so Share holds on every screen.
import * as bridge from "./bridge"
import { pluginMessages, setPluginMessages } from "./words"

export class CallError extends Error {
  code: string
  detail?: unknown
  constructor(code: string, message: string, detail?: unknown) {
    super(message)
    this.code = code
    this.detail = detail
  }
}

export type Boot = { surface: "web" | "page" | "chat" | "public" | "embed"; signedIn?: boolean; live?: boolean; business?: string; page?: any; public?: SitePageBoot }

/** A Site page as the server drew it: its plugin, page, address parts, what its load gave, and the Site's menu. */
export type SitePageBoot = {
  plugin: string
  page: string
  title: string
  token?: string
  folder?: "public" | "users"
  params?: Record<string, string>
  data?: unknown
  base?: string
  path?: string
  user?: { id: string; name: string } | null
  nav?: { label: string; href: string }[]
  layout?: string
  layoutBase?: string
}

export function readBoot(): Boot {
  try {
    return JSON.parse(document.getElementById("singular-boot")?.textContent ?? "{}")
  } catch {
    return { surface: "web" }
  }
}

export const boot = readBoot()
export const inChat = boot.surface === "chat"
/** A public page: someone outside, who reaches only the tools the plugin names for its public pages. */
export const onPublic = boot.surface === "public" ? boot.public : undefined

const standalone = () => {
  try {
    return window.matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true
  } catch {
    return false
  }
}

async function publicCall(tool: string, input?: unknown) {
  const p = onPublic!
  // A public page calls its own plugin's tools by their short name ("book"), or by the full one ("bookings.book").
  const short = tool.startsWith(`${p.plugin}.`) ? tool.slice(p.plugin.length + 1) : tool
  const res = await fetch("/_site/call", { method: "POST", headers: { "content-type": "application/json", "x-singular": "1" }, body: JSON.stringify({ plugin: p.plugin, page: p.page, folder: p.folder ?? "public", ...(p.token ? { token: p.token } : {}), tool: short, input }) })
  if (res.status === 401) {
    window.location.href = `/account/sign-in?next=${encodeURIComponent(window.location.pathname)}`
    throw new CallError("needs_sign_in", "Sign in again.")
  }
  const r = await res.json().catch(() => ({ ok: false, error: "failed", message: "It did not answer." }))
  if (!r.ok) throw new CallError(r.error, r.message, r.detail)
  return r.result
}

async function webCall(tool: string, input?: unknown) {
  if (onPublic) return publicCall(tool, input)
  const res = await fetch("/_ui/call", { method: "POST", headers: { "content-type": "application/json", "x-singular": "1", ...(standalone() ? { "x-singular-app": "installed" } : {}) }, body: JSON.stringify({ tool, input }) })
  if (res.status === 401) {
    window.location.href = `/sign-in?next=${encodeURIComponent(window.location.pathname)}`
    throw new CallError("needs_sign_in", "Sign in again.")
  }
  const r = await res.json()
  if (!r.ok) throw new CallError(r.error, r.message, r.detail)
  // The tool asks you something: its question waits on Approvals, and the call goes on once you answer it there.
  if (r.result?.waitingForAnswer) {
    window.location.href = "/approvals"
    throw new CallError("needs_answer", r.result.question ?? "It asks you something.")
  }
  return r.result
}

async function chatCall(tool: string, input?: unknown) {
  const r = await bridge.callTool("call", { tool, input: input ?? {} })
  const out = r.structuredContent ?? {}
  if (r.isError || out.ok === false) throw new CallError(out.error ?? "failed", out.message ?? r.content?.[0]?.text ?? "It did not work.", out.detail)
  if (out.waitingForApproval || out.waitingForAnswer) {
    // The approval card for it, with its key, so the person's own click in this page answers it.
    const own = r._meta?.singular
    if (own?.approval && own?.key) {
      setChatKeys({ [own.approval.id]: own.key }, own.approvals)
      for (const fn of askers) fn({ approval: own.approval, key: own.key, business: own.business })
    }
    return out
  }
  return out.result
}

/** In a chat: what waits for the person's yes since the screen opened, as cards to show beside it. */
export type Ask = { approval: any; key: string; business?: string }
const askers = new Set<(a: Ask) => void>()
export function onAsk(fn: (a: Ask) => void) {
  askers.add(fn)
  return () => void askers.delete(fn)
}

/** Run a tool as the person. In a chat a send, spend or delete waits for the person's yes, and says so. */
export function call<T = any>(tool: string, input?: unknown): Promise<T> {
  return inChat ? chatCall(tool, input) : webCall(tool, input)
}

/** In a chat: the keys Singular gave this page for what waits for the person, and where their Approvals page is. */
const chatKeys = new Map<string, string>()
let chatApprovals = ""
export function setChatKeys(keys: Record<string, string> | undefined, link?: string) {
  for (const [id, k] of Object.entries(keys ?? {})) chatKeys.set(id, k)
  if (link) chatApprovals = link.replace(/^(https?:\/\/[^/]+).*$/, "$1/approvals")
}

/** Answer an approval: the person's own click. In a chat it needs the card's own key. */
export async function answer(id: string, yes: boolean, where: "approvals" | "page" | "chat", key?: string, values?: Record<string, string>, standing?: { perRun: number; perMonth: number }) {
  if (inChat) {
    const k = key ?? chatKeys.get(id)
    if (!k) throw new CallError("not_allowed", `This came after the screen opened: show it again, or answer it on the Approvals page${chatApprovals ? ` at ${chatApprovals}` : ""}.`)
    const r = await bridge.callTool("answer", { id, yes, key: k, ...(values ? { values } : {}), ...(standing ? { standing } : {}) })
    const out = r.structuredContent ?? {}
    if (r.isError || out.ok === false) throw new CallError(out.error ?? "failed", out.message ?? "It did not work.")
    return out
  }
  const res = await fetch("/_approvals/answer", { method: "POST", headers: { "content-type": "application/json", "x-singular": "1" }, body: JSON.stringify({ id, yes, where, ...(values ? { values } : {}), ...(standing ? { standing } : {}) }) })
  const r = await res.json()
  if (!r.ok) throw new CallError(r.error, r.message)
  return r.result
}

// ---------- something changed: the frame and the lists read again ----------

const subs = new Set<() => void>()
export function onChange(fn: () => void) {
  subs.add(fn)
  return () => void subs.delete(fn)
}
export function changed() {
  for (const fn of subs) fn()
}

// ---------- screens: a plugin's view files, built by Singular ----------

type ScreenComp = React.ComponentType<{ input?: any }>
/** A plugin's tools, as the chat's screen loads got them: a screen in a chat offers them as its app tools. */
export type ScreenToolList = { name: string; does: string; about: string; input?: any }[]
const toolLists = new Map<string, ScreenToolList>()
export const toolsOf = (plugin: string) => toolLists.get(plugin)
export const keepTools = (plugin: string, tools?: ScreenToolList) => void (Array.isArray(tools) && toolLists.set(plugin, tools))
const screens = new Map<string, { comp?: ScreenComp; error?: string; asking?: boolean; waiters: ((v: { comp?: ScreenComp; error?: string }) => void)[] }>()
const slot = (key: string) => {
  let s = screens.get(key)
  if (!s) screens.set(key, (s = { waiters: [] }))
  return s
}

export function registerScreens(modules: Record<string, unknown>) {
  const g = globalThis as any
  g.__singular = {
    modules,
    /** A screen's plugin's words, sent ahead of its code. */
    messages: setPluginMessages,
    define(key: string, comp: ScreenComp) {
      const s = slot(key)
      s.comp = typeof comp === "function" ? comp : undefined
      s.error = s.comp ? undefined : "Its file has no default export: write export default function Screen() { … }"
      for (const w of s.waiters.splice(0)) w({ comp: s.comp, error: s.error })
    },
    fail(key: string, error: string) {
      const s = slot(key)
      s.comp = undefined
      s.error = error
      for (const w of s.waiters.splice(0)) w({ error })
    },
  }
}

let cssLoaded = false
const inject = (code: string) => {
  const el = document.createElement("script")
  el.textContent = code
  document.head.appendChild(el)
  el.remove()
}
const style = (css: string, id: string) => {
  let el = document.getElementById(id) as HTMLStyleElement | null
  if (!el) {
    el = document.createElement("style")
    el.id = id
    document.head.appendChild(el)
  }
  el.textContent = css
}

/** In a chat, a plugin's own stylesheet: every plugin's screens keep theirs, so a screen kept from before still has it. */
const chatStyle = (plugin: string, css: string) => style(css, `singular-screens-${plugin}`)

/**
 * In a chat, a screen already here (its code ran, its words came with it): drawn at once, with no trip through the
 * chat app. Each trip there goes across the internet and back, so a screen's code is loaded once per page.
 */
export function screenNow(plugin: string, view: string): ScreenComp | undefined {
  if (!inChat) return undefined
  const s = screens.get(`${plugin}/${view}`)
  return s?.comp && pluginMessages(plugin) ? s.comp : undefined
}

/** In a chat: one screen through the chat app, with its plugin's words and styles; its code then runs. */
function fetchScreen(plugin: string, view: string) {
  const key = `${plugin}/${view}`
  const s = slot(key)
  if (s.asking) return
  s.asking = true
  bridge
    .callTool("screen", { view: `${plugin}.${view}` })
    .then((r) => {
      const out = r.structuredContent ?? {}
      if (r.isError || !out.code) return (globalThis as any).__singular.fail(key, out.message ?? "It could not be loaded.")
      keepTools(plugin, out.tools)
      setPluginMessages(plugin, out.messages ?? {})
      chatStyle(plugin, out.css ?? "")
      inject(out.code)
    })
    .catch((e) => (globalThis as any).__singular.fail(key, String(e?.message ?? e)))
    .finally(() => (s.asking = false))
}

/**
 * In a chat, once a screen shows bigger (with its plugin's tabs): the code of the plugin's other screens, in one trip,
 * so a move to one of them draws at once. Once per plugin; a screen whose code does not come is loaded on its own.
 */
const ahead = new Set<string>()
export function loadAhead(plugin: string, view: string) {
  if (!inChat || ahead.has(plugin)) return
  ahead.add(plugin)
  bridge
    .callTool("screen", { view: `${plugin}.${view}`, others: true })
    .then((r) => {
      const out = r.structuredContent ?? {}
      if (r.isError || !Array.isArray(out.screens)) return
      for (const x of out.screens as { view: string; code: string }[]) {
        const s = slot(`${plugin}/${x.view}`)
        if (s.comp || s.asking || typeof x.code !== "string") continue
        inject(x.code)
      }
    })
    .catch(() => ahead.delete(plugin))
}

/** Load one screen: its code runs and hands its component over. In the browser, loaded fresh each time, so a saved file shows. */
export function loadScreen(plugin: string, view: string, given?: { code: string; css: string; messages?: Record<string, Record<string, string>> }): Promise<{ comp?: ScreenComp; error?: string }> {
  const key = `${plugin}/${view}`
  const s = slot(key)
  if (!given) {
    const now = screenNow(plugin, view)
    if (now) return Promise.resolve({ comp: now })
  }
  const done = new Promise<{ comp?: ScreenComp; error?: string }>((r) => s.waiters.push(r))
  if (given) {
    if (given.messages) setPluginMessages(plugin, given.messages)
    if (inChat) chatStyle(plugin, given.css)
    else style(given.css, "singular-screens")
    inject(given.code)
    return done
  }
  if (inChat) {
    fetchScreen(plugin, view)
    return done
  }
  const site = /^(public|users):(.+)$/.exec(view)
  const page = site ? `${site[1]}/${plugin}/${site[2]!.split("/").map(encodeURIComponent).join("/")}` : undefined
  if (!cssLoaded) {
    cssLoaded = true
    const l = document.createElement("link")
    l.rel = "stylesheet"
    l.href = page ? `/_ui/public/${plugin}.css?t=${Date.now()}` : `/_ui/screens.css?t=${Date.now()}`
    document.head.appendChild(l)
  }
  const el = document.createElement("script")
  el.src = page ? `/_ui/${page}.js?t=${Date.now()}` : `/_ui/screen/${plugin}/${view}.js?t=${Date.now()}`
  el.onerror = () => (globalThis as any).__singular.fail(key, "It could not be loaded.")
  document.head.appendChild(el)
  el.onload = () => el.remove()
  return done
}
