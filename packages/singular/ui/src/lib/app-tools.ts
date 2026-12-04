// The tools the page offers in a chat (MCP Apps' app tools): those of the screen it shows (worked out in
// screen-tools.ts) and those a screen adds itself (the kit's useAppTool). Two ways in, one list:
// - the chat app asks the page (tools/list, tools/call) and offers them to its agent, and is told when they change;
// - Singular's own connection: the page tells Singular what it shows and offers (opened) and picks up an agent's calls
//   to tools.screen.<name> from execute (next), so an agent that sees only search, execute and show reaches them too.
// Either way a tool runs here, as the person, through call: every guard, and a send, spend or delete waits for a yes.
import * as bridge from "./bridge"
import { changed, inChat } from "./api"
import { type AppTool, MAX_TOOLS, okName } from "./screen-tools"

export type Run = (args: any) => Promise<unknown>
type Entry = { def: AppTool; run: Run; own: boolean }

const groups = new Map<string, Entry[]>()
let shown: { title: string; plugin?: string; view?: string } = { title: "Singular" }
/** This page's own name with Singular, for as long as it is open. */
const ID = (() => {
  const b = new Uint8Array(12)
  crypto.getRandomValues(b)
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")
})()

/** Every tool the page offers now: a later group's tool of the same name wins. */
export function list(): Entry[] {
  const byName = new Map<string, Entry>()
  for (const es of groups.values()) for (const e of es) byName.set(e.def.name, e)
  return [...byName.values()].slice(0, MAX_TOOLS)
}

/** Set (or, with none, take away) one group of tools: a screen's own, or one useAppTool's. */
export function setTools(owner: string, entries: Entry[] | undefined) {
  if (entries?.length) groups.set(owner, entries.filter((e) => okName(e.def.name)))
  else if (!groups.delete(owner)) return
  announce()
}

/** What the page shows now, for the agent's search. */
export function setShown(s: { title: string; plugin?: string; view?: string }) {
  shown = s
  announce()
}

export const entry = (def: AppTool, run: Run, own = false): Entry => ({ def, run, own })

const toResult = (value: unknown, isError = false): bridge.ToolResult => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2)
  return { content: [{ type: "text", text: text ?? "null" }], ...(value && typeof value === "object" && !Array.isArray(value) ? { structuredContent: value } : {}), isError }
}

/** Run one of the page's tools by name, and the screens read again. */
export async function run(name: string, args: unknown): Promise<unknown> {
  const e = list().find((x) => x.def.name === name)
  if (!e) throw Object.assign(new Error(`This screen offers no tool "${name}" now. It offers: ${list().map((x) => x.def.name).join(", ") || "none"}.`), { code: -32602 })
  try {
    return await e.run(args ?? {})
  } finally {
    changed()
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
/** The tools changed: tell the chat app, and Singular, once things settle. */
function announce() {
  if (!inChat) return
  clearTimeout(timer)
  timer = setTimeout(() => {
    bridge.toolsChanged()
    void tellSingular()
  }, 60)
}

let polling = false
let known = true
/** Singular hears what the page shows, and its own tools (the screen's plugin tools it already has as tools). */
async function tellSingular() {
  if (!bridge.isConnected() || !bridge.capabilities().serverTools) return
  const own = list()
    .filter((e) => e.own)
    .map((e) => ({ name: e.def.name, title: e.def.title, description: e.def.description, inputSchema: e.def.inputSchema }))
  try {
    await bridge.callTool("opened", { id: ID, ...shown, tools: own })
    known = true
    startPolling()
  } catch {}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const visible = () =>
  document.visibilityState === "visible"
    ? Promise.resolve()
    : new Promise<void>((r) => {
        const go = () => document.visibilityState === "visible" && (document.removeEventListener("visibilitychange", go), r())
        document.addEventListener("visibilitychange", go)
      })

/**
 * Ask Singular, again and again while the page is in sight, what to do next: an agent's calls to this screen's tools
 * (run here, answered on the next ask) and whether something the screens show changed (they read again).
 */
function startPolling() {
  if (polling) return
  polling = true
  void (async () => {
    let replies: unknown[] = []
    let fails = 0
    while (polling) {
      await visible()
      if (!known) await tellSingular()
      let r: bridge.ToolResult
      try {
        r = await bridge.callTool("next", { id: ID, replies, wait: 20_000 })
        replies = []
      } catch {
        // The chat app does not pass the page's calls on, or the line is down: try a few times, slower, then stop.
        if (++fails >= 5) return void (polling = false)
        await sleep(2000 * fails)
        continue
      }
      const out = r.structuredContent ?? {}
      if (r.isError) {
        if (++fails >= 5) return void (polling = false)
        await sleep(2000 * fails)
        continue
      }
      fails = 0
      if (out.known === false) known = false
      if (out.changed) changed()
      for (const c of Array.isArray(out.calls) ? out.calls : []) {
        try {
          replies.push({ call: c.call, ok: true, value: await run(String(c.name), c.arguments) })
        } catch (e: any) {
          replies.push({ call: c.call, ok: false, message: String(e?.message ?? e) })
        }
      }
    }
  })()
}

/** The page closes: Singular stops offering its tools at once. */
export function closing() {
  polling = false
  if (bridge.isConnected() && bridge.capabilities().serverTools) void bridge.callTool("opened", { id: ID, closed: true }).catch(() => {})
}

/** Answer the chat app: the tools (tools/list), and running one (tools/call). Before connect. */
export function serve() {
  bridge.answer("tools/list", async () => ({
    tools: list().map((e) => ({ name: e.def.name, ...(e.def.title ? { title: e.def.title } : {}), description: e.def.description, inputSchema: e.def.inputSchema, ...(e.def.annotations ? { annotations: e.def.annotations } : {}) })),
  }))
  bridge.answer("tools/call", async (p) => {
    try {
      return toResult(await run(String(p?.name ?? ""), p?.arguments))
    } catch (e: any) {
      if (e?.code === -32602) throw e
      return toResult(`${e?.code && typeof e.code === "string" ? `${e.code}: ` : ""}${e?.message ?? e}`, true)
    }
  })
  bridge.on("ui/resource-teardown", closing)
  window.addEventListener("pagehide", closing)
}
