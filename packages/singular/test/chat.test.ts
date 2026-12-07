// Singular's screens in a chat, as an MCP App: show answers with the one ui:// page and, for that page only, what to
// draw: a plugin's screen or one of the frame's own pages (Plugins, a Settings section). The page's own
// clicks come back through the connection as the person; nothing waits for a yes.
import assert from "node:assert/strict"
import { test } from "node:test"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { manifest, notesWithDelete, repo, rm, VIEW } from "./helpers.ts"

async function start() {
  const root = repo({ notes: notesWithDelete() }, { people: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  loader.address = "http://127.0.0.1:4999"
  const c = loader.need("connection")
  let id = 0
  const rpc = async (method: string, params: unknown = {}, apps = true) => (await c.rpc({ jsonrpc: "2.0", id: ++id, method, params }, DEV_OWNER, { apps })) as any
  const tool = async (name: string, args: unknown) => (await rpc("tools/call", { name, arguments: args })).result
  return { loader, rpc, tool, stop: async () => (await loader.stop(), rm(root)) }
}

test("the chat's page is one MCP App resource, and show and call name it", async () => {
  const s = await start()
  try {
    const tools = (await s.rpc("tools/list")).result.tools
    for (const n of ["show", "call"]) assert.match(tools.find((t: any) => t.name === n)._meta.ui.resourceUri, /^ui:\/\/singular\/app\/[0-9a-f]{12}$/)
    // The page's own tools are for the page, not the agent.
    assert.equal(tools.find((t: any) => t.name === "answer"), undefined, "no approvals to answer")
    for (const n of ["screen"]) assert.deepEqual(tools.find((t: any) => t.name === n)._meta.ui.visibility, ["app"])
    // An agent app that does not show MCP Apps (a coding agent) sees only the three.
    assert.deepEqual((await s.rpc("tools/list", {}, false)).result.tools.map((t: any) => t.name), ["search", "execute", "show"])
    const listed = (await s.rpc("resources/list")).result.resources
    assert.match(listed[0].uri, /^ui:\/\/singular\/app\/[0-9a-f]{12}$/)
    const read = (await s.rpc("resources/read", { uri: listed[0].uri })).result.contents[0]
    assert.equal(read.mimeType, "text/html;profile=mcp-app")
    assert.match(read.text, /^<!doctype html>/i)
    assert.match(read.text, /"surface":"chat"/)
    assert.doesNotMatch(read.text, /src="\/_ui\//, "everything inline: the chat shows it with no way back to this address")
  } finally {
    await s.stop()
  }
})

test("show puts Plugins and Members in the chat, and a wrong name lists what can be shown", async () => {
  const s = await start()
  try {
    for (const [name, path, title] of [
      ["plugins", "/plugins", "Plugins"],
      ["members", "/settings/members", "Members"],
      ["settings.members", "/settings/members", "Members"],
      ["settings", "/settings/you", "Settings"],
    ]) {
      const r = await s.tool("show", { view: name })
      assert.equal(r.isError, false, name)
      assert.deepEqual(r._meta.singular.page, { name: name.replace("settings.", ""), title, path })
      assert.equal(r.structuredContent.link, `http://127.0.0.1:4999${path}`)
      assert.equal(r.structuredContent.path, path, "a chat app that passes on only the structured answer can still draw it")
    }
    const screen = await s.tool("show", { view: "notes" })
    assert.equal(screen._meta.singular.screen.plugin, "notes")
    assert.match(screen._meta.singular.screen.code, /\S/)
    assert.equal(screen.structuredContent.link, "http://127.0.0.1:4999/notes")
    const wrong = await s.tool("show", { view: "jokes" })
    assert.equal(wrong.isError, true)
    assert.match(wrong.content[0].text, /There is nothing called "jokes" to show\. You can show: plugins, settings, members, .*notes/)
  } finally {
    await s.stop()
  }
})

test("a delete through the chat runs at once, and there is no Approvals page to show", async () => {
  const s = await start()
  try {
    await s.tool("execute", { code: 'tools.notes.add({ text: "Hi" })' })
    const done = await s.tool("execute", { code: "tools.notes.clear()" })
    assert.equal(done.isError, false, JSON.stringify(done))
    assert.equal(done.structuredContent.result?.waitingForApproval, undefined)
    assert.deepEqual((await s.tool("execute", { code: "tools.notes.list()" })).structuredContent.result, [])
    assert.equal((await s.tool("show", { view: "approvals" })).isError, true)
  } finally {
    await s.stop()
  }
})

test("show opens a plugin on the same first screen as its page in the web app: its sidebar view, then its app's", async () => {
  const root = repo({
    crm: { "plugin.json": manifest("crm", { places: { sidebar: { view: "dashboard" } } }), "views/companies.tsx": VIEW, "views/dashboard.tsx": VIEW },
    desk: { "plugin.json": manifest("desk", { places: { app: { view: "today" } } }), "views/archive.tsx": VIEW, "views/today.tsx": VIEW },
  }, { people: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  loader.address = "http://127.0.0.1:4999"
  try {
    const c = loader.need("connection")
    const tool = async (args: unknown) => ((await c.rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "show", arguments: args } }, DEV_OWNER)) as any).result
    const crm = await tool({ view: "crm" })
    assert.equal(crm.structuredContent.view, "dashboard")
    assert.equal(crm.structuredContent.link, "http://127.0.0.1:4999/crm")
    assert.equal((await tool({ view: "crm.companies" })).structuredContent.link, "http://127.0.0.1:4999/crm/companies")
    assert.equal((await tool({ view: "desk" })).structuredContent.view, "today")
    // The web app's page for it starts on the same screen.
    assert.deepEqual(((await loader.call("ui.plugin", { plugin: "crm" }, DEV_OWNER)) as any).views, ["dashboard", "companies"])
    assert.match((await tool({ view: "nope" })).content[0].text, /crm, crm\.companies, desk, desk\.archive/)
  } finally {
    await loader.stop()
    rm(root)
  }
})

