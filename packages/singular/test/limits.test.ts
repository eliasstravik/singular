// Shared rate limits: a plugin names one in plugin.json ("limits"), and ctx.limits.wait(name) waits its turn: at most
// `calls` start in any period, the rest wait (never fail). Dev mode, on the embedded database. Two boxes on one
// Postgres server sharing the turns: test/postgres.test.ts. Requests through an account of the same name: accounts.test.ts.
import assert from "node:assert/strict"
import { test } from "node:test"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { manifestProblems } from "../src/manifest.ts"
import { manifest, mostInAnyWindow, repo, rm, VIEW } from "./helpers.ts"

test("plugin.json's limits: a name, a whole number of calls and a period, said in plain words when wrong", () => {
  const base = { name: "leads", title: "Leads", about: "x" }
  assert.deepEqual(manifestProblems({ ...base, limits: { blitz: { calls: 10, per: "second" }, "ai-model": { calls: 500, per: "minute" } } }), [])
  assert.match(manifestProblems({ ...base, limits: { blitz: { calls: 0, per: "second" } } }).join(" "), /limits\.blitz\.calls" is a whole number of calls/)
  assert.match(manifestProblems({ ...base, limits: { blitz: { calls: 10, per: "week" } } }).join(" "), /limits\.blitz\.per" is second, minute, hour or day/)
  assert.match(manifestProblems({ ...base, limits: { Blitz: { calls: 10, per: "second" } } }).join(" "), /"limits\.Blitz" is not a name/)
  assert.match(manifestProblems({ ...base, limits: { blitz: { calls: 10 } } }).join(" "), /limits\.blitz/)
  assert.match(manifestProblems({ ...base, limits: { blitz: 10 } }).join(" "), /limits\.blitz/)
})

test("ctx.limits.wait: a burst up to the limit goes at once, the rest wait their turn, none fails; a trigger's job shares the turns", async () => {
  const root = repo(
    {
      leads: {
        "plugin.json": manifest("leads", { limits: { lookups: { calls: 3, per: "second" } } }),
        "views/list.tsx": VIEW,
        "migrations/001-calls.sql": "create table calls (id bigint generated always as identity primary key, by text not null, at double precision not null);\n",
        "tools/look.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "One paid lookup.", input: { type: "object", properties: { by: { type: "string" } } },
  run: async (i: any, ctx: any) => { const waited = await ctx.limits.wait("lookups"); const at = Date.now(); await ctx.db.query("insert into calls (by, at) values ($1, $2)", [i.by ?? "tool", at]); return { at, waited } } })
`,
        "tools/calls.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Every call.", run: (_i: any, ctx: any) => ctx.db.query("select by, at from calls order by at") })
`,
        "tools/nameless.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "A limit nobody named.", run: (_i: any, ctx: any) => ctx.limits.wait("nobody") })
`,
        "tools/batch.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Start the batch.", run: async (_i: any, ctx: any) => { await ctx.emit("batch", {}); return "told" } })
`,
        "triggers/batch.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Batch", on: { event: "batch" }, does: "Edit", about: "looks up three",
  async run(job, ctx: any) {
    for (const n of [1, 2, 3]) await job.step("look " + n, async () => { await ctx.limits.wait("lookups"); await ctx.db.query("insert into calls (by, at) values ('job', $1)", [Date.now()]) })
    return "3 looked up"
  } })
`,
      },
    },
    { triggers: true, people: true },
  )
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    await loader.start()
    assert.equal(loader.plugin("leads")!.state, "running", loader.plugin("leads")!.problem)

    // Nine at once, three a second: three go at once, then three a second later, then three more.
    const started = Date.now()
    const done = (await Promise.all(Array.from({ length: 9 }, () => loader.call("leads.look", {}, DEV_OWNER)))) as { at: number; waited: number }[]
    const took = Date.now() - started
    assert.equal(done.length, 9, "none failed")
    assert.ok(mostInAnyWindow(done.map((d) => d.at), 1000) <= 3, `at most 3 in any second: ${done.map((d) => d.at - started).sort((a, b) => a - b)}`)
    assert.equal(done.filter((d) => d.waited === 0).length, 3, "the first three waited for nothing")
    assert.ok(took >= 1900, `the last three waited about two seconds (took ${took} ms)`)
    assert.ok(took < 6000, `and not much longer (took ${took} ms)`)

    // A name plugin.json does not give is refused, saying how to name it.
    await assert.rejects(loader.call("leads.nameless", {}, DEV_OWNER), /no limit "nobody" in plugin\.json.*"limits": \{ "nobody"/)

    // A trigger's job and a person's calls share the same turns.
    await new Promise((r) => setTimeout(r, 1100))
    const triggers = loader.need<any>("triggers")
    const approvals = loader.need<any>("approvals")
    await triggers.settle()
    for (const a of await approvals.waiting()) if (a.kind === "Trigger") await approvals.answerOnMachine(a.id, true)
    const before = ((await loader.call("leads.calls", {}, DEV_OWNER)) as any[]).length
    await loader.call("leads.batch", {}, DEV_OWNER)
    const mixed = Promise.all(Array.from({ length: 3 }, () => loader.call("leads.look", { by: "person" }, DEV_OWNER)))
    for (let i = 0; i < 100; i++) {
      await triggers.settle({ hurry: true })
      if (((await loader.call("leads.calls", {}, DEV_OWNER)) as any[]).filter((c) => c.by === "job").length === 3) break
      await new Promise((r) => setTimeout(r, 50))
    }
    await mixed
    const after = ((await loader.call("leads.calls", {}, DEV_OWNER)) as { by: string; at: number }[]).slice(before)
    assert.equal(after.filter((c) => c.by === "job").length, 3, `the job ran: ${JSON.stringify(after)}`)
    assert.equal(after.length, 6)
    assert.ok(mostInAnyWindow(after.map((c) => c.at), 1000) <= 3, `job and person together: at most 3 in any second: ${after.map((c) => `${c.by}@${c.at - after[0]!.at}`)}`)
  } finally {
    await loader.stop()
    rm(root)
  }
})
