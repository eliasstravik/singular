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

/** A person's answers to a tool's questions, by question key, then field. */
export type Answers = Record<string, Record<string, string>>

async function webCall(tool: string, input?: unknown, answers?: Answers) {
  if (onPublic) return publicCall(tool, input)
  const res = await fetch("/_ui/call", { method: "POST", headers: { "content-type": "application/json", "x-singular": "1", ...(standalone() ? { "x-singular-app": "installed" } : {}) }, body: JSON.stringify({ tool, input, ...(answers ? { answers } : {}) }) })
  if (res.status === 401) {
    window.location.href = `/sign-in?next=${encodeURIComponent(window.location.pathname)}`
    throw new CallError("needs_sign_in", "Sign in again.")
  }
  const r = await res.json()
  if (!r.ok) throw new CallError(r.error, r.message, r.detail)
  return r.result
}

async function chatCall(tool: string, input?: unknown, answers?: Answers) {
  const r = await bridge.callTool("call", { tool, input: input ?? {}, ...(answers ? { answers } : {}) })
  const out = r.structuredContent ?? {}
  if (r.isError || out.ok === false) throw new CallError(out.error ?? "failed", out.message ?? r.content?.[0]?.text ?? "It did not work.", out.detail)
  return out.result
}

// ---------- a tool's question: asked on the page, then the call goes on ----------

/** One field of a tool's question. */
export type QuestionField = { name: string; label: string; kind?: "text" | "choice" | "number"; options?: string[]; required?: boolean }
/** A question a tool asks mid-call (ctx.ask): it shows as a small form on the page, never a pop-up. */
export type Question = { id: number; tool: string; key: string; question: string; fields: QuestionField[]; answer: (values: Record<string, string> | null) => void }

let questions: Question[] = []
let nextQuestion = 1
const hearers = new Set<(q: Question[]) => void>()
const tell = () => {
  for (const fn of hearers) fn(questions)
}
/** Hear the questions that wait for the person's answer, as they come and go. */
export function onQuestions(fn: (q: Question[]) => void) {
  hearers.add(fn)
  fn(questions)
  return () => void hearers.delete(fn)
}
/** Put a tool's question in front of the person: their answer by field, or null when they skip it. */
function askPerson(tool: string, q: { key?: string; question: string; fields?: QuestionField[] }): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    const id = nextQuestion++
    const fields = q.fields?.length ? q.fields : [{ name: "answer", label: q.question, kind: "text" as const, required: true }]
    questions = [...questions, { id, tool, key: q.key ?? q.question, question: q.question, fields, answer: (v) => {
      questions = questions.filter((x) => x.id !== id)
      tell()
      resolve(v)
    } }]
    tell()
  })
}

/**
 * Run a tool as the person. A tool that asks something first (needs_answer) puts its question on the page; once they
 * answer, the call runs again with it, and this answers as if it had run straight away. Skipped: it fails, declined.
 */
export async function call<T = any>(tool: string, input?: unknown): Promise<T> {
  const answers: Answers = {}
  for (let i = 0; ; i++) {
    try {
      const given = Object.keys(answers).length ? answers : undefined
      return await (inChat ? chatCall(tool, input, given) : webCall(tool, input, given))
    } catch (e) {
      const q = e instanceof CallError && e.code === "needs_answer" ? (e.detail as any)?.question : undefined
      if (!q || i >= 10 || onPublic) throw e
      const got = await askPerson(tool, q)
      if (!got) throw new CallError("declined", "Not answered.")
      answers[q.key ?? q.question] = got
    }
  }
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
