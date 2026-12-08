// The call history: every call an agent makes through /mcp (search, execute, show, each tool a program calls, a
// background run's end) is one row: who, which pass, tool, service, logins, ok or failed with the error, how long,
// when; never what went in or came out. Kept 30 days. Each person reads their own (their agents too, through
// agent.calls, a narrow pass only its own); owners and admins read everyone's.
import assert from "node:assert/strict"
import { test } from "node:test"
import { errorOf, serviceOf } from "../base/agent/calls.ts"
import { refused } from "../base/agent/scope.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import type { Person } from "../src/types.ts"
import { notesWithDelete, repo, rm } from "./helpers.ts"

const KIM: Person = { id: "m_kim", name: "Kim", role: "Member" }
const NARROW = { id: "narrow-1", name: "Office VM", plugins: ["notes"] }

async function start() {
  const root = repo({ notes: notesWithDelete() }, { people: true })
  let loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  loader.address = "http://127.0.0.1:4999"
  let id = 0
  const tool = async (name: string, args: unknown, person: Person = DEV_OWNER, scope?: object) => (await loader.need("connection").rpc({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }, person, { ...(scope ? { scope } : {}) })).result
  const run = async (code: string, person?: Person, scope?: object, more: object = {}) => tool("execute", { code, ...more }, person, scope)
  const calls = async (input: object = {}, person: Person = DEV_OWNER) => (await loader.call("agent.calls", input, person)) as any
  const until = async (f: () => Promise<boolean>, what: string) => {
    for (let i = 0; i < 200; i++) {
      if (await f()) return
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error(`Never: ${what}`)
  }
  const restart = async (between?: () => Promise<void>) => {
    await loader.stop()
    await between?.()
    loader = new Loader(root, { mode: "dev", log: () => {} })
    await loader.start()
    loader.address = "http://127.0.0.1:4999"
  }
  return { root, tool, run, calls, until, restart, stop: async () => (await loader.stop(), rm(root)) }
}

test("each /mcp call is a row: search, execute, each tool it called, show; ok or failed with the error; never the contents", async () => {
  const s = await start()
  try {
    await s.tool("search", { words: "note" })
    const ran = await s.run(`async () => { await tools.notes.add({ text: "the secret recipe" }); return (await tools.notes.list()).length }`)
    assert.equal(ran.isError, false, ran.content[0].text)
    const failed = await s.run(`async () => tools.notes.nope({ text: "the secret recipe" })`)
    assert.equal(failed.isError, true)
    await s.tool("show", { view: "notes" })

    const got = await s.calls()
    assert.equal(got.keepDays, 30)
    assert.deepEqual(
      got.calls.map((c: any) => [c.tool, c.service, c.ok]),
      [
        ["show", null, true],
        ["execute", null, false],
        ["notes.nope", "notes", false],
        ["execute", null, true],
        ["notes.list", "notes", true],
        ["notes.add", "notes", true],
        ["search", null, true],
      ],
    )
    const nope = got.calls.find((c: any) => c.tool === "notes.nope")
    assert.match(nope.error, /^no_such_tool: There is no tool "notes\.nope"/)
    for (const c of got.calls) {
      assert.equal(c.person, DEV_OWNER.name)
      assert.equal(c.passName, "This machine's agent")
      assert.equal(typeof c.ms, "number")
      assert.ok(!Number.isNaN(Date.parse(c.at)))
    }
    assert.doesNotMatch(JSON.stringify(got), /secret recipe/, "never what went in or came out")

    // Filters: failed only, a service, a tool, a time, a pass by its name.
    assert.deepEqual((await s.calls({ failed: true })).calls.map((c: any) => c.tool), ["execute", "notes.nope"])
    assert.deepEqual((await s.calls({ service: "notes" })).calls.map((c: any) => c.tool), ["notes.nope", "notes.list", "notes.add"])
    assert.deepEqual((await s.calls({ tool: "search" })).calls.length, 1)
    assert.equal((await s.calls({ since: "2999-01-01" })).calls.length, 0)
    assert.equal((await s.calls({ until: "2000-01-01" })).calls.length, 0)
    assert.equal((await s.calls({ pass: "This machine's agent" })).calls.length, 7)
    assert.equal((await s.calls({ pass: "Somewhere else" })).calls.length, 0)
    await assert.rejects(s.calls({ since: "soon" }), /since is a date/)
    // Pages: the last id as before.
    const first = await s.calls({ limit: 3 })
    assert.equal(first.more, true)
    const next = await s.calls({ limit: 3, before: first.calls.at(-1).id })
    assert.deepEqual(next.calls.map((c: any) => c.tool), ["execute", "notes.list", "notes.add"])
    assert.deepEqual(first.passes, [{ id: null, name: "This machine's agent" }])
    assert.deepEqual(first.services, ["notes"])

    // The agent reads its own calls through a tool, like any other.
    const own = await s.run(`async () => (await tools.agent.calls({ failed: true })).calls.map((c) => c.tool)`)
    assert.deepEqual(own.structuredContent.result, ["execute", "notes.nope"])
  } finally {
    await s.stop()
  }
})

test("each person reads their own; owners and admins read everyone's; a narrow pass reads only its own calls", async () => {
  const s = await start()
  try {
    await s.tool("search", { words: "note" })
    await s.tool("search", { words: "x" }, KIM)
    await s.tool("search", { words: "y" }, KIM, NARROW)
    assert.deepEqual((await s.calls({}, KIM)).calls.map((c: any) => c.passName), ["Office VM", "This machine's agent"], "Kim's own only")
    await assert.rejects(s.calls({ everyone: true }, KIM), /Only owners and admins/)
    await assert.rejects(s.calls({ member: DEV_OWNER.id }, KIM), /Only owners and admins/)
    const all = await s.calls({ everyone: true })
    assert.deepEqual(all.calls.map((c: any) => [c.person, c.passName]), [["Someone no longer here", "Office VM"], ["Someone no longer here", "This machine's agent"], [DEV_OWNER.name, "This machine's agent"]])
    assert.equal((await s.calls({ member: KIM.id })).calls.length, 2)
    assert.equal((await s.calls({ everyone: true, pass: "narrow-1" })).calls.length, 1, "a pass by its id")

    // A narrow pass reaches agent.calls though it reaches only notes, and reads only its own calls, whatever it asks.
    assert.equal(refused(NARROW, "agent.calls", "View"), undefined)
    assert.ok(refused({ ...NARROW, grant: { id: "g", user: true } }, "agent.calls", "View"), "a user's agent does not")
    const narrow = await s.run(`async () => (await tools.agent.calls({ pass: "This machine's agent" })).calls.map((c) => c.passName)`, KIM, NARROW)
    assert.equal(narrow.isError, false, narrow.content[0].text)
    assert.deepEqual(narrow.structuredContent.result, ["Office VM"])
    const wide = await s.run(`async () => (await tools.agent.calls({})).calls.map((c) => c.passName)`, KIM)
    assert.deepEqual(new Set(wide.structuredContent.result), new Set(["Office VM", "This machine's agent"]), "a wide pass reads all its person's calls")
  } finally {
    await s.stop()
  }
})

test("a background run: execute says its job, each call it makes carries it, and its end is a row with how long it ran", async () => {
  const s = await start()
  try {
    const started = await s.run(`async () => { await tools.notes.add({ text: "later" }); return 1 }`, DEV_OWNER, undefined, { background: true })
    const job = started.structuredContent.job
    assert.match(job, /^job_/)
    await s.until(async () => (await s.calls({ tool: "background run" })).calls.length === 1, "the run's end is written")
    const got = (await s.calls()).calls
    assert.deepEqual(
      got.map((c: any) => [c.tool, c.job, c.ok]),
      [
        ["background run", job, true],
        ["notes.add", job, true],
        ["execute", job, true],
      ],
    )
  } finally {
    await s.stop()
  }
})

test("calls are kept 30 days, then cleared", async () => {
  const s = await start()
  try {
    await s.tool("search", { words: "old" })
    await s.tool("search", { words: "new" })
    await s.restart(async () => {
      const { PGlite } = await import("@electric-sql/pglite")
      const pg = new PGlite(`${s.root}/.singular/db`)
      await pg.query(`update plugin_agent.calls set at = now() - interval '31 days' where id = (select min(id) from plugin_agent.calls)`)
      await pg.close()
    })
    await s.until(async () => (await s.calls()).calls.length === 1, "the 31-day-old call is cleared")
  } finally {
    await s.stop()
  }
})

test("service and error, as the history keeps them", () => {
  assert.equal(serviceOf("search"), null)
  assert.equal(serviceOf("notes.add"), "notes")
  assert.equal(serviceOf("services.gmail_send"), "gmail")
  assert.equal(serviceOf("services.list"), "services")
  assert.equal(serviceOf("screen.add"), null)
  assert.equal(errorOf({ code: "not_allowed", message: "No." }), "not_allowed: No.")
  assert.equal(errorOf(new Error("x".repeat(400))).length, 300)
})
