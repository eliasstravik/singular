// Long jobs in slices: a trigger works through 10,000 rows a slice at a time. Each slice's end is kept, so a failed
// slice or a restart goes on from there and no row is done twice; between slices the job steps aside, so a job that
// comes later runs before the long ones end, and no queue job comes near the queue's 15 minutes.
import assert from "node:assert/strict"
import { test } from "node:test"
import type { TriggersApi } from "../base/triggers/index.ts"
import type { ApprovalsApi } from "../base/approvals/index.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { notes, repo, rm } from "./helpers.ts"

const OWNER = DEV_OWNER

/** Notes with 10,000 leads, a table each slice writes what it did to, and tools to start jobs and read back. */
const plugin = (triggers: Record<string, string>) => ({
  ...notes(),
  "migrations/002-leads.sql": `create table leads (id bigint primary key);
create table done (seq bigint generated always as identity primary key, lead bigint not null, job text not null);
create table failed (at text primary key);
`,
  "seed/leads.sql": "insert into leads (id) select generate_series(1, 10000);\n",
  "tools/go.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Tell an event.", input: { type: "object", properties: { event: { type: "string" }, data: {} }, required: ["event"] },
  run: async (i, ctx) => { await ctx.emit!(i.event, i.data ?? null); return "told" } })
`,
  "tools/done.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "What each job did: rows, distinct rows, and the place of its last row.",
  run: (_i, ctx) => ctx.db.query("select job, count(*)::int as rows, count(distinct lead)::int as leads, max(seq)::int as last from done group by job order by job") })
`,
  ...Object.fromEntries(Object.entries(triggers).map(([k, v]) => [`triggers/${k}.ts`, v])),
})

/** Every lead, 500 at a time, by its id: where a slice stopped is the last id it did. The slice at `failAt` fails once. */
const enrich = `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Enrich leads", on: { event: "enrich" }, does: "Edit",
  async run(job, ctx) {
    const slices = await job.slices("leads", async (after) => {
      const rows = await ctx.db.query("select id from leads where id > $1 order by id limit 500", [after ?? 0])
      if (!rows.length) return null
      if (String(after) === String(job.input?.failAt) && !(await ctx.db.one("select 1 from failed where at = $1", [String(after)]))) {
        await ctx.db.query("insert into failed (at) values ($1)", [String(after)])
        throw new Error("the lookup did not answer")
      }
      await ctx.db.query("insert into done (lead, job) select x, 'enrich' from unnest($1::bigint[]) x", [rows.map((r) => r.id)])
      return rows[rows.length - 1].id
    })
    return slices + " slices"
  } })
`

/** A list of ids, from a step, in slices of 500, each slice taking a moment. */
const list = `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Work a list", on: { event: "list" }, does: "Edit",
  async run(job, ctx) {
    const ids = await job.step("list", () => Array.from({ length: job.input.rows }, (_, i) => i + 1))
    const n = await job.each("ids", ids, async (slice, from) => {
      await new Promise((r) => setTimeout(r, job.input.ms ?? 0))
      await ctx.db.query("insert into done (lead, job) select x, $2 from unnest($1::bigint[]) x", [slice, job.input.name])
    }, { size: 500 })
    return n + " items"
  } })
`

/** A short job: one row. */
const quick = `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Quick", on: { event: "quick" }, does: "Edit",
  async run(job, ctx) {
    await job.step("one", () => ctx.db.query("insert into done (lead, job) values (0, 'quick')"))
  } })
`

/** A slice that never moves on, and a list that changes between runs. */
const broken = `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Broken", on: { event: "broken" }, does: "Edit",
  async run(job, ctx) {
    if (job.input === "stuck") await job.slices("stuck", () => 1)
    if (job.input === "grows") {
      const n = (await ctx.db.one("select count(*)::int as n from failed")).n
      await ctx.db.query("insert into failed (at) values ($1)", ["run " + n])
      // The first run fails after its first slice; the next has a longer list.
      await job.each("items", Array.from({ length: 1000 + n }, (_, i) => i), (slice, from) => { if (n === 0 && from > 0) throw new Error("not now") }, { size: 500 })
    }
  } })
`

async function dev(triggers: Record<string, string>) {
  const root = repo({ notes: plugin(triggers) }, { people: true, triggers: true })
  const loader = new Loader(root, { mode: "dev", log: process.env.SLICES_DEBUG ? (l) => console.error("LOG", l) : () => {} })
  const r = await loader.start()
  const broken = r.plugins.filter((p) => p.state !== "running")
  if (broken.length) {
    await loader.stop()
    rm(root)
    assert.fail(JSON.stringify(broken))
  }
  const triggers_ = loader.need<TriggersApi>("triggers")!
  const approvals = loader.need<ApprovalsApi>("approvals")!
  await triggers_.settle()
  for (const a of await approvals.waiting()) if (a.kind === "Trigger") await approvals.answerOnMachine(a.id, true)
  return {
    loader,
    triggers: triggers_,
    go: (event: string, data?: unknown) => loader.call("notes.go", { event, data }, OWNER),
    done: async () => Object.fromEntries(((await loader.call("notes.done", {}, OWNER)) as any[]).map((r) => [r.job, r])) as Record<string, { rows: number; leads: number; last: number }>,
    jobs: async (trigger: string) => (await loader.call("triggers.jobs", { plugin: "notes", trigger }, OWNER)) as any[],
    close: async () => {
      await loader.stop()
      rm(root)
    },
  }
}

/** Run with a short turn, so a job steps aside after every slice. */
async function withTurn<T>(ms: number | undefined, fn: () => Promise<T>): Promise<T> {
  const before = process.env.SINGULAR_JOB_TURN_MS
  if (ms === undefined) delete process.env.SINGULAR_JOB_TURN_MS
  else process.env.SINGULAR_JOB_TURN_MS = String(ms)
  try {
    return await fn()
  } finally {
    if (before === undefined) delete process.env.SINGULAR_JOB_TURN_MS
    else process.env.SINGULAR_JOB_TURN_MS = before
  }
}

const until = async (what: string, ok: () => Promise<boolean>, ms = 60_000) => {
  const end = Date.now() + ms
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`waited ${ms / 1000} s for ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

test("10,000 rows in slices: each slice's end is kept, a failed slice is tried again from there, and no row is done twice", async () => {
  await withTurn(1, async () => {
    const s = await dev({ enrich })
    try {
      // The slice after lead 3000 fails once: the six before it stay done, and the job waits to try again.
      await s.go("enrich", { failAt: 3000 })
      await s.triggers.settle()
      let job = (await s.jobs("enrich"))[0]
      assert.equal(job.state, "ready")
      assert.match(job.error, /the lookup did not answer/)
      assert.deepEqual(job.steps, [{ name: "leads", state: "partway", slices: 6 }])
      assert.equal((await s.done()).enrich!.rows, 3000)

      // Tried again: it goes on from lead 3000, to the end.
      await s.triggers.settle({ hurry: true })
      job = (await s.jobs("enrich"))[0]
      assert.equal(job.state, "done")
      assert.equal(job.note, "21 slices", "20 slices of 500, and the last that found none")
      assert.deepEqual(job.steps, [{ name: "leads", state: "done", slices: 21 }])
      const d = (await s.done()).enrich!
      assert.equal(d.rows, 10_000, "no slice ran twice")
      assert.equal(d.leads, 10_000, "every lead once")
    } finally {
      await s.close()
    }
  })
})

test("a long job steps aside between slices: a job that comes later runs before four long ones end", async (t) => {
  const s = await dev({ list, quick })
  try {
    // Four long jobs fill every place on the queue (four at once), then a short one comes.
    const race = async (round: string) => {
      for (let i = 1; i <= 4; i++) await s.go("list", { rows: 3000, ms: 60, name: `${round}${i}` })
      await new Promise((r) => setTimeout(r, 300))
      await s.go("quick")
      await until("every job to end", async () => {
        const jobs = [...(await s.jobs("list")), ...(await s.jobs("quick"))]
        return jobs.length > 0 && jobs.every((j) => j.state === "done")
      })
      const d = await s.done()
      const longs = [1, 2, 3, 4].map((i) => d[`${round}${i}`]!)
      for (const l of longs) assert.deepEqual([l.rows, l.leads], [3000, 3000], "every item once")
      return { quick: d.quick!.last, longs: longs.map((l) => l.last) }
    }

    // Without stepping aside (a turn longer than the work), the short job waits for a long one to end.
    const held = await withTurn(600_000, () => race("held"))
    t.diagnostic(`no stepping aside: the short job's row is #${held.quick}; the long jobs' last rows are #${held.longs.join(", #")}`)
    assert.ok(held.quick > Math.min(...held.longs), `the short job ran after a long one ended: ${JSON.stringify(held)}`)

    // Stepping aside after each slice: the short job gets a place before any long one ends.
    const fair = await withTurn(1, () => race("fair"))
    t.diagnostic(`stepping aside: the short job's row is #${fair.quick}; the long jobs' last rows are #${fair.longs.join(", #")}`)
    assert.ok(fair.quick < Math.min(...fair.longs), `the short job ran before every long one ended: ${JSON.stringify(fair)}`)
    const job = (await s.jobs("list"))[0]
    assert.deepEqual(job.steps, [
      { name: "list", state: "done" },
      { name: "ids", state: "done", slices: 6 },
    ])
  } finally {
    await s.close()
  }
})

test("a slice must move on, and a list must stay the same between runs", async () => {
  await withTurn(1, async () => {
    const s = await dev({ broken })
    try {
      await s.go("broken", "stuck")
      await s.triggers.settle({ hurry: true })
      let job = (await s.jobs("broken"))[0]
      assert.equal(job.state, "failed")
      assert.match(job.error, /answered the place it started from, so it would never end/)

      await s.loader.call("triggers.start", { plugin: "notes", trigger: "broken" }, OWNER)
      await s.go("broken", "grows")
      await s.triggers.settle()
      job = (await s.jobs("broken"))[0]
      assert.deepEqual(job.steps, [{ name: "items", state: "partway", slices: 1, items: "500 of 1000" }])
      await s.triggers.settle({ hurry: true })
      job = (await s.jobs("broken"))[0]
      assert.match(job.error, /stopped at item 500 of 1000 and now has 10\d\d: give it the same list each run/)
    } finally {
      await s.close()
    }
  })
})
