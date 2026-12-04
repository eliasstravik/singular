// The chat app's side of an MCP App: JSON-RPC over postMessage with the frame the chat app shows this page in, as the
// MCP Apps standard (io.modelcontextprotocol/ui, 2026-01-26) has it. The page asks the chat app to call Singular's
// tools, to show it bigger, and to put words into the conversation; the chat app asks the page for the tools it
// offers on the screen it shows (its app tools) and calls them. Written small, to the standard's messages, rather than
// with the standard's own kit (which would double the page's size); tried against the standard's reference chat app.

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void }
export type DisplayMode = "inline" | "fullscreen" | "pip"
/** The size the chat app gives the page: fixed (width, height) or at most (maxWidth, maxHeight), in pixels. */
export type Dimensions = { width?: number; height?: number; maxWidth?: number; maxHeight?: number }
export type HostContext = {
  theme?: "light" | "dark"
  displayMode?: DisplayMode
  availableDisplayModes?: DisplayMode[]
  containerDimensions?: Dimensions
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number }
  platform?: "web" | "desktop" | "mobile"
  styles?: { variables?: Record<string, string> }
  [key: string]: unknown
}
export type HostCapabilities = { serverTools?: object; openLinks?: object; message?: object; sandbox?: { csp?: { frameDomains?: string[] } }; [key: string]: unknown }
export type ToolResult = { content?: { type: string; text?: string }[]; structuredContent?: any; isError?: boolean; _meta?: any }
/** What the page offers the chat app: the MCP tool list's shape. */
export type AppToolDef = { name: string; title?: string; description?: string; inputSchema: any; annotations?: Record<string, unknown> }

/** The display modes this page draws: in the conversation, and bigger (full screen, or a side panel beside it). */
export const MODES: DisplayMode[] = ["inline", "fullscreen"]
const VERSION = "2026-01-26"

let next = 1
const pending = new Map<number, Pending>()
const listeners = new Map<string, ((params: any) => void)[]>()
const handlers = new Map<string, (params: any) => Promise<unknown>>()
let ctx: HostContext = {}
let caps: HostCapabilities = {}
let connected = false

function post(msg: unknown) {
  window.parent.postMessage(msg, "*")
}

window.addEventListener("message", async (e) => {
  if (e.source !== window.parent) return
  const m = e.data
  if (!m || m.jsonrpc !== "2.0") return
  if (m.id !== undefined && (m.result !== undefined || m.error !== undefined) && pending.has(m.id)) {
    const p = pending.get(m.id)!
    pending.delete(m.id)
    if (m.error) p.reject(new Error(m.error.message ?? "The chat app said no."))
    else p.resolve(m.result)
    return
  }
  if (!m.method) return
  if (m.method === "ui/notifications/host-context-changed") ctx = { ...ctx, ...(m.params ?? {}) }
  for (const fn of listeners.get(m.method) ?? []) fn(m.params)
  if (m.id === undefined) return
  // A request from the chat app: the page's tools, a ping, or the end of the page (teardown).
  const h = handlers.get(m.method)
  if (!h) {
    if (m.method === "ping" || m.method === "ui/resource-teardown") return post({ jsonrpc: "2.0", id: m.id, result: {} })
    return post({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `This page does not answer "${m.method}".` } })
  }
  try {
    post({ jsonrpc: "2.0", id: m.id, result: (await h(m.params ?? {})) ?? {} })
  } catch (err: any) {
    post({ jsonrpc: "2.0", id: m.id, error: { code: err?.code ?? -32603, message: String(err?.message ?? err) } })
  }
})

export function request<T = any>(method: string, params?: unknown): Promise<T> {
  const id = next++
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    post({ jsonrpc: "2.0", id, method, params })
  })
}

export function notify(method: string, params?: unknown) {
  post({ jsonrpc: "2.0", method, params })
}

export function on(method: string, fn: (params: any) => void) {
  listeners.set(method, [...(listeners.get(method) ?? []), fn])
}

export function off(method: string, fn: (params: any) => void) {
  listeners.set(method, (listeners.get(method) ?? []).filter((x) => x !== fn))
}

/** Answer one of the chat app's requests (tools/list, tools/call). Set before connect. */
export function answer(method: string, fn: (params: any) => Promise<unknown>) {
  handlers.set(method, fn)
}

/** The chat app's context as it stands (its theme, how the page shows, the size it gives). */
export const context = () => ctx
export const capabilities = () => caps
export const isConnected = () => connected

/**
 * Start: say what this page offers (its tools, which change as the screen does, and the display modes it draws), and
 * take the chat app's context and capabilities.
 */
export async function connect(): Promise<HostContext> {
  const r = await request("ui/initialize", { protocolVersion: VERSION, appInfo: { name: "Singular", version: "1" }, appCapabilities: { tools: { listChanged: true }, availableDisplayModes: MODES } })
  ctx = { ...(r?.hostContext ?? {}) }
  caps = r?.hostCapabilities ?? {}
  notify("ui/notifications/initialized", {})
  connected = true
  return ctx
}

export const callTool = (name: string, args: unknown) => request<ToolResult>("tools/call", { name, arguments: args })

/** Whether the chat app shows this page bigger: it says so, or (saying nothing) it is taken to. */
export const canExpand = () => !ctx.availableDisplayModes || ctx.availableDisplayModes.includes("fullscreen")

/**
 * Ask the chat app to show the page another way. Called straight from the click (a chat app may refuse a request
 * that does not follow the person's own click or key); the answer is the mode it shows now.
 */
export const displayMode = (mode: "inline" | "fullscreen"): Promise<{ mode: DisplayMode }> => {
  if (ctx.availableDisplayModes && !ctx.availableDisplayModes.includes(mode)) return Promise.resolve({ mode: ctx.displayMode ?? "inline" })
  return request("ui/request-display-mode", { mode })
    .then((r: any) => {
      const now = (r?.mode ?? mode) as DisplayMode
      ctx = { ...ctx, displayMode: now }
      for (const fn of listeners.get("ui/notifications/host-context-changed") ?? []) fn({ displayMode: now })
      return { mode: now }
    })
    .catch(() => ({ mode: ctx.displayMode ?? "inline" }))
}
export const say = (text: string) => request("ui/message", { role: "user", content: [{ type: "text", text }] })
export const openLink = (url: string) => request("ui/open-link", { url })

/** Tell the chat app the tools this page offers changed (the screen changed). */
export const toolsChanged = () => connected && notify("notifications/tools/list_changed", {})

/**
 * Tell the chat app how tall the page is, each time it changes, measured the MCP Apps SDK's way: the page at its
 * content's height (max-content), not the frame's. Only the height: the page takes whatever width the chat gives it
 * (inline, with no scrollbar of its own), so a width it reported back can never set off a loop of resizes.
 */
export function reportSize() {
  let last = -1
  let queued = false
  const send = () => {
    if (queued) return
    queued = true
    // A timer, not the next frame: a page out of sight gets no frames, and its size must still reach the chat app.
    setTimeout(() => {
      queued = false
      const root = document.documentElement
      const was = root.style.height
      root.style.height = "max-content"
      const h = Math.ceil(root.getBoundingClientRect().height)
      root.style.height = was
      if (h === last) return
      last = h
      notify("ui/notifications/size-changed", { height: h })
    }, 16)
  }
  const watch = new ResizeObserver(send)
  watch.observe(document.documentElement)
  watch.observe(document.body)
  send()
}
