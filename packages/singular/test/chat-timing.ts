// How long a tab switch takes in a chat's page, in the stand-in chat app (test/chat-host.ts) with a set wait on each
// call the page makes: node --import ./src/register.js test/chat-timing.ts [wait ms] [screenshots folder]
import fs from "node:fs"
import path from "node:path"
import { Loader } from "../src/loader.ts"
import { chatHost, plannerRepo, tabTimes } from "./chat-host.ts"
import { rm } from "./helpers.ts"

const wait = Number(process.argv[2] ?? 600)
const shots = process.argv[3]
const root = plannerRepo()
const loader = new Loader(root, { mode: "dev", log: () => {} })
await loader.start()
const host = await chatHost(loader, wait)
const { chromium } = await import("playwright-core")
const browser = await chromium.launch({ args: ["--no-sandbox", "--no-proxy-server"] })
try {
  const page = await browser.newPage({ viewport: { width: 1140, height: 860 } })
  const r = await tabTimes(page, host.url)
  console.log(JSON.stringify({ wait, ...r }, null, 1))
  if (shots) {
    // A tab switch caught just after the click, and once it settled.
    fs.mkdirSync(shots, { recursive: true })
    const p2 = await browser.newPage({ viewport: { width: 1140, height: 860 } })
    await p2.goto(host.url)
    await p2.waitForFunction(() => (window as any).__ready === true)
    await p2.evaluate(() => (window as any).show("planner"))
    const view = p2.frameLocator("#v")
    await view.locator('[data-heading="calendar"]').waitFor()
    await view.locator("li").first().waitFor()
    await p2.locator("#v").screenshot({ path: path.join(shots, "inline.png") })
    await view.getByRole("button", { name: "Expand" }).click()
    await view.locator('[data-tab="posted"]').first().waitFor()
    await p2.waitForTimeout(2500)
    await view.locator('[data-tab="posted"]').first().click()
    await p2.waitForTimeout(wait + 250)
    await p2.screenshot({ path: path.join(shots, "switching.png") })
    await view.locator('[data-heading="posted"]', { hasText: "Posted lately" }).waitFor({ timeout: 30000 })
    await p2.waitForTimeout(300)
    await p2.screenshot({ path: path.join(shots, "settled.png") })
  }
} finally {
  await browser.close()
  await host.close()
  await loader.stop()
  rm(root)
}
