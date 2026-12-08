// Saved programs: an agent (or the person in Settings) saves a small program for the sandbox and says when it runs, on
// a schedule in a time zone or when its webhook address is called. It runs as its person, under the pass it was saved
// through as that pass is now, with the triggers' clock and retries; each run is a background run job(id) reads.
import assert from "node:assert/strict"
import { test } from "node:test"
import type { TriggersApi } from "../base/triggers/index.ts"
import { signStandard } from "../base/triggers/signature.ts"
import type { Scope } from "../base/agent/scope.ts"
import { serve } from "../src/dev.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { notes, repo, rm } from "./helpers.ts"

const OWNER = DEV_OWNER
/** A Monday at 09:00 in Stockholm, and the Sunday before. */
const MONDAY_9 = new Date("2026-11-30T08:00:00Z")
const SUNDAY_9 = new Date("2026-11-29T08:00:00Z")

/** Notes, with a tool that fails until a note says "ready". */
const plugin = () => ({
  ...notes(),
  "tools/check.ts": `import { tool, Refusal } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Fails until a note says ready.", run: async (_i, ctx) => {
  if (!(await ctx.db.query("select 1 from notes where text = 'ready'")).length) throw new Refusal("failed", "not yet")
  return "ready"
} })
`,
})

async function dev() {
  const root = repo({ notes: plugin() }, { people: true, triggers: true })
  process.env.SINGULAR_TIME_ZONE = "Europe/Stockholm"
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins.filter((p) => p.state !== "running")))
  const triggers = loader.need<TriggersApi>("triggers")!
  const c = loader.need<any>("connection")
  let n = 0
  /** A program run through the Agent connection, as the owner's agent under this scope. */
  const execute = async (code: string, scope?: Scope) => {
    const r = (await c.rpc({ jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name: "execute", arguments: { code } } }, OWNER, scope ? { scope } : {})).result
    const text = r.content?.[0]?.text ?? ""
    if (r.isError) throw Object.assign(new Error(text), { text })
    return JSON.parse(text).result
  }
  const internals = loader as any
  const agentDb = internals.toolCtx(internals.entries.get("agent"), OWNER, {}).db
  const notesNow = async () => ((await loader.call("notes.list", {}, OWNER)) as { text: string }[]).map((x) => x.text)
  return {
    loader, triggers, execute, agentDb, notesNow,
    call: (tool: string, input: unknown = {}) => loader.call(tool, input, OWNER) as Promise<any>,
    close: async () => {
      await loader.stop()
      rm(root)
    },
  }
}

test("an agent saves a program on a schedule: it runs in its time zone, as its person; paused it waits; each run's answer is kept", async () => {
  const s = await dev()
  try {
    const saved = await s.execute(`async () => tools.triggers.save_program({ title: "Morning note", schedule: "0 9 * * 1-5", timeZone: "Europe/Stockholm", code: "async () => { await tools.notes.add({ text: 'Good morning' }); console.log('added'); return { added: 1 } }" })`)
    assert.match(saved.id, /^p[0-9a-f]{16}$/)
    assert.equal(saved.when, "Every weekday 09:00 (Europe/Stockholm)")
    assert.equal(saved.state, "On")
    assert.equal(saved.by, "You")

    await s.triggers.settle({ at: SUNDAY_9 })
    assert.deepEqual(await s.notesNow(), ["Order more flour"], "not on a Sunday")
    await s.triggers.settle({ at: MONDAY_9 })
    await s.triggers.settle({ at: MONDAY_9 })
    assert.deepEqual(await s.notesNow(), ["Order more flour", "Good morning"], "once on Monday at nine, however often the clock asks")

    const runs = await s.call("triggers.program_runs", { id: saved.id })
    assert.equal(runs.length, 1)
    assert.equal(runs[0].state, "done")
    assert.deepEqual(runs[0].result, { added: 1 })
    assert.deepEqual(runs[0].logs, ["added"])
    // Each run is a background run of its person's: job(id) reads it.
    const job = await s.execute(`async () => job(${JSON.stringify(runs[0].job)})`)
    assert.equal(job.state, "done")
    assert.deepEqual(job.result, { added: 1 })

    const listed = await s.execute(`async () => tools.triggers.programs()`)
    assert.equal(listed.length, 1)
    assert.equal(listed[0].last.ok, true)
    assert.equal(listed[0].code, undefined, "the list leaves the code out; program has it")
    assert.match((await s.call("triggers.program", { id: saved.id })).code, /Good morning/)

    // Paused, it waits; resumed, it runs again; a new schedule and time zone apply.
    await s.call("triggers.pause_program", { id: saved.id })
    await s.triggers.settle({ at: new Date(MONDAY_9.getTime() + 86_400_000) })
    assert.equal((await s.notesNow()).length, 2, "paused")
    await s.call("triggers.resume_program", { id: saved.id })
    const changed = await s.call("triggers.save_program", { id: saved.id, title: "Morning note", schedule: "0 9 * * *", timeZone: "America/New_York" })
    assert.equal(changed.when, "Every day 09:00 (America/New_York)")
    await s.triggers.settle({ at: MONDAY_9 })
    assert.equal((await s.notesNow()).length, 2, "nine in Stockholm is not nine in New York")
    await s.triggers.settle({ at: new Date("2026-11-30T14:00:00Z") })
    assert.equal((await s.notesNow()).length, 3)

    // What it refuses.
    const bad = (input: unknown) => s.call("triggers.save_program", input).then(() => undefined, (e) => e.message as string)
    assert.match((await bad({ title: "x", code: "1", schedule: "every day" }))!, /five fields/)
    assert.match((await bad({ title: "x", code: "1", schedule: "0 9 * * *", timeZone: "Mars/Base" }))!, /not a time zone/)
    assert.match((await bad({ title: "x", code: "1", schedule: "0 9 * * *", webhook: true }))!, /not both/)
    assert.match((await bad({ title: "x", code: "1" }))!, /Say when it runs/)

    await s.call("triggers.delete_program", { id: saved.id })
    assert.deepEqual(await s.call("triggers.programs"), [])
    await s.triggers.settle({ at: new Date("2026-12-01T14:00:00Z") })
    assert.equal((await s.notesNow()).length, 3, "deleted, it runs no more")
  } finally {
    await s.close()
  }
})

test("a saved program runs under its pass as it is now: a narrow pass refuses, a widened one runs, an ended one stops it", async () => {
  const s = await dev()
  try {
    const made = await s.call("agent.make_link", { name: "Office VM" })
    await s.agentDb.query("update links set plugins = $2::jsonb where id = $1", [made.id, JSON.stringify(["triggers"])])
    const scope: Scope = { asPerson: true, id: made.id, name: "Office VM", plugins: ["triggers"] }
    // Through the pass, the agent cannot reach notes itself, and neither can what it saves.
    await assert.rejects(s.execute(`async () => tools.notes.add({ text: "direct" })`, scope), /reaches only triggers/)
    const saved = await s.execute(`async () => tools.triggers.save_program({ title: "Hourly note", schedule: "0 * * * *", code: "async () => tools.notes.add({ text: 'from the pass' })" })`, scope)
    assert.equal(saved.pass, "Office VM")
    const run = await s.call("triggers.run_program", { id: saved.id })
    assert.match(run.job, /^job_/)
    await s.triggers.settle()
    let runs = await s.call("triggers.program_runs", { id: saved.id })
    assert.equal(runs[0].state, "retrying")
    assert.match(runs[0].error, /reaches only triggers/)
    assert.deepEqual(await s.notesNow(), ["Order more flour"])

    // The pass widened: the next try runs.
    await s.agentDb.query("update links set plugins = null where id = $1", [made.id])
    await s.triggers.settle({ hurry: true })
    runs = await s.call("triggers.program_runs", { id: saved.id })
    assert.equal(runs[0].state, "done")
    assert.deepEqual(await s.notesNow(), ["Order more flour", "from the pass"])

    // The pass ended: the next run stops it at once, and says why.
    await s.call("agent.revoke", { link: made.id })
    await s.call("triggers.run_program", { id: saved.id })
    await s.triggers.settle()
    const after = (await s.call("triggers.programs"))[0]
    assert.equal(after.state, "Stopped")
    assert.match(after.why, /pass it was saved through has ended/)
    const lines = ((await s.loader.call("activity.list", { words: "" }, OWNER)) as any).lines as { title: string; ok: boolean }[]
    assert.ok(lines.some((l) => l.title === "Hourly note stopped" && !l.ok))
  } finally {
    await s.close()
  }
})

test("a saved program that fails is tried again: the calls it made before come back from its record, the failed one is made again", async () => {
  const s = await dev()
  try {
    const saved = await s.call("triggers.save_program", { title: "Once then check", schedule: "0 9 * * *", code: "async () => { await tools.notes.add({ text: 'once' }); return tools.notes.check() }" })
    assert.equal(saved.pass, "Settings")
    await s.call("triggers.run_program", { id: saved.id })
    await s.triggers.settle()
    assert.equal((await s.call("triggers.program_runs", { id: saved.id }))[0].state, "retrying")
    await s.call("notes.add", { text: "ready" })
    await s.triggers.settle({ hurry: true })
    const runs = await s.call("triggers.program_runs", { id: saved.id })
    assert.equal(runs[0].state, "done")
    assert.equal(runs[0].result, "ready")
    assert.deepEqual((await s.notesNow()).filter((t) => t === "once"), ["once"], "the note was added once")

    // A program that keeps failing stops after five more tries, and Activity says why.
    const broken = await s.call("triggers.save_program", { title: "Always fails", schedule: "0 9 * * *", code: "async () => { throw new Error('broken on purpose') }" })
    await s.call("triggers.run_program", { id: broken.id })
    await s.triggers.settle({ hurry: true })
    const view = (await s.call("triggers.programs")).find((p: any) => p.id === broken.id)
    assert.equal(view.state, "Stopped")
    assert.match(view.why, /failed 6 times: .*broken on purpose/)
  } finally {
    await s.close()
  }
})

test("a saved webhook: the signature first, its secret in the vault (never an agent's to see), the body as the program's input", async () => {
  const s = await dev()
  const server = await serve(s.loader, 4791)
  try {
    const saved = await s.execute(`async () => tools.triggers.save_program({ title: "Payment in", webhook: true, code: "async (input) => tools.notes.add({ text: 'paid ' + input.body.amount })" })`)
    assert.equal(saved.address, `${server.address}/_hook/triggers/${saved.id}`)
    assert.doesNotMatch(JSON.stringify(saved), /whsec_/)
    const secret = "whsec_" + Buffer.from("s".repeat(32)).toString("base64")
    assert.equal((await s.loader.call("triggers.set_secret", { plugin: "triggers", trigger: saved.id, secret }, OWNER, { via: "agent" }).catch((e) => e) as any).code, "not_allowed", "never an agent")
    await s.call("triggers.set_secret", { plugin: "triggers", trigger: saved.id, secret })

    const body = JSON.stringify({ amount: 120 })
    const send = (b: string, headers: Record<string, string>) => fetch(saved.address, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: b })
    assert.equal((await send(body, {})).status, 401)
    assert.equal((await send(body.replace("120", "999"), signStandard(secret, "msg_1", body))).status, 401)
    const ok = await send(body, signStandard(secret, "msg_1", body))
    assert.equal(ok.status, 202)
    assert.match((await ok.json()).job, /^job_/)
    assert.equal((await (await send(body, signStandard(secret, "msg_1", body))).json()).again, true, "one delivery runs once")
    await s.triggers.settle()
    assert.deepEqual(await s.notesNow(), ["Order more flour", "paid 120"])

    await s.call("triggers.pause_program", { id: saved.id })
    assert.equal((await send(body, signStandard(secret, "msg_2", body))).status, 503, "paused, it takes none")
    assert.equal((await fetch(`${server.address}/_hook/triggers/p0000000000000000`, { method: "POST" })).status, 404)
  } finally {
    await server.close()
    await s.close()
  }
})

test("saved programs are their person's: another member sees and changes only theirs; new code runs under the pass that changed it", async () => {
  const s = await dev()
  try {
    const saved = await s.call("triggers.save_program", { title: "Mine", schedule: "0 9 * * *", code: "async () => 1" })
    const guest = { id: "m_guest", name: "Gus", role: "Guest" as const }
    await assert.rejects(s.loader.call("triggers.save_program", { title: "x", schedule: "0 9 * * *", code: "1" }, guest), /for members/)
    assert.deepEqual(await s.loader.call("triggers.programs", {}, guest), [])
    const maja = { id: "m_maja", name: "Maja", role: "Member" as const }
    assert.deepEqual(await s.loader.call("triggers.programs", {}, maja), [], "a member sees only their own")
    await assert.rejects(s.loader.call("triggers.pause_program", { id: saved.id }, maja), /no saved program/)
    await assert.rejects(s.loader.call("triggers.program_runs", { id: saved.id }, maja), /no saved program/)
    // Changed through a narrow pass, the new code runs under it, never under the person's whole reach.
    const made = await s.call("agent.make_link", { name: "Narrow" })
    await s.agentDb.query("update links set plugins = $2::jsonb where id = $1", [made.id, JSON.stringify(["triggers"])])
    const scope: Scope = { asPerson: true, id: made.id, name: "Narrow", plugins: ["triggers"] }
    const renamed = await s.execute(`async () => tools.triggers.save_program({ id: ${JSON.stringify(saved.id)}, title: "Renamed" })`, scope)
    assert.equal(renamed.pass, "Settings", "a new title keeps its pass")
    const recoded = await s.execute(`async () => tools.triggers.save_program({ id: ${JSON.stringify(saved.id)}, title: "Renamed", code: "async () => 2" })`, scope)
    assert.equal(recoded.pass, "Narrow", "new code takes the pass that sent it")
  } finally {
    await s.close()
  }
})
