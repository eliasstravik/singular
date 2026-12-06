// The sandbox, offered to plugins (ctx.sandbox, base/agent/programs.ts): a plugin runs a program it keeps with only the
// functions it gives, by name, and nothing else; limits per run; a run kept by its id is taken up again, after a stop
// or a restart, with the answers its calls had, making none twice.
import assert from "node:assert/strict"
import { test } from "node:test"
import { runGiven } from "../base/agent/sandbox.ts"
import type { SandboxApi } from "../base/agent/programs.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { manifest, repo, rm, VIEW } from "./helpers.ts"

const OWNER = DEV_OWNER

/** A plugin that keeps programs: go runs one with hit (writes a row), gate (ends the run until it opens) and nothing else. */
const flows = (): Record<string, string> => ({
  "plugin.json": manifest("flows"),
  "views/list.tsx": VIEW,
  "migrations/001-flows.sql": "create table hits (id bigint generated always as identity primary key, x text not null);\ncreate table gate (open boolean not null);\ninsert into gate (open) values (false);\n",
  "tools/go.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Run a program.", input: { type: "object", properties: { code: { type: "string" }, input: {}, id: { type: "string" }, limits: { type: "object", additionalProperties: true } }, required: ["code"] },
  run: async (i: any, ctx) => {
    try {
      return await ctx.sandbox!.run({
        code: i.code,
        input: i.input,
        id: i.id,
        limits: i.limits,
        functions: {
          hit: async (x: string) => {
            await ctx.db.query("insert into hits (x) values ($1)", [x])
            return { x, hits: (await ctx.db.query("select count(*)::int as n from hits"))[0].n }
          },
          gate: async () => {
            const g = await ctx.db.one("select open from gate")
            if (!g.open) throw Object.assign(new Error("The gate is shut."), { code: "stopped" })
            return "open"
          },
          oops: async () => { throw Object.assign(new Error("No such company."), { code: "bad_input" }) },
        },
      })
    } catch (e: any) {
      return { threw: e.code, message: e.message }
    }
  } })
`,
  "tools/open.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Open the gate.", run: (_i, ctx) => ctx.db.query("update gate set open = true") })
`,
  "tools/hits.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Every hit.", run: async (_i, ctx) => (await ctx.db.query("select x from hits order by id")).map((r: any) => r.x) })
`,
  "tools/run.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "A kept run.", input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, run: (i: any, ctx) => ctx.sandbox!.get(i.id) })
`,
  "tools/forget.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Forget a kept run.", input: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, run: (i: any, ctx) => ctx.sandbox!.forget(i.id) })
`,
})

const loaded = async (root: string) => {
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  return loader
}

test("a plugin's program sees only the functions it gives, is called with its input, and answers", async () => {
  const root = repo({ flows: flows() }, { people: true })
  const loader = await loaded(root)
  try {
    const go = async (code: string, more: Record<string, unknown> = {}) => (await loader.call("flows.go", { code, ...more }, OWNER)) as any
    const one = await go(`async (row) => { const a = await hit(row.domain); return { boss: a.x.toUpperCase(), hits: a.hits } }`, { input: { domain: "acme.com" } })
    assert.equal(one.ok, true, JSON.stringify(one))
    assert.deepEqual(one.result, { boss: "ACME.COM", hits: 1 })
    assert.equal(one.made, 1)
    // Nothing else is there: no tools, no call, no approval, no job, no fetch, no engine door, no modules or clock to wait on.
    const seen = await go(`async () => ({
      tools: typeof tools, call: typeof call, approval: typeof approval, job: typeof job, fetch: typeof fetch, host: typeof __host, hostFn: typeof __hostFn,
      require: typeof require, process: typeof process, setTimeout: typeof setTimeout, importing: await import("node:fs").then(() => "yes", (e) => "no"),
      hit: typeof hit, gate: typeof gate,
    })`)
    assert.equal(seen.ok, true, JSON.stringify(seen))
    assert.deepEqual(seen.result, { tools: "undefined", call: "undefined", approval: "undefined", job: "undefined", fetch: "undefined", host: "undefined", hostFn: "undefined", require: "undefined", process: "undefined", setTimeout: "undefined", importing: "no", hit: "function", gate: "function" })
    // A function's refusal reaches the program as an error with its code; uncaught, the run fails with it.
    const caught = await go(`async () => { try { await oops() } catch (e) { return e.code + ": " + e.message } }`)
    assert.equal(caught.result, "bad_input: No such company.")
    const failed = await go(`async () => oops()`)
    assert.equal(failed.ok, false)
    assert.equal(failed.error.code, "bad_input")
    // Its own limits, per run.
    const many = await go(`async () => { for (let i = 0; i < 5; i++) await hit("x" + i) }`, { limits: { calls: 3 } })
    assert.equal(many.error.code, "too_many", JSON.stringify(many))
    const loop = await go(`async () => { while (true) {} }`, { limits: { ms: 300 } })
    assert.equal(loop.error.code, "too_long", JSON.stringify(loop))
    const big = await go(`async () => "x".repeat(500)`, { limits: { answer: 100 } })
    assert.equal(big.error.code, "too_big", JSON.stringify(big))
    const deep = await go(`async () => { const a = []; while (true) a.push("x".repeat(1000)) }`, { limits: { memory: 8 * 1024 * 1024 } })
    assert.equal(deep.ok, false)
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("a kept run is taken up again, after a stop and after a restart, and makes no call twice", async () => {
  const root = repo({ flows: flows() }, { people: true })
  let loader = await loaded(root)
  try {
    const code = `async (row) => {
      const a = await hit(row.name + ":a")
      const b = await hit(row.name + ":b")
      await gate()
      const c = await hit(row.name + ":c")
      return [a.x, b.x, c.x, c.hits]
    }`
    const go = async (more: Record<string, unknown> = {}) => (await loader.call("flows.go", { code, input: { name: "acme" }, id: "row-1", ...more }, OWNER)) as any
    const first = await go()
    assert.equal(first.threw, "stopped", "the gate ends the run where it is")
    assert.deepEqual(await loader.call("flows.hits", {}, OWNER), ["acme:a", "acme:b"])
    assert.equal(((await loader.call("flows.run", { id: "row-1" }, OWNER)) as any).state, "running")
    assert.equal(((await loader.call("flows.run", { id: "row-1" }, OWNER)) as any).calls, 2)

    // Singular stops and starts again: the record is still there.
    await loader.stop()
    loader = await loaded(root)
    await loader.call("flows.open", {}, OWNER)
    const second = await go()
    assert.equal(second.ok, true, JSON.stringify(second))
    assert.deepEqual(second.result, ["acme:a", "acme:b", "acme:c", 3])
    assert.equal(second.replayed, 2, "a and b come from the record")
    assert.equal(second.made, 2, "the gate (unrecorded when it stopped the run) and c")
    assert.deepEqual(await loader.call("flows.hits", {}, OWNER), ["acme:a", "acme:b", "acme:c"], "each hit once")

    // Finished: the same id gives its answer again without running.
    const third = await go()
    assert.equal(third.kept, true)
    assert.deepEqual(third.result, second.result)
    assert.deepEqual(await loader.call("flows.hits", {}, OWNER), ["acme:a", "acme:b", "acme:c"])
    assert.equal(((await loader.call("flows.run", { id: "row-1" }, OWNER)) as any).state, "done")

    // Another program or input under the same id is refused; forgotten, the id starts afresh.
    assert.equal((await go({ code: "async () => 1" })).threw, "bad_input")
    assert.equal((await go({ input: { name: "other" } })).threw, "bad_input")
    await loader.call("flows.forget", { id: "row-1" }, OWNER)
    assert.equal(await loader.call("flows.run", { id: "row-1" }, OWNER), null)
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("taken up again, a program that goes another way is stopped rather than make a call twice", async () => {
  const root = repo({ flows: flows() }, { people: true })
  const loader = await loaded(root)
  try {
    const code = `async () => { await hit("r" + Math.random()); await gate(); return "done" }`
    const go = async () => (await loader.call("flows.go", { code, id: "random" }, OWNER)) as any
    assert.equal((await go()).threw, "stopped")
    await loader.call("flows.open", {}, OWNER)
    const again = await go()
    assert.equal(again.ok, false)
    assert.match(again.error.message, /called hit where it called hit before \(call 1\)/)
    assert.equal(((await loader.call("flows.hits", {}, OWNER)) as string[]).length, 1, "the first hit only")
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("a base plugin reaches it with need(\"sandbox\"); names that are not plain are refused", async () => {
  const root = repo({ flows: flows() }, { people: true })
  const loader = await loaded(root)
  try {
    const sandbox = loader.need<SandboxApi>("sandbox")!.for("flows")
    const r = await sandbox.run({ code: "(n) => double(n)", input: 21, functions: { double: (n: number) => n * 2 } })
    assert.equal(r.ok && r.result, 42)
    await assert.rejects(sandbox.run({ code: "1", functions: { __host: () => 1 } }), /plain name/)
    await assert.rejects(sandbox.run({ code: "1", functions: { console: () => 1 } }), /plain name/)
    // Kept runs are a plugin's own: another plugin's id finds nothing.
    await sandbox.run({ code: "() => 1", functions: {}, id: "mine" })
    assert.equal((await sandbox.get("mine"))?.state, "done")
    assert.equal(await loader.need<SandboxApi>("sandbox")!.for("other").get("mine"), undefined)
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("runGiven: the engine's own door answers only the given functions", async () => {
  const asked: string[] = []
  const r = await runGiven(`async () => {
    const out = [typeof __host]
    out.push(await ok("a"))
    return out
  }`, { functions: ["ok"], fn: async (name, args) => (asked.push(`${name}(${JSON.stringify(args)})`), "yes") })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(r.ok && r.result, ["undefined", "yes"])
  assert.deepEqual(asked, ['ok(["a"])'])
  const stop = new AbortController()
  const going = runGiven(`async () => { await wait(); return 1 }`, { functions: ["wait"], signal: stop.signal, fn: () => new Promise(() => {}) })
  setTimeout(() => stop.abort(), 100)
  const stopped = await going
  assert.equal(!stopped.ok && stopped.error.code, "stopped")
})
