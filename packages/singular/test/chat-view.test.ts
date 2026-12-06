// A plugin's screen in a chat's page: its words come with its code (never a message's id on screen), a move between
// its tabs needs no trip through the chat app once it shows bigger, and the browser's screens get their words first.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { serve } from "../src/dev.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { chatHost, plannerRepo, tabTimes } from "./chat-host.ts"
import { rm } from "./helpers.ts"

function chrome(): { executablePath?: string } | undefined {
  const own = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.HOME ?? "", ".cache", "ms-playwright")
  if (fs.existsSync(own) && fs.readdirSync(own).some((d) => d.startsWith("chromium_headless_shell-"))) return {}
  for (const p of [process.env.SINGULAR_TEST_CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]) if (p && fs.existsSync(p)) return { executablePath: p }
  return undefined
}

async function planner() {
  const root = plannerRepo()
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  const c = loader.need<any>("connection")
  let id = 0
  const tool = async (name: string, args: unknown) => (await c.rpc({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }, DEV_OWNER, { apps: true })).result
  return { root, loader, tool, stop: async () => (await loader.stop(), rm(root)) }
}

test("a screen comes with its plugin's words and its other screens; the others come in one trip", async () => {
  const s = await planner()
  try {
    const shown = await s.tool("show", { view: "planner" })
    const screen = shown._meta.singular.screen
    assert.equal(screen.messages.en["planner.nav.ideas"], "Ideas")
    assert.deepEqual([...screen.views].sort(), ["calendar", "ideas", "posted"])

    const one = (await s.tool("screen", { view: "planner.ideas" })).structuredContent
    assert.equal(one.view, "ideas")
    assert.equal(one.messages.en["planner.posted.title"], "Posted lately")

    const others = (await s.tool("screen", { view: "planner.ideas", others: true })).structuredContent
    assert.deepEqual(others.screens.map((x: any) => x.view).sort(), ["calendar", "posted"])
    for (const x of others.screens) assert.match(x.code, new RegExp(`__singular\\.define\\("planner/${x.view}"`))
  } finally {
    await s.stop()
  }
})

test("in the browser, a screen's script hands over its plugin's words before its code", async () => {
  const s = await planner()
  const server = await serve(s.loader, 4791)
  try {
    const res = await fetch(`${server.address}/_ui/screen/planner/posted.js`, { headers: { "x-singular": "1" } })
    const js = await res.text()
    const first = js.split("\n")[0]!
    assert.match(first, /^globalThis\.__singular\.messages\?\.\("planner", \{/)
    assert.match(first, /"planner\.posted\.title":"Posted lately"/)
    assert.ok(js.indexOf("__singular.messages") < js.indexOf('__singular.define("planner/posted"'))
  } finally {
    await server.close?.()
    await s.stop()
  }
})

test("in a chat's page: never a message's id on screen, and a tab drawn at once with no trip through the chat app", { skip: chrome() ? false : "no Chrome on this machine (set SINGULAR_TEST_CHROME)" }, async () => {
  const s = await planner()
  // Each call through the stand-in chat app takes 300 ms, as a trip across the internet would.
  const host = await chatHost(s.loader, 300)
  const { chromium } = await import("playwright-core")
  const browser = await chromium.launch({ ...chrome(), args: ["--no-sandbox", "--no-proxy-server"] })
  try {
    const page = await browser.newPage({ viewport: { width: 1140, height: 860 } })
    const r = await tabTimes(page, host.url)
    assert.deepEqual(r.keys, [], "a message's id showed in place of its words")
    for (const step of r.steps.slice(2)) {
      // Its words and code were here already: no screen and no words asked for (every call is logged, so this is the
      // proof of no trip), and drawn at once. A few ms here, but a busy CI machine once took 583 ms: the bound only
      // catches a tab that hangs.
      assert.deepEqual(step.calls.filter((c) => c.startsWith("screen") || c.includes("ui.messages")), [], `${step.step} asked again: ${step.calls.join(", ")}`)
      assert.ok(step.ms < 2000, `${step.step} took ${step.ms} ms`)
    }
  } finally {
    await browser.close()
    await host.close()
    await s.stop()
  }
})
