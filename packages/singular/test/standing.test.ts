// Standing yeses: a person says yes once to a tool's paid calls up to an amount a run and an amount a month. A call
// inside both runs at once, its spend counted; above either it asks as before; taken back, it asks every time.
import assert from "node:assert/strict"
import { test } from "node:test"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { manifest, notesWithDelete, repo, rm } from "./helpers.ts"

/** A plugin whose lookups cost money: each call says the most it may spend (its cap) on the approval card. */
const lookups = (): Record<string, string> => ({
  "plugin.json": manifest("lookups"),
  "migrations/001-runs.sql": "create table runs (id bigint generated always as identity primary key, cap numeric not null);\n",
  "tools/run.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Spend", about: "Run paid lookups, up to a cap in dollars.", input: { type: "object", properties: { cap: { type: "number" } }, required: ["cap"] },
  asks: (i: { cap: number }) => ({ title: "Run paid lookups", spend: i.cap }),
  run: async (i: { cap: number }, ctx) => ({ ran: (await ctx.db.one("insert into runs (cap) values ($1) returning id", [i.cap])).id, approval: ctx.approved?.id ?? null }) })
`,
  "tools/count.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "How many runs.", run: async (_i, ctx) => (await ctx.db.query("select id from runs")).length })
`,
})

async function start() {
  const root = repo({ lookups: lookups(), notes: notesWithDelete() }, { people: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  loader.address = "http://127.0.0.1:4998"
  const c = loader.need("connection")
  let id = 0
  const rpc = async (method: string, params: unknown = {}) => (await c.rpc({ jsonrpc: "2.0", id: ++id, method, params }, DEV_OWNER, { apps: true })) as any
  const tool = async (name: string, args: unknown) => (await rpc("tools/call", { name, arguments: args })).result
  const run = (code: string) => tool("execute", { code })
  const count = async () => (await run(`tools.lookups.count()`)).structuredContent.result as number
  /** Ask for a run: its approval's id and the card's key, or its answer when a standing yes let it run at once. */
  const ask = async (cap: number) => {
    const r = await run(`async () => tools.lookups.run({ cap: ${cap} })`)
    assert.equal(r.isError, false, r.content?.[0]?.text)
    const out = r.structuredContent
    return out.waitingForApproval ? { waiting: true, id: out.waitingForApproval[0].id as string, key: r._meta.singular.key as string, card: r._meta.singular.approval } : { waiting: false, result: out.result }
  }
  return { loader, rpc, tool, run, ask, count, stop: async () => (await loader.stop(), rm(root)) }
}

test("a standing yes: said once on the card, then calls inside both caps run at once; above a cap it asks", async () => {
  const s = await start()
  try {
    const first = await s.ask(2)
    assert.equal(first.waiting, true)
    assert.equal(first.card.spend, 2, "the card says what the call may spend")
    assert.equal(first.card.mayStand, true, "the person may make their yes a standing one")
    // A run's cap below what this call may spend, or a month's below a run's: refused, and nothing answered.
    const low = await s.tool("answer", { id: first.id, yes: true, key: first.key, standing: { perRun: 1, perMonth: 10 } })
    assert.equal(low.isError, true)
    assert.match(low.content[0].text, /at least that/)
    const odd = await s.tool("answer", { id: first.id, yes: true, key: first.key, standing: { perRun: 5, perMonth: 4 } })
    assert.match(odd.content[0].text, /at least the most a run may/)
    assert.equal(await s.count(), 0, "nothing ran yet")
    const yes = await s.tool("answer", { id: first.id, yes: true, key: first.key, standing: { perRun: 5, perMonth: 8 } })
    assert.equal(yes.structuredContent.state, "done", yes.content[0].text)
    assert.equal(await s.count(), 1)

    // Inside both caps: it runs at once, approved, with nothing waiting.
    const second = await s.ask(4)
    assert.equal(second.waiting, false)
    assert.equal(second.result.ran, 2)
    assert.match(second.result.approval, /^a_/, "the tool hears which approval let it run")
    const list = (await s.run(`tools.approvals.list()`)).structuredContent.result
    assert.equal(list.waiting.length, 0)
    const ran = list.answered.find((a: any) => a.id === second.result.approval)
    assert.equal(ran.where, "standing")
    assert.equal(ran.state, "done")
    assert.equal(ran.spend, 4)

    // Above the run's cap: it asks as before.
    const big = await s.ask(6)
    assert.equal(big.waiting, true)
    await s.tool("answer", { id: big.id, yes: false, key: big.key })
    // 4 spent of 8 this month: 5 more would pass the month's cap, so it asks; after a settle to 1.5 it fits.
    const over = await s.ask(5)
    assert.equal(over.waiting, true, "past the month's cap it asks")
    await s.tool("answer", { id: over.id, yes: false, key: over.key })
    let mine = (await s.run(`tools.approvals.standing()`)).structuredContent.result.standing
    assert.equal(mine.length, 1)
    assert.deepEqual({ perRun: mine[0].perRun, perMonth: mine[0].perMonth, spent: mine[0].spentThisMonth, left: mine[0].leftThisMonth, calls: mine[0].callsThisMonth, tool: mine[0].tool }, { perRun: 5, perMonth: 8, spent: 4, left: 4, calls: 1, tool: "lookups.run" })
    // The run cost less than its cap: the rest goes back to the month.
    await (s.loader.need("approvals") as any).settle(second.result.approval, 1.5)
    await (s.loader.need("approvals") as any).settle(second.result.approval, 3)
    mine = (await s.run(`tools.approvals.standing()`)).structuredContent.result.standing
    assert.equal(mine[0].spentThisMonth, 1.5, "a settle only ever lowers it")
    const fits = await s.ask(5)
    assert.equal(fits.waiting, false)
    assert.equal(await s.count(), 3)

    // Taken back: it asks again, every time.
    const back = await s.run(`tools.approvals.revoke({ id: ${JSON.stringify(mine[0].id)} })`)
    assert.equal(back.isError, false, back.content[0].text)
    assert.deepEqual((await s.run(`tools.approvals.standing()`)).structuredContent.result.standing, [])
    const again = await s.ask(1)
    assert.equal(again.waiting, true)
    assert.equal(await s.count(), 3)
  } finally {
    await s.stop()
  }
})

test("a standing yes is only ever the person's own click, for a call that says what it may spend", async () => {
  const s = await start()
  try {
    // No tool makes one: an agent's program cannot.
    const tools = (await s.tool("search", { words: "standing" })).structuredContent.tools.map((t: any) => t.name)
    assert.ok(tools.includes("approvals.standing") && tools.includes("approvals.revoke"))
    assert.ok(!tools.some((t: string) => /approvals\.(stand|grant|allow)$/.test(t)))
    // A delete says nothing about money: no standing yes for it.
    const del = await s.run(`async () => tools.notes.clear()`)
    const id = del.structuredContent.waitingForApproval[0].id
    assert.equal(del._meta.singular.approval.mayStand, undefined)
    const r = await s.tool("answer", { id, yes: true, key: del._meta.singular.key, standing: { perRun: 5, perMonth: 10 } })
    assert.equal(r.isError, true)
    assert.match(r.content[0].text, /^not_allowed/)
    // A no is never a standing yes.
    const paid = await s.ask(1)
    const no = await s.tool("answer", { id: paid.id, yes: false, key: paid.key, standing: { perRun: 5, perMonth: 10 } })
    assert.equal(no.structuredContent.state, "declined")
    assert.deepEqual((await s.run(`tools.approvals.standing()`)).structuredContent.result.standing, [])
    // Someone else's standing yes cannot be taken back by id guessing.
    const bad = await s.run(`tools.approvals.revoke({ id: "s_nothing" })`)
    assert.equal(bad.isError, true)
  } finally {
    await s.stop()
  }
})

test("two paid calls at once never both take a month's last dollars", async () => {
  const s = await start()
  try {
    const first = await s.ask(3)
    await s.tool("answer", { id: first.id, yes: true, key: first.key, standing: { perRun: 3, perMonth: 4 } })
    const both = await Promise.all([s.ask(3), s.ask(3)])
    assert.deepEqual(both.map((b) => b.waiting).sort(), [false, true], "one runs, the other asks")
  } finally {
    await s.stop()
  }
})
