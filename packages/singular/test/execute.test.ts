// Code Mode: an agent sees search, execute and show. search gives each tool as a typed function; execute runs a short
// JavaScript program in a sandbox (QuickJS in WebAssembly: its own engine and memory) that calls the person's tools
// and returns only what is needed. No network, files or modules; time, memory, call and size limits; every tool runs
// at once as the person.
import assert from "node:assert/strict"
import { test } from "node:test"
import { LIMITS, runCode } from "../base/agent/sandbox.ts"
import { signature } from "../base/agent/index.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { manifest, notesWithDelete, repo, rm, VIEW } from "./helpers.ts"

async function start() {
  const root = repo({ notes: notesWithDelete() }, { people: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  loader.address = "http://127.0.0.1:4999"
  const c = loader.need("connection")
  let id = 0
  const rpc = async (method: string, params: unknown = {}, apps = false) => (await c.rpc({ jsonrpc: "2.0", id: ++id, method, params }, DEV_OWNER, { apps })) as any
  const tool = async (name: string, args: unknown) => (await rpc("tools/call", { name, arguments: args })).result
  const run = (code: string) => tool("execute", { code })
  return { loader, rpc, tool, run, stop: async () => (await loader.stop(), rm(root)) }
}

test("an agent sees search, execute and show; search gives each tool as a typed function, and the screens", async () => {
  const s = await start()
  try {
    assert.deepEqual((await s.rpc("tools/list")).result.tools.map((t: any) => t.name), ["search", "execute", "show"])
    assert.deepEqual((await s.rpc("tools/list", {}, true)).result.tools.map((t: any) => t.name), ["search", "execute", "show", "call", "screen", "opened", "next", "embed"], "a chat app that shows MCP Apps gets its page's own tools")
    const found = (await s.tool("search", { words: "note" })).structuredContent
    assert.equal(found.tools.find((t: any) => t.name === "notes.add").use, "tools.notes.add(input: { text: string })")
    assert.equal(found.tools.find((t: any) => t.name === "notes.clear").use, "tools.notes.clear()")
    assert.deepEqual(found.screens, [{ view: "notes", title: "Notes" }])
    assert.match(found.note, /execute: async \(\) => tools\.notes\./)
    // The empty search lists every tool with its whole first sentence, never cut at a colon.
    const all = (await s.tool("search", {})).structuredContent
    const set = all.tools.find((t: any) => t.name === "mail.set")
    if (set) assert.match(set.about, /^Set how mail is sent \(owner and admins\): sender/)
    const invite = all.tools.find((t: any) => t.name === "members.invite")
    if (invite) assert.match(invite.about, /^Invite someone: mailed to them through Mail when a sending service is set up, and the link given to send yourself too\.$/)
    assert.ok(all.tools.every((t: any) => !String(t.about ?? "").endsWith(":")), "no line ends at a colon")
    assert.equal(signature("crm.link", { type: "object", properties: { company_id: { type: ["number", "null"] }, tags: { type: "array", items: { type: "string" } } }, required: ["company_id"] }), "tools.crm.link(input: { company_id: number | null; tags?: string[] })")
    assert.equal(signature("my-crm.x", { type: "object", properties: { a: { type: "string" } } }), 'tools["my-crm"].x(input?: { a?: string })')
  } finally {
    await s.stop()
  }
})

test("execute: one tool is one line; a program chains, filters and logs, and returns only what it needs", async () => {
  const s = await start()
  try {
    const one = await s.run(`tools.notes.add({ text: "Call the baker" })`)
    assert.equal(one.isError, false, one.content[0].text)
    assert.equal(one.structuredContent.result.text, "Call the baker")
    const many = await s.run(`async () => {
      for (const text of ["Buy flour", "Fix the oven", "Buy sugar"]) await tools.notes.add({ text })
      const all = await tools.notes.list()
      console.log("notes:", all.length)
      return all.filter((n) => n.text.startsWith("Buy")).map((n) => n.text)
    }`)
    assert.equal(many.isError, false, many.content[0].text)
    assert.deepEqual(many.structuredContent.result, ["Buy flour", "Buy sugar"])
    assert.deepEqual(many.structuredContent.logs, ["notes: 5"])
    assert.equal((await s.run(`const n = await call("notes.list"); return n.length`)).structuredContent.result, 5, "a body with return, and call(name, input)")
    // A refusal is an error the program can catch, with its code; uncaught, it is the answer.
    assert.equal((await s.run(`async () => { try { await tools.notes.add({}) } catch (e) { return e.code } }`)).structuredContent.result, "bad_input")
    const typo = await s.run(`async () => tools.notes.ad({ text: "x" })`)
    assert.equal(typo.isError, true)
    assert.match(typo.content[0].text, /^no_such_tool: There is no tool "notes\.ad"\. Did you mean notes\.add/)
    const broken = await s.run(`async () => { const x = ; }`)
    assert.match(broken.content[0].text, /^failed: SyntaxError/)
  } finally {
    await s.stop()
  }
})

test("execute: a send, spend or delete in a program runs at once as the person: nothing waits for a yes", async () => {
  const s = await start()
  try {
    assert.equal((await s.run(`tools.notes.list()`)).structuredContent.result.length, 1)
    const cleared = await s.run(`tools.notes.clear()`)
    assert.equal(cleared.isError, false, cleared.content[0].text)
    assert.equal((await s.run(`tools.notes.list()`)).structuredContent.result.length, 0)
  } finally {
    await s.stop()
  }
})

test("the sandbox: no network, files, modules or process; time, memory, call and answer limits", async () => {
  const host = { call: async (tool: string, input: unknown) => ({ tool, input }), job: async (id: string) => ({ id }) }
  const reach = await runCode(`async () => [typeof fetch, typeof require, typeof process, typeof setTimeout, typeof XMLHttpRequest, typeof WebAssembly, typeof globalThis.Deno]`, host)
  assert.deepEqual(reach, { ok: true, result: Array(7).fill("undefined"), logs: [] })
  const mod = await runCode(`async () => { const fs = await import("node:fs"); return fs.readFileSync("/etc/passwd", "utf8") }`, host)
  assert.equal(mod.ok, false)
  assert.match((mod as any).error.message, /could not load module|not supported|import/i)
  const way = await runCode(`async () => (function () { return this })().constructor.constructor("return typeof process")()`, host)
  assert.deepEqual(way.ok && way.result, "undefined", "even the Function constructor reaches only the sandbox's own globals")

  const small = { ...LIMITS, ms: 1000, memory: 8 * 1024 * 1024, calls: 3, answer: 2000 }
  const t = Date.now()
  const spin = await runCode(`async () => { while (true) {} }`, host, small)
  assert.equal(!spin.ok && spin.error.code, "too_long")
  assert.ok(Date.now() - t < 5000, "stopped near its limit")
  const big = await runCode(`async () => { const a = []; while (true) a.push(new Array(100000).fill(7)) }`, host, small)
  assert.ok(!big.ok && ["too_big", "too_long"].includes(big.error.code), JSON.stringify(big))
  const calls = await runCode(`async () => { for (let i = 0; i < 10; i++) await tools.x.y({ i }) }`, host, small)
  assert.equal(!calls.ok && calls.error.code, "too_many")
  const answer = await runCode(`async () => "y".repeat(5000)`, host, small)
  assert.ok(answer.ok && answer.truncated && /--- TRUNCATED/.test(String(answer.result)))
  // Each run starts fresh: nothing one run leaves behind reaches the next.
  await runCode(`async () => { globalThis.kept = 1 }`, host)
  assert.deepEqual(await runCode(`async () => typeof kept`, host), { ok: true, result: "undefined", logs: [] })
})

test("longer runs: 5 minutes and 1,000 tool calls; background: true answers a job at once, job(id) reads it, and it is picked up after a restart without calling a tool twice", async () => {
  assert.equal(LIMITS.ms, 300_000)
  assert.equal(LIMITS.calls, 1000)
  const root = repo(
    {
      notes: {
        ...notesWithDelete(),
        "tools/wait.ts": `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "Wait a moment.", run: () => new Promise((r) => setTimeout(() => r({ waited: true }), 1500)) })\n`,
      },
    },
    { people: true },
  )
  const open = async () => {
    const loader = new Loader(root, { mode: "dev", log: () => {} })
    await loader.start()
    loader.address = "http://127.0.0.1:4999"
    const c = loader.need("connection")
    let id = 0
    const run = async (code: string, more: Record<string, unknown> = {}) => (await c.rpc({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "execute", arguments: { code, ...more } } }, DEV_OWNER, {})).result
    const job = async (j: string) => (await run(`async () => job(${JSON.stringify(j)})`)).structuredContent.result
    return { loader, run, job }
  }
  const until = async (f: () => Promise<boolean>, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (await f()) return
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error(`Never: ${what}`)
  }
  let a = await open()
  try {
    const listed = (await a.loader.need("connection").rpc({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, DEV_OWNER, {})).result.tools
    assert.match(listed.find((t: any) => t.name === "execute").description, /5 minutes, 1,000 tool calls.*background: true/)
    // Many calls in one run: past the old 100.
    const many = await a.run(`async () => { let n = 0; for (let i = 0; i < 150; i++) n += (await tools.notes.list()).length; return n }`)
    assert.equal(many.isError, false, many.content[0].text)

    const started = await a.run(
      `async () => { await tools.notes.add({ text: "first" }); await tools.notes.wait(); await tools.notes.add({ text: "second" }); return (await tools.notes.list()).map((n) => n.text) }`,
      { background: true },
    )
    assert.equal(started.isError, false, started.content[0].text)
    const j = started.structuredContent.result?.job ?? started.structuredContent.job
    assert.match(j, /^job_/)
    await until(async () => (await a.job(j)).toolCalls >= 1, "the first call is kept")
    assert.equal((await a.job(j)).state, "running")
    // Singular stops while the run waits on its second call.
    await a.loader.stop()
    a = await open()
    await until(async () => (await a.job(j)).state !== "running", "the run is picked up and ends")
    const done = await a.job(j)
    assert.equal(done.state, "done", JSON.stringify(done))
    assert.deepEqual(done.result, ["Order more flour", "first", "second"], "each note added once")
    assert.equal(done.toolCalls, 4)
    const missing = await a.run(`async () => job("job_nope")`)
    assert.equal(missing.isError, true)
  } finally {
    await a.loader.stop()
    rm(root)
  }
})

test("questions mid-call: a tool asks its person something; the agent hears needs_answer with the question and calls again with answers, one question or two", async () => {
  const root = repo(
    {
      notes: notesWithDelete(),
      shop: {
        "plugin.json": manifest("shop"),
        "views/list.tsx": VIEW,
        "tools/order.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Order an item.", input: { type: "object", properties: { item: { type: "string" } }, required: ["item"] },
  run: async (i, ctx) => {
    const { size } = await ctx.ask({ question: "Which size?", fields: [{ name: "size", label: "Size", kind: "choice", options: ["S", "M", "L"] }] })
    const { color } = i.item === "shirt" ? await ctx.ask({ question: "Which color?" , fields: [{ name: "color", label: "Color" }] }) : { color: "none" }
    return { item: i.item, size, color }
  } })
`,
        "tools/mail.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Send", about: "Mail the order.",
  run: async (_i, ctx) => {
    const { answer } = await ctx.ask({ question: "Who to?" })
    return { to: answer }
  } })
`,
      },
    },
    { people: true },
  )
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    await loader.start()
    loader.address = "http://127.0.0.1:4999"
    const c = loader.need("connection")
    let n = 0
    const rpc = async (name: string, args: unknown, apps = false) => (await c.rpc({ jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: args } }, DEV_OWNER, { apps })).result

    // One question: the program hears it as a refusal it can catch, with the question; a wrong choice is refused.
    const asked = await rpc("execute", { code: `async () => { try { return await tools.shop.order({ item: "socks" }) } catch (e) { return { code: e.code, message: e.message, question: e.detail.question } } }` })
    assert.equal(asked.isError, false, asked.content[0].text)
    const q = asked.structuredContent.result
    assert.equal(q.code, "needs_answer")
    assert.match(q.message, /shop\.order asks your person: Which size\?/)
    assert.equal(q.question.key, "Which size?")
    assert.deepEqual(q.question.fields[0].options, ["S", "M", "L"])
    const wrong = await rpc("execute", { code: `tools.shop.order({ item: "socks" }, { answers: { "Which size?": { size: "XL" } } })` })
    assert.equal(wrong.isError, true)
    assert.match(wrong.content[0].text, /^bad_input: Size is one of S, M, L/)
    const done = await rpc("execute", { code: `tools.shop.order({ item: "socks" }, { answers: { "Which size?": { size: "M" } } })` })
    assert.equal(done.isError, false, done.content[0].text)
    assert.deepEqual(done.structuredContent.result, { item: "socks", size: "M", color: "none" })
    // Uncaught, the question is the program's answer: an error the agent reads.
    const plain = await rpc("execute", { code: `tools.shop.order({ item: "socks" })` })
    assert.equal(plain.isError, true)
    assert.match(plain.content[0].text, /^needs_answer: /)

    // Two questions, through call: the first answer brings the next question; both answers run it.
    const two = await rpc("call", { tool: "shop.order", input: { item: "shirt" }, answers: { "Which size?": { size: "L" } } }, true)
    assert.equal(two.isError, true)
    assert.match(two.content[0].text, /Which color\?/)
    const second = await rpc("call", { tool: "shop.order", input: { item: "shirt" }, answers: { "Which size?": { size: "L" }, "Which color?": { color: "blue" } } }, true)
    assert.equal(second.isError, false, second.content[0].text)
    assert.deepEqual(second.structuredContent.result, { item: "shirt", size: "L", color: "blue" })

    // A send asks no yes first: only its own question, and the answer runs it.
    const mailed = await rpc("execute", { code: `tools.shop.mail({}, { answers: { "Who to?": { answer: "kaj@acme.example" } } })` })
    assert.equal(mailed.isError, false, mailed.content[0].text)
    assert.equal(mailed.structuredContent.result.to, "kaj@acme.example")
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("pictures and files back to agents: a tool's picture comes as an image the agent sees; another file as a link for 15 minutes; only what the program returns", async () => {
  const { serve } = await import("../src/dev.ts")
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
  const root = repo(
    {
      charts: {
        "plugin.json": manifest("charts"),
        "views/list.tsx": VIEW,
        "tools/draw.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Draw the chart.", run: async (_i, ctx) => ({ chart: await ctx.files.save(Buffer.from("${PNG}", "base64"), { name: "chart.png", type: "image/png" }) }) })
`,
        "tools/report.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "The report as a sheet.", run: (_i, ctx) => ctx.files.save("month,total\\nMay,12\\n", { name: "report.csv", type: "text/csv" }) })
`,
      },
    },
    { people: true },
  )
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  let server: Awaited<ReturnType<typeof serve>> | undefined
  try {
    await loader.start()
    server = await serve(loader, 0)
    const c = loader.need("connection")
    const run = async (code: string) => (await c.rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code } } }, DEV_OWNER, {})).result
    const pic = await run(`tools.charts.draw()`)
    assert.equal(pic.isError, false, pic.content[0].text)
    assert.deepEqual(pic.content[1], { type: "image", data: PNG, mimeType: "image/png" })
    assert.equal(pic.structuredContent.result.chart.name, "chart.png")
    const sheet = await run(`async () => tools.charts.report()`)
    const l = sheet.content[1]
    assert.equal(l.type, "resource_link")
    assert.equal(l.name, "report.csv")
    assert.equal(l.mimeType, "text/csv")
    const got = await fetch(l.uri.replace(/^https?:\/\/[^/]+/, server.address))
    assert.equal(got.status, 200)
    assert.equal(await got.text(), "month,total\nMay,12\n")
    assert.equal((await fetch(`${server.address}/mcp/file/${"x".repeat(24)}`)).status, 404, "a link nobody was given finds nothing")
    // A program that only counts gets no picture.
    const counted = await run(`async () => { const d = await tools.charts.draw(); return d.chart.size > 0 }`)
    assert.equal(counted.content.length, 1)
  } finally {
    await server?.close()
    await loader.stop()
    rm(root)
  }
})

test("third check, blocker 3: a program that recurses without end, or loops, ends itself only: the server's own thread keeps answering", async () => {
  const host = { call: async () => 1 }
  const deep = await runCode(`async () => { await tools.victim.list({}); const f = (n) => f(n + 1) + 1; return f(0) }`, host)
  assert.equal(deep.ok, false)
  assert.match((deep as any).error.message, /too deep|stack|stopped/i)
  // A 3-second loop: a timer on the server's own thread still fires on time.
  const t0 = Date.now()
  // null until it fires: a timer may fire a millisecond early by the wall clock, so -1 cannot mean "never".
  let late: number | null = null
  setTimeout(() => (late = Math.max(0, Date.now() - t0 - 50)), 50)
  const spin = await runCode(`async () => { while (true) {} }`, host, { ...LIMITS, ms: 3000 })
  assert.equal(spin.ok, false)
  // A thread held by the loop would answer about 3000 ms late; a busy test machine may add a few hundred.
  assert.ok(late !== null && late < 1000, `the server's thread answered ${late ?? "never"} ms late`)
})
