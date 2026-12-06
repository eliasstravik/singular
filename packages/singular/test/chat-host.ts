// A stand-in chat app for Singular's page in a chat (an MCP App host): it frames the page, answers its
// ui/initialize, passes its tools/call on to the connection as the dev owner after a set wait (a real chat app sends
// each one across the internet to the connection and back), and logs every call the page makes. Tests and the timing
// script (test/chat-timing.ts) drive it with a real browser.
import http from "node:http"
import type { AddressInfo } from "node:net"
import { DEV_OWNER, type Loader } from "../src/loader.ts"
import { repo } from "./helpers.ts"

/** A plugin with three tabs, its words in messages/en.json, each tab reading its own list. */
export function plannerRepo(): string {
  const tab = (name: string) => `import { Tabs, Words } from "../components/parts"
import { useTool } from "@eliasstravik/singular/kit"
export default function View() {
  const list = useTool<string[]>("planner.list", { tab: "${name}" })
  return <div><Tabs at="${name}" /><h2 data-heading="${name}"><Words id="planner.${name}.title" /></h2>{list.data ? <ul>{list.data.map((x) => <li key={x}>{x}</li>)}</ul> : <p role="status"><Words id="planner.loading" /></p>}</div>
}
`
  return repo(
    {
      planner: {
        "plugin.json": JSON.stringify({ name: "planner", title: "Planner", about: "Plans with tabs." }),
        "tools/list.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "One tab's rows.", input: { type: "object", properties: { tab: { type: "string" } } }, run: async (i: any) => [i.tab + " one", i.tab + " two"] })
`,
        "components/parts.tsx": `import { useNav, usePluginFormat } from "@eliasstravik/singular/kit"
export const Words = ({ id }: { id: string }) => <>{usePluginFormat("planner").t(id)}</>
export function Tabs({ at }: { at: string }) {
  const f = usePluginFormat("planner")
  const { go } = useNav()
  return <nav>{["calendar", "ideas", "posted"].map((t) => <button key={t} data-tab={t} aria-current={t === at ? "page" : undefined} onClick={() => go(t === "calendar" ? "/planner" : "/planner/" + t)}>{f.t("planner.nav." + t)}</button>)}</nav>
}
`,
        "views/calendar.tsx": tab("calendar"),
        "views/ideas.tsx": tab("ideas"),
        "views/posted.tsx": tab("posted"),
        "messages/en.json": JSON.stringify({
          "planner.nav.calendar": "Calendar",
          "planner.nav.ideas": "Ideas",
          "planner.nav.posted": "Posted",
          "planner.loading": "Loading…",
          "planner.calendar.title": "This week",
          "planner.ideas.title": "Ideas to write",
          "planner.posted.title": "Posted lately",
        }),
      },
    },
    { people: true },
  )
}

const HOST = `<!doctype html><meta charset="utf-8"><title>Stand-in chat</title>
<body style="margin:0;font:14px system-ui"><iframe id="v" sandbox="allow-scripts" style="width:720px;height:200px;border:1px solid #ccc"></iframe>
<script>
const frame = document.getElementById("v")
const ctx = { theme: "light", displayMode: "inline", availableDisplayModes: ["inline", "fullscreen"], platform: "web" }
window.__log = []
const post = (m) => frame.contentWindow.postMessage(m, "*")
const rpc = async (method, params) => (await fetch("/rpc", { method: "POST", body: JSON.stringify({ method, params }) })).json()
window.addEventListener("message", async (e) => {
  if (e.source !== frame.contentWindow) return
  const m = e.data
  if (!m || m.jsonrpc !== "2.0") return
  if (m.method === "tools/call") window.__log.push({ at: performance.now(), name: m.params.name, what: m.params.arguments?.tool ?? m.params.arguments?.view ?? "" })
  if (m.method === "ui/initialize") return post({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2026-01-26", hostInfo: { name: "stand-in", version: "1" }, hostCapabilities: { serverTools: {} }, hostContext: ctx } })
  if (m.method === "ui/notifications/initialized") return void (window.__ready = true)
  if (m.method === "ui/notifications/size-changed") return void (ctx.displayMode === "inline" && (frame.style.height = m.params.height + "px"))
  if (m.method === "tools/call") {
    const r = await rpc("tools/call", m.params)
    return post({ jsonrpc: "2.0", id: m.id, ...(r.error ? { error: r.error } : { result: r.result }) })
  }
  if (m.method === "ui/request-display-mode") {
    ctx.displayMode = m.params.mode
    frame.style.height = m.params.mode === "fullscreen" ? "800px" : "200px"
    frame.style.width = m.params.mode === "fullscreen" ? "1100px" : "720px"
    post({ jsonrpc: "2.0", id: m.id, result: { mode: m.params.mode } })
    return post({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: m.params.mode } })
  }
  if (m.id !== undefined) post({ jsonrpc: "2.0", id: m.id, result: {} })
})
window.show = async (view) => {
  const r = await rpc("tools/call", { name: "show", arguments: { view } })
  post({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: r.result })
}
fetch("/page").then((r) => r.text()).then((html) => (frame.srcdoc = html))
</script>`

/** Serve the stand-in chat on 127.0.0.1; each tool call the page makes waits `wait` ms first, like a trip across the internet. */
export async function chatHost(loader: Loader, wait = 0): Promise<{ url: string; close: () => Promise<void> }> {
  const c = loader.need<any>("connection")
  const ui = loader.need<any>("ui")
  let id = 0
  const server = http.createServer(async (req, res) => {
    if (req.url === "/") return void res.writeHead(200, { "content-type": "text/html" }).end(HOST)
    if (req.url === "/page") return void res.writeHead(200, { "content-type": "text/html" }).end(ui.chatPage())
    if (req.url === "/rpc") {
      let body = ""
      for await (const ch of req) body += ch
      const { method, params } = JSON.parse(body)
      // The agent's own show is not the page's: only the page's calls wait.
      if (wait && params?.name !== "show") await new Promise((r) => setTimeout(r, wait))
      const out = await c.rpc({ jsonrpc: "2.0", id: ++id, method, params }, DEV_OWNER, { apps: true })
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out))
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => new Promise((r) => server.close(() => r())) }
}

/**
 * In a real browser: show Planner, Expand, then go Ideas, Posted, Calendar, Ideas. For each step, how long until its
 * heading shows its words, which tool calls the page made, and every raw message key that was ever on screen.
 */
export async function tabTimes(browserPage: import("playwright-core").Page, url: string) {
  await browserPage.goto(url)
  await browserPage.waitForFunction(() => (window as any).__ready === true, null, { timeout: 15000 })
  const view = browserPage.frameLocator("#v")
  const frame = browserPage.frames().find((f) => f !== browserPage.mainFrame())!
  // Every text the page ever shows that looks like a message key (planner.something).
  await frame.evaluate(() => {
    const seen = ((window as any).__keys = new Set<string>())
    const look = (n: Node) => {
      if (n.nodeName === "SCRIPT" || n.nodeName === "STYLE") return
      const t = n.textContent ?? ""
      for (const m of t.matchAll(/planner\.[a-z][\w.]*/g)) seen.add(m[0])
    }
    new MutationObserver((ms) => ms.forEach((m) => (m.type === "characterData" ? look(m.target) : m.addedNodes.forEach(look)))).observe(document, { subtree: true, childList: true, characterData: true })
  })
  const steps: { step: string; ms: number; calls: string[] }[] = []
  const timed = async (step: string, act: () => Promise<unknown>, heading: string, words: string) => {
    const from = await browserPage.evaluate(() => ((window as any).__log as unknown[]).length)
    const t0 = Date.now()
    await act()
    await view.locator(`[data-heading="${heading}"]`, { hasText: words }).waitFor({ timeout: 30000 })
    const ms = Date.now() - t0
    const calls = await browserPage.evaluate((n) => ((window as any).__log as { name: string; what: string }[]).slice(n).map((c) => `${c.name}${c.what ? ` ${c.what}` : ""}`), from)
    steps.push({ step, ms, calls })
  }
  await timed("show", () => browserPage.evaluate(() => (window as any).show("planner")), "calendar", "This week")
  await timed("expand", () => view.getByRole("button", { name: "Expand" }).click(), "calendar", "This week")
  await browserPage.waitForTimeout(1500)
  // A tab: clicked and timed inside the page, until its heading shows its words.
  const tab = async (step: string, words: string) => {
    const from = await browserPage.evaluate(() => ((window as any).__log as unknown[]).length)
    const ms = await frame.evaluate(
      ({ step, words }) =>
        new Promise<number>((done) => {
          const t0 = performance.now()
          const there = () => document.querySelector(`[data-heading="${step}"]`)?.textContent?.includes(words)
          const watch = new MutationObserver(() => there() && (watch.disconnect(), done(performance.now() - t0)))
          watch.observe(document, { subtree: true, childList: true, characterData: true })
          ;(document.querySelector(`[data-tab="${step}"]`) as HTMLElement).click()
        }),
      { step, words },
    )
    const calls = await browserPage.evaluate((n) => ((window as any).__log as { name: string; what: string }[]).slice(n).map((c) => `${c.name}${c.what ? ` ${c.what}` : ""}`), from)
    steps.push({ step, ms: Math.round(ms), calls })
  }
  await tab("ideas", "Ideas to write")
  await tab("posted", "Posted lately")
  await tab("calendar", "This week")
  await tab("ideas", "Ideas to write")
  const keys = await frame.evaluate(() => [...((window as any).__keys as Set<string>)])
  return { steps, keys }
}
