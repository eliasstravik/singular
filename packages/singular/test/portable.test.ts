import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { readManifest } from "../src/manifest.ts"
import { buildServer } from "../base/ui/compile.ts"
import { audit } from "../src/audit.ts"
import { startReal } from "../src/dev.ts"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { newPortablePlugin } from "../src/plugin-new.ts"
import { runPortable } from "../src/portable.ts"
import { PORTABLE } from "../src/portable-limits.ts"
import { snapshot } from "../src/runtime.ts"
import { Browser, codeFor, manifest, repo, rm, write } from "./helpers.ts"

const noHosts = async () => { throw new Error("Unlisted operation.") }

test("portable guest has fresh globals, no host APIs, finite memory, stack, messages and wall time", async () => {
  const prior = process.env.SINGULAR_SYNTHETIC_PROOF
  process.env.SINGULAR_SYNTHETIC_PROOF = "fixture-only"
  try {
    const source = `() => [++globalThis.counter || (globalThis.counter=1), typeof process, typeof fetch, typeof require, typeof WebSocket, typeof Deno, typeof Bun, typeof XMLHttpRequest]`
    const expected = [1, ...Array(7).fill("undefined")]
    assert.deepEqual(await runPortable(source, {}, noHosts), expected)
    assert.deepEqual(await runPortable(source, {}, noHosts), expected)
    await assert.rejects(runPortable('async () => import("node:fs")', {}, noHosts))
    await assert.rejects(runPortable('() => { const a=[]; for (;;) a.push(new Uint8Array(1024*1024)) }', null, noHosts))
    await assert.rejects(runPortable('() => { function deep() { return 1 + deep() }; return deep() }', null, noHosts))
    await assert.rejects(runPortable('() => { for (;;) {} }', null, noHosts), /deadline|too long|stopped/i)
    await assert.rejects(runPortable('() => "a".repeat(90000)', {}, noHosts), /too large/)
    await assert.rejects(runPortable("() => 1", "x".repeat(PORTABLE.value), noHosts), /too large/)
    assert.equal(await runPortable("() => 42", null, noHosts), 42)
  } finally {
    if (prior === undefined) delete process.env.SINGULAR_SYNTHETIC_PROOF
    else process.env.SINGULAR_SYNTHETIC_PROOF = prior
  }
})

test("stalled operations stay charged after the deadline, capacity recovers and worker death fails closed", async () => {
  const { promise: wait, resolve: release } = Promise.withResolvers<void>()
  let started = 0
  const work = async () => { started++; await wait; return 7 }
  const guest = '(_i, call) => call("test", 0)'
  const inFlight = Array.from({ length: PORTABLE.children }, () => runPortable(guest, {}, work))
  const finished = Promise.allSettled(inFlight)
  try {
    await assert.rejects(runPortable(guest, {}, work), /busy/)
    assert.ok((await finished).every((r) => r.status === "rejected"))
    assert.equal(started, PORTABLE.pending)
    await new Promise((r) => setTimeout(r, 100))
    await assert.rejects(runPortable(guest, {}, work), /operation refused/)
    assert.equal(started, PORTABLE.pending)
  } finally { release() }
  assert.equal(await runPortable(guest, {}, async () => 10), 10)
  const { promise, resolve } = Promise.withResolvers<void>()
  const killed = runPortable(guest, {}, async () => {
    const children = fs.readFileSync(`/proc/self/task/${process.pid}/children`, "utf8").trim().split(/\s+/)
    const pid = children.map(Number).find((p) => {
      try { return fs.readFileSync(`/proc/${p}/cmdline`, "utf8").includes("/portable-worker.ts") } catch { return false }
    })
    assert.ok(pid)
    process.kill(pid, "SIGKILL")
    await promise
  })
  try { await assert.rejects(killed, /stopped|disconnected|supervise/) } finally { resolve() }
  assert.equal(await runPortable("() => 3", null, noHosts), 3)
})

test("activation rejects an oversized manifest, linked dependencies and page imports outside the plugin", async () => {
  const root = repo({})
  const dir = path.join(root, "app", "sample")
  try {
    write(root, "app/sample", { "plugin.json": " ".repeat(65537) })
    assert.throws(() => readManifest(dir), /64 KiB/)
    write(root, "", { "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/sample": { resolved: "sample", link: true } } }) })
    assert.throws(() => snapshot(dir, root, "application-v1", undefined, true), /Pack local folders/)
    write(root, "app", { "shared-label.json": '"Label"', "sample/public/index.tsx": 'import label from "../../shared-label.json"; export default () => <p>{label}</p>' })
    await assert.rejects(buildServer("sample", dir, "public", "index"), /inside its plugin/)
  } finally { rm(root) }
})

test("the reviewed application sees pinned files from its installed dependencies", () => {
  const root = repo({})
  const plugin = path.join(root, "app", "sample")
  let home: string | undefined
  try {
    write(root, "app/sample", { "plugin.json": manifest("sample", { runtime: "application-v1" }) })
    write(root, "node_modules/label", { "package.json": '{"name":"label","version":"1.0.0"}', "index.js": 'module.exports = "original"', "test/data/node_modules/sample.js": "module.exports = 14" })
    write(root, "", { "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: {} }) })
    assert.throws(() => snapshot(plugin, root, "application-v1", undefined, true), /Unpinned/)
    write(root, "", { "package-lock.json": JSON.stringify({ lockfileVersion: 3, packages: { "node_modules/label": { version: "1.0.0", integrity: "sha512-test-fixture" } } }) })
    const pin = snapshot(plugin, root, "application-v1", undefined, true).revision
    // A tool's cache under node_modules is neither pinned nor a reason to refuse.
    write(root, "node_modules/.cache/jiti", { "cached.mjs": "export default 1" })
    assert.equal(snapshot(plugin, root, "application-v1", undefined, true).revision, pin)
    const active = snapshot(plugin, root, "application-v1", pin)
    home = active.home
    write(root, "node_modules/label", { "index.js": 'module.exports = "later edit"' })
    assert.match(fs.readFileSync(path.join(home, "node_modules/label/index.js"), "utf8"), /original/)
    assert.throws(() => snapshot(plugin, root, "application-v1", pin), /reviewed pin/)
  } finally { if (home) rm(home); rm(root) }
})

test("real form, caller scopes, independent stores, application pin and durable restart", async () => {
  const root = repo({}, { people: true, users: true, extra: ["base:activity"] })
  const dataDir = path.join(root, ".singular")
  const cfg = path.join(root, "singular.json")
  write(root, "app/website", {
    "plugin.json": manifest("website", { runtime: "application-v1", main: "index.mjs", places: { public: true } }),
    "public/index.tsx": 'export async function load() { return { text: "Pinned page data" } }; export default function Page({data}) { return <article>{data.text}</article> }',
    "public/_layout.tsx": 'export default function Layout({children}) { return <section><header>Reviewed layout</header>{children}</section> }',
    "index.mjs": 'export default { start(ctx) { ctx.route("/hello", (_req, res) => { res.end("Hello from the reviewed app"); return true }) } }',
  })
  fs.writeFileSync(path.join(root, "package-lock.json"), '{"lockfileVersion":3}')
  const pin = snapshot(path.join(root, "app/website"), root, "application-v1", undefined, true).revision
  newPortablePlugin(root, "feedback")
  newPortablePlugin(root, "inbox-notes")
  const config = JSON.parse(fs.readFileSync(cfg, "utf8"))
  config.plugins.push("./app/website")
  config.runtimes = { "./app/website": pin, "./plugins/feedback": "portable-v1" }
  fs.writeFileSync(cfg, JSON.stringify(config))
  write(root, "plugins/feedback/portable", {
    "attempt.json": JSON.stringify({ does: "View", about: "Test a named operation.", fields: { op: "string", args: "string" }, grants: ["records.team"] }),
    "reviewed.json": JSON.stringify({ does: "Edit", asks: true, about: "Save a note after the agent gets approval.", fields: { text: "string" }, grants: ["records.append"] }),
    "reviewed.js": '(input, call) => call("records.append", input.text)',
    "attempt.js": '(input, call) => call(input.op, input.args)',
  })
  let server: Awaited<ReturnType<typeof startReal>> | undefined
  try {
    const start = () => startReal(root, { dataDir, port: 0, log: () => {} })
    server = await start()
    const { loader, address } = server
    assert.deepEqual(loader.plugins().filter((p) => p.state !== "running").map((p) => p.problem), [])
    assert.equal(await (await fetch(address + "/hello")).text(), "Hello from the reviewed app")
    assert.equal((await fetch(address + "/_singular/ready")).status, 200)
    const browser = new Browser(address)
    const people = loader.need("people")
    const { link } = await people.ownerLink()
    await browser.go(link, { email: "owner@fixture.example", password: "synthetic example passphrase" })
    const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await browser.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    assert.equal((await browser.go("/sign-in/setup", { code: codeAt(key, stepNow()) })).location, "/")
    const [owner] = await people.admins()
    await loader.call("members.share_general", { plugin: "website", general: "link" }, owner)
    const page = await fetch(address + "/p/website", { headers: { accept: "text/html" } })
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /<header>Reviewed layout<\/header>/)
    assert.match(html, /<article>Pinned page data<\/article>/)
    const publicCall = async (tool: string, input: unknown, customer?: Browser) => (await fetch(address + "/_site/call", {
      method: "POST", headers: { origin: address, "content-type": "application/json", "x-singular": "1", cookie: [...(customer?.jar ?? [])].map(([k, v]) => k + "=" + v).join("; ") },
      body: JSON.stringify({ plugin: "feedback", tool, input, person: owner, via: "person", approved: true }),
    })).json()
    assert.equal((await publicCall("submit", { text: "closed" })).ok, false)
    await loader.call("members.share_general", { plugin: "feedback", general: "link" }, owner)
    const form = await fetch(address + "/p/feedback", { headers: { accept: "text/html" } })
    assert.equal(form.status, 200)
    assert.match(await form.text(), /Your note/)
    assert.equal((await publicCall("submit", { text: "forged", person: owner })).error, "bad_input")
    const saved = await publicCall("submit", { text: "synthetic note" })
    assert.equal(saved.ok, true, JSON.stringify(saved))
    assert.equal((await publicCall("list", {})).ok, false)
    const customer = new Browser(address)
    const email = "customer@fixture.example"
    await customer.go("/account/sign-in", { email, next: "/p/feedback" })
    await customer.go("/account/sign-in/code", { email, code: await codeFor(loader.need("mail")!, email), next: "/p/feedback" })
    await customer.go("/account/welcome", { name: "Fixture customer", terms: "yes", next: "/p/feedback" })
    assert.equal((await publicCall("submit", { text: "Signed in note" }, customer)).ok, true)
    assert.equal((await publicCall("list", {}, customer)).ok, false)
    const rows = await loader.call("feedback.list", {}, owner) as any[]
    assert.match(rows[0].author, /^u_/)
    assert.equal(rows[1].author, "outside")
    assert.deepEqual(await loader.call("inbox-notes.list", {}, owner), [])
    for (const op of ["inbox-notes.list", "db.query", "fetch", "constructor", "vault", "records.append"]) await assert.rejects(loader.call("feedback.attempt", { op, args: "fixture" }, owner))
    await assert.rejects(loader.call("feedback.list", {}, { id: "guest", name: "Guest", role: "Guest" }))
    const modes = (await audit(loader)).plugins
    assert.equal(modes.find((p) => p.name === "feedback")?.runtime, "portable-v1")
    assert.equal(modes.find((p) => p.name === "website")?.revision, pin)
    const rpc = await loader.need("connection").rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code: 'tools.feedback.reviewed({text:"approved note"})' } } }, owner)
    const waiting = rpc.result.structuredContent.result
    assert.equal(waiting.waitingForApproval, true)
    assert.deepEqual(await loader.call("feedback.list", {}, owner), rows)
    await loader.need("approvals").answerOnMachine(waiting.id, true)
    const approved = await loader.call("feedback.list", {}, owner) as any[]
    assert.equal(approved[0].text, "approved note")
    assert.equal(approved[0].author, owner.id)
    const activity = await loader.call("activity.list", {}, owner) as any
    assert.ok(activity.lines.some((line: any) => line.detail.includes("feedback") && line.detail.includes("approved by") && line.ok))
    await server.stop()
    server = await start()
    assert.deepEqual(await server.loader.call("feedback.list", {}, owner), approved)
    await server.stop()
    server = undefined
    write(root, "app/website/tools", { "broken.mjs": "export default {}" })
    config.runtimes["./app/website"] = snapshot(path.join(root, "app/website"), root, "application-v1", undefined, true).revision
    fs.writeFileSync(cfg, JSON.stringify(config))
    server = await start()
    assert.equal(server.loader.plugin("website")?.state, "failed")
    assert.notEqual(await (await fetch(server.address + "/hello", { redirect: "manual" })).text(), "Hello from the reviewed app")
    await server.stop()
    server = undefined
    fs.appendFileSync(path.join(root, "app/website/index.mjs"), "\n// new revision")
    write(root, "plugins/feedback", { "plugin.json": manifest("feedback", { runtime: "node-v1" }) })
    server = await start()
    assert.match(server.loader.plugin("app/website")?.problem ?? server.loader.plugins().find((p) => p.problem?.includes("pin"))?.problem ?? "", /pin/)
    assert.equal((await fetch(server.address + "/_singular/ready")).status, 503)
    assert.equal(server.loader.plugin("feedback")?.state, "failed")
    assert.notEqual(await (await fetch(server.address + "/hello", { redirect: "manual" })).text(), "Hello from the reviewed app")
  } finally {
    await server?.stop()
    rm(root)
  }
})
