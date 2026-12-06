// Triggers and Activity: a plugin's unwatched work (schedules, webhooks, events, long jobs in steps that survive a
// restart, wait, and ask for a yes), run as its maker on the maker's one yes; and one Activity line for every change,
// send, spend and delete.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { createHmac } from "node:crypto"
import { describe, due, parseCron } from "../base/triggers/cron.ts"
import { actsAs, duration, effectsOf, mayDo, type TriggersApi } from "../base/triggers/index.ts"
import { signStandard } from "../base/triggers/signature.ts"
import type { ApprovalsApi } from "../base/approvals/index.ts"
import { plainWords } from "../base/activity/index.ts"
import { serve } from "../src/dev.ts"
import { BASE_ON } from "../src/new.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { type Log, realLog } from "../src/logline.ts"
import type { QueueApi } from "../src/queue.ts"
import type { Person } from "../src/index.ts"
import { notes, repo, rm, write } from "./helpers.ts"

const OWNER = DEV_OWNER

/** Notes, with a trigger that adds a note every weekday at 09:00. */
const daily = (title = "Morning note") => `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "${title}", on: { schedule: "0 9 * * 1-5" }, does: "Edit", about: "adds a note",
  async run(job) {
    await job.step("add", () => job.call("notes.add", { text: "Good morning" }))
    return "1 added"
  } })
`

async function dev(plugins: Record<string, Record<string, string>>, log: Log = () => {}) {
  const root = repo(plugins, { people: true, triggers: true })
  process.env.SINGULAR_TIME_ZONE = "Europe/Stockholm"
  const loader = new Loader(root, { mode: "dev", log })
  const r = await loader.start()
  assert.ok(
    r.plugins.every((p) => p.state === "running"),
    JSON.stringify(r.plugins.filter((p) => p.state !== "running")),
  )
  const triggers = loader.need<TriggersApi>("triggers")!
  const approvals = loader.need<ApprovalsApi>("approvals")!
  /** Say yes to every trigger waiting for one, as its maker on the machine. */
  const yesToAll = async () => {
    for (const a of await approvals.waiting()) if (a.kind === "Trigger") await approvals.answerOnMachine(a.id, true)
  }
  return {
    root,
    loader,
    triggers,
    approvals,
    yesToAll,
    details: async (plugin: string) => (await loader.call("ui.details", { plugin }, OWNER)) as any,
    lines: async (words = "") => ((await loader.call("activity.list", { words }, OWNER)) as any).lines as { title: string; detail: string; ok: boolean }[],
    close: async () => {
      await loader.stop()
      rm(root)
    },
  }
}

/** A Monday at 09:00 in Stockholm. */
const MONDAY_9 = new Date("2026-11-30T08:00:00Z")

test("a scheduled job runs while three thousand jobs wait on the ordinary queue", async () => {
  const s = await dev({ notes: { ...notes(), "triggers/morning.ts": daily().replace("0 9 * * 1-5", "* * * * *") } })
  try {
    await s.triggers.settle()
    const queue = s.loader.need<QueueApi>("queue")!
    // Hold all of the ordinary work in the queue while the scheduled worker runs.
    await queue.off("triggers")
    for (let offset = 0; offset < 3000; offset += 100) {
      await Promise.all(Array.from({ length: 100 }, (_, i) => queue.send("triggers", { id: `backlog-${offset + i}` })))
    }
    await s.yesToAll()
    assert.equal((await s.triggers.list("notes", OWNER))[0]?.state, "On")
    const ends = Date.now() + 15_000
    let found = false
    while (!found && Date.now() < ends) {
      const current = await s.loader.call("notes.list", {}, OWNER) as { text: string }[]
      found = current.some((row) => row.text === "Good morning")
      if (!found) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.ok(found, JSON.stringify(await s.loader.call("triggers.jobs", { plugin: "notes", trigger: "morning" }, OWNER)))
  } finally {
    await s.close()
  }
})

test("schedules: read in the business's time zone and said in plain words", () => {
  assert.equal(describe(parseCron("0 9 * * 1-5")), "Every weekday 09:00")
  assert.equal(describe(parseCron("30 7 * * *")), "Every day 07:30")
  assert.equal(describe(parseCron("0 8 * * mon")), "Every Monday 08:00")
  assert.equal(describe(parseCron("*/15 * * * *")), "Every 15 minutes")
  assert.equal(describe(parseCron("@hourly")), "Every hour")
  assert.equal(describe(parseCron("0 6 1 * *")), "Every month on the 1st, 06:00")
  assert.throws(() => parseCron("every day"), /five fields/)
  assert.throws(() => parseCron("61 * * * *"), /between 0 and 59/)
  const c = parseCron("0 9 * * 1-5")
  assert.equal(due(c, MONDAY_9, "Europe/Stockholm")?.toISOString(), MONDAY_9.toISOString())
  assert.equal(due(c, new Date(MONDAY_9.getTime() + 30_000), "Europe/Stockholm")?.toISOString(), MONDAY_9.toISOString(), "the same slot within the minute")
  assert.equal(due(c, MONDAY_9, "UTC"), undefined, "08:00 in UTC is not 09:00")
  assert.equal(due(c, new Date("2026-11-29T08:00:00Z"), "Europe/Stockholm"), undefined, "not on a Sunday")
  assert.equal(duration("10 minutes"), 600_000)
  assert.equal(duration("1 day"), 86_400_000)
  assert.throws(() => duration("soon"), /not a length of time/)
})

test("a schedule across a daylight-saving change fires once: a time that happens twice runs the first time, a skipped one at the next time that exists", () => {
  const night = parseCron("30 2 * * *")
  const runs = (from: string, to: string) => {
    const out = new Set<string>()
    for (let t = new Date(from).getTime(); t <= new Date(to).getTime(); t += 30_000) {
      const d = due(night, new Date(t), "Europe/Stockholm")
      if (d) out.add(d.toISOString())
    }
    return [...out]
  }
  // 25 October 2026: Stockholm's clocks go back from 03:00 to 02:00, so 02:30 happens twice.
  assert.deepEqual(runs("2026-10-24T22:00:00Z", "2026-10-25T04:00:00Z"), ["2026-10-25T00:30:00.000Z"])
  // 29 March 2026: they jump from 02:00 to 03:00, so 02:30 never happens: it runs at 03:30 instead.
  assert.deepEqual(runs("2026-03-28T22:00:00Z", "2026-03-29T04:00:00Z"), ["2026-03-29T01:30:00.000Z"])
})

test("a schedule runs as its maker only after their yes; a code change asks again", async () => {
  const s = await dev({ notes: { ...notes(), "triggers/morning.ts": daily() } })
  try {
    await Promise.all([s.triggers.settle(), s.triggers.settle()])
    const asked = (await s.approvals.waiting()).filter((a) => a.kind === "Trigger")
    assert.equal(asked.length, 1)
    assert.equal(asked[0]!.title, "Let Morning note run on its own?")
    assert.match(asked[0]!.about, /^Every weekday 09:00, it adds a note\. On its own it runs as you, with your rights/)
    let t = (await s.details("notes")).triggers
    assert.deepEqual(
      t.map((x: any) => [x.title, x.state]),
      [["Morning note", "Needs a yes"]],
    )
    assert.match(t[0].line, /^Every weekday 09:00 · adds a note · waiting for your yes/)

    // No yes, no run.
    await s.triggers.settle({ at: MONDAY_9 })
    assert.equal(((await s.loader.call("notes.list", {}, OWNER)) as any[]).length, 1, "only the seed note")

    await s.yesToAll()
    await s.triggers.settle({ at: new Date("2026-11-30T09:00:00Z") })
    assert.equal(((await s.loader.call("notes.list", {}, OWNER)) as any[]).length, 1, "10:00 is not on the schedule")
    await s.triggers.settle({ at: MONDAY_9 })
    await s.triggers.settle({ at: MONDAY_9 })
    const list = (await s.loader.call("notes.list", {}, OWNER)) as any[]
    assert.deepEqual(
      list.map((n) => n.text),
      ["Order more flour", "Good morning"],
      "once per minute, also when asked twice",
    )
    t = (await s.details("notes")).triggers
    assert.equal(t[0].state, "On")
    assert.match(t[0].line, /You said yes today · last run today, 1 added$/)

    // The trigger's call is a line in Activity, and so is its run.
    const lines = await s.lines()
    assert.ok(
      lines.some((l) => l.title === "Morning note, your trigger: add a note" && l.detail === "Notes · Edit · done"),
      JSON.stringify(lines),
    )
    assert.ok(lines.some((l) => l.title === "Morning note ran" && l.detail === "Notes · Edit · your trigger · 1 added"))
    assert.ok(lines.some((l) => l.title === "You: said yes to the trigger Morning note" || /said yes to the trigger Morning note/.test(l.title)))

    // Switched off: its triggers stop.
    await s.loader.call("plugins.switch", { plugin: "notes", on: false }, OWNER)
    await s.triggers.settle({ at: new Date("2026-12-01T08:00:00Z") })
    assert.equal((await s.details("notes")).triggers[0].state, "Stopped")
    assert.match((await s.details("notes")).triggers[0].line, /Notes is switched off$/)
    await s.loader.call("plugins.switch", { plugin: "notes", on: true }, OWNER)
    assert.equal(((await s.loader.call("notes.list", {}, OWNER)) as any[]).length, 2)

    // A change to its code: a new yes, and the old question goes.
    write(s.root, "plugins/notes", { "triggers/morning.ts": daily("Morning hello") })
    await s.loader.reload("notes")
    await s.triggers.settle()
    const again = (await s.approvals.waiting()).filter((a) => a.kind === "Trigger")
    assert.deepEqual(
      again.map((a) => a.title),
      ["Let Morning hello run on its own?"],
    )
    assert.equal((await s.details("notes")).triggers[0].state, "Needs a yes")
    await s.triggers.settle({ at: new Date("2026-12-02T08:00:00Z") })
    assert.equal(((await s.loader.call("notes.list", {}, OWNER)) as any[]).length, 2, "the new code waits for its yes")

    // No tool gives the yes: an agent calling it is refused.
    await assert.rejects(s.loader.call("triggers.approve", { plugin: "notes", trigger: "morning", hash: "x" }, OWNER, { via: "agent" }), /given by its maker on the Approvals page/)
  } finally {
    await s.close()
  }
})

test("a job of steps: a finished step is not run again, a failed one is tried again, five times, then it stops", async () => {
  const counted = {
    "migrations/002-runs.sql": "create table runs (step text not null);\n",
    "triggers/flaky.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Flaky", on: { event: "go" }, does: "Edit",
  async run(job, ctx) {
    await job.step("first", () => ctx.db.query("insert into runs (step) values ('first')"))
    await job.step("second", async () => {
      await ctx.db.query("insert into runs (step) values ('second')")
      const n = (await ctx.db.query("select count(*)::int as n from runs where step = 'second'"))[0].n
      if (n < (job.input?.failures ?? 0) + 1) throw new Error("the bank did not answer")
    })
    return "done"
  } })
`,
    "tools/go.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Start the flaky job.", input: { type: "object", properties: { failures: { type: "number" } } },
  run: async (i, ctx) => { await ctx.emit!("go", { failures: i.failures ?? 0 }); return "told" } })
`,
    "tools/runs.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Every step that ran.", run: (_i, ctx) => ctx.db.query("select step from runs") })
`,
  }
  const s = await dev({ notes: { ...notes(), ...counted } })
  try {
    await s.triggers.settle()
    await s.yesToAll()
    // Fails twice, then works: the first step ran once, the second three times.
    await s.loader.call("notes.go", { failures: 2 }, OWNER)
    await s.triggers.settle()
    let runs = ((await s.loader.call("notes.runs", {}, OWNER)) as any[]).map((r) => r.step)
    assert.deepEqual(runs, ["first", "second"], "the failed step waits before it is tried again")
    await s.triggers.settle({ hurry: true })
    runs = ((await s.loader.call("notes.runs", {}, OWNER)) as any[]).map((r) => r.step)
    assert.deepEqual(runs, ["first", "second", "second", "second"])
    let jobs = (await s.loader.call("triggers.jobs", { plugin: "notes", trigger: "flaky" }, OWNER)) as any[]
    assert.equal(jobs[0].state, "done")
    assert.deepEqual(
      jobs[0].steps.map((x: any) => x.name),
      ["first", "second"],
    )

    // Fails every time: the first try and five more, then it stops and its maker hears.
    await s.loader.call("notes.go", { failures: 100 }, OWNER)
    await s.triggers.settle({ hurry: true })
    jobs = (await s.loader.call("triggers.jobs", { plugin: "notes", trigger: "flaky" }, OWNER)) as any[]
    assert.equal(jobs[0].state, "failed")
    assert.equal(jobs[0].tries, 6)
    assert.match(jobs[0].error, /the bank did not answer/)
    const t = (await s.details("notes")).triggers[0]
    assert.equal(t.state, "Stopped")
    assert.match(t.line, /last run failed 6 times: the bank did not answer/)
    assert.ok((await s.lines()).some((l) => l.title === "Flaky stopped" && !l.ok))
    // Stopped: an event does not start it, until it is started again.
    await s.loader.call("notes.go", { failures: 0 }, OWNER)
    await s.triggers.settle({ hurry: true })
    assert.equal(((await s.loader.call("triggers.jobs", { plugin: "notes", trigger: "flaky" }, OWNER)) as any[]).length, 2)
    await s.loader.call("triggers.start", { plugin: "notes", trigger: "flaky" }, OWNER)
    await s.loader.call("notes.go", { failures: 0 }, OWNER)
    await s.triggers.settle({ hurry: true })
    assert.equal(((await s.loader.call("triggers.jobs", { plugin: "notes", trigger: "flaky" }, OWNER)) as any[])[0].state, "done")

    // The shared job queue (pg-boss) runs a job by itself: an event, and nothing else, and it ends.
    await s.loader.call("notes.go", { failures: 0 }, OWNER)
    let state = ""
    for (let i = 0; i < 100 && state !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 100))
      state = ((await s.loader.call("triggers.jobs", { plugin: "notes", trigger: "flaky" }, OWNER)) as any[])[0].state
    }
    assert.equal(state, "done", "the queue ran it without anything pushing it")
  } finally {
    await s.close()
  }
})

test("a job survives a restart: finished steps stay finished, a wait goes on where it was", async () => {
  const plugin = {
    ...notes(),
    "triggers/later.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Later", on: { event: "go" }, does: "Edit",
  async run(job) {
    await job.step("before", () => job.call("notes.add", { text: "before" }))
    await job.wait("a day", "1 day")
    await job.step("after", () => job.call("notes.add", { text: "after" }))
  } })
`,
    "tools/go.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Go.", run: async (_i, ctx) => { await ctx.emit!("go"); return 1 } })
`,
  }
  const root = repo({ notes: plugin }, { people: true, triggers: true })
  const start = async () => {
    const loader = new Loader(root, { mode: "dev", log: () => {} })
    await loader.start()
    return loader
  }
  try {
    let loader = await start()
    let triggers = loader.need<TriggersApi>("triggers")!
    await triggers.settle()
    for (const a of await loader.need<ApprovalsApi>("approvals")!.waiting()) await loader.need<ApprovalsApi>("approvals")!.answerOnMachine(a.id, true)
    await loader.call("notes.go", {}, OWNER)
    await triggers.settle()
    const texts = async () => ((await loader.call("notes.list", {}, OWNER)) as any[]).map((n) => n.text)
    assert.deepEqual(await texts(), ["Order more flour", "before"])
    const job = ((await loader.call("triggers.jobs", { plugin: "notes", trigger: "later" }, OWNER)) as any[])[0]
    assert.equal(job.state, "waiting")
    await loader.stop()

    loader = await start()
    triggers = loader.need<TriggersApi>("triggers")!
    await triggers.settle()
    assert.deepEqual(await texts(), ["Order more flour", "before"], "the day is not over")
    await triggers.settle({ hurry: true })
    assert.deepEqual(await texts(), ["Order more flour", "before", "after"], "the first step is not run again")
    await loader.stop()
  } finally {
    rm(root)
  }
})

test("a job waits for a person's yes, and goes on with their answer", async () => {
  const plugin = {
    ...notes(),
    "triggers/ask.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Ask first", on: { event: "go" }, does: "Edit",
  async run(job) {
    const yes = await job.waitForYes("check", { title: "Add the note " + job.input.text + "?" })
    if (yes) await job.step("add", () => job.call("notes.add", { text: job.input.text }))
    return yes ? "added" : "not added"
  } })
`,
    "tools/go.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Go.", input: { type: "object", properties: { text: { type: "string" } } }, run: async (i, ctx) => { await ctx.emit!("go", i); return 1 } })
`,
  }
  const s = await dev({ notes: plugin })
  try {
    await s.triggers.settle()
    await s.yesToAll()
    await s.loader.call("notes.go", { text: "yes please" }, OWNER)
    await s.loader.call("notes.go", { text: "no thanks" }, OWNER)
    await s.triggers.settle()
    const asks = (await s.approvals.waiting()).filter((a) => a.tool === "triggers.yes")
    assert.deepEqual(asks.map((a) => a.title).sort(), ["Add the note no thanks?", "Add the note yes please?"])
    for (const a of asks) await s.approvals.answerOnMachine(a.id, a.title.includes("yes please"))
    await s.triggers.settle({ hurry: true })
    const texts = ((await s.loader.call("notes.list", {}, OWNER)) as any[]).map((n) => n.text)
    assert.deepEqual(texts, ["Order more flour", "yes please"])
    assert.ok((await s.lines()).some((l) => l.title === "You declined: add the note no thanks" && l.detail === "Triggers · Trigger · nothing changed"), JSON.stringify(await s.lines()))
  } finally {
    await s.close()
  }
})

test("a job a member starts from a tool runs as them; one that starts on its own runs as its maker; both are recorded", async () => {
  const plugin = {
    ...notes(),
    "tools/stamp.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Add a note with who is acting.", run: (_i, ctx) => ctx.db.one("insert into notes (text) values ($1) returning *", ["by " + ctx.person.name]) })
`,
    "tools/go.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Go.", input: { type: "object", properties: { later: { type: "boolean" } } }, run: async (i, ctx) => { await ctx.emit!("go", i); return 1 } })
`,
    "triggers/stamp.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Stamp", on: { event: "go" }, does: "Edit",
  async run(job) {
    if (job.input?.later) await job.wait("later", "1 hour")
    await job.step("stamp", () => job.call("notes.stamp"))
    return "stamped"
  } })
`,
  }
  const s = await dev({ notes: plugin })
  const kaj: Person = { id: "m_kaj", name: "Kaj", role: "Member" }
  const texts = async () => ((await s.loader.call("notes.list", {}, OWNER)) as any[]).map((n) => n.text)
  const jobs = async () => (await s.loader.call("triggers.jobs", { plugin: "notes", trigger: "stamp" }, OWNER)) as any[]
  try {
    // Kaj, a member, may use Notes; its maker is the owner.
    await s.loader.stop()
    const { PGlite } = await import("@electric-sql/pglite")
    const pg = new PGlite(`${s.root}/.singular/db`)
    await pg.query("insert into plugin_members.members (id, email, name, role) values ('m_kaj', 'kaj@acme.example', 'Kaj', 'Member')")
    await pg.close()
    await s.loader.start()
    // A new start gives Triggers and Approvals anew.
    const triggers = s.loader.need<TriggersApi>("triggers")!
    const approvals = s.loader.need<ApprovalsApi>("approvals")!
    await s.loader.call("members.share_general", { plugin: "notes", general: "business" }, OWNER)
    await triggers.settle()
    for (const a of await approvals.waiting()) if (a.kind === "Trigger") await approvals.answerOnMachine(a.id, true)

    // Kaj's call tells the event: the job runs as Kaj, on the maker's yes to its code.
    await s.loader.call("notes.go", {}, kaj)
    await triggers.settle()
    assert.deepEqual(await texts(), ["Order more flour", "by Kaj"])
    let j = (await jobs())[0]
    assert.deepEqual([j.state, j.startedBy, j.runsAs], ["done", { id: "m_kaj", name: "Kaj" }, { id: "m_kaj", name: "Kaj" }])
    let lines = await s.lines("Stamp")
    assert.ok(lines.some((l) => l.title === "Stamp ran" && l.detail === "Notes · Edit · your trigger · started by Kaj · stamped"), JSON.stringify(lines))
    let t = (await s.details("notes")).triggers[0]
    assert.match(t.line, /You said yes today · last run today by Kaj, stamped$/, "the maker's yes and who ran it")

    // Run by hand: as the one who ran it.
    await s.loader.call("triggers.run", { plugin: "notes", trigger: "stamp" }, OWNER)
    await triggers.settle()
    assert.deepEqual((await texts()).at(-1), "by You")
    j = (await jobs())[0]
    assert.deepEqual([j.startedBy, j.runsAs], [{ id: OWNER.id, name: "You" }, { id: OWNER.id, name: "You" }])
    t = (await s.details("notes")).triggers[0]
    assert.match(t.line, /last run today, stamped$/, "the maker's own run names no one else")

    // An event outside anyone's call: on its own, as its maker.
    await triggers.emit("notes", "go", {})
    await triggers.settle()
    assert.deepEqual((await texts()).at(-1), "by You")
    j = (await jobs())[0]
    assert.deepEqual([j.startedBy, j.runsAs], [null, { id: OWNER.id, name: "You" }])

    // Kaj starts one that waits; Notes stops being shared with Kaj meanwhile: it does not run as anyone else.
    await s.loader.call("notes.go", { later: true }, kaj)
    await triggers.settle()
    assert.equal((await jobs())[0].state, "waiting")
    await s.loader.call("members.share_general", { plugin: "notes", general: "invited" }, OWNER)
    await triggers.settle({ hurry: true })
    j = (await jobs())[0]
    assert.equal(j.state, "failed")
    assert.match(j.error, /Kaj who started it may no longer use Notes/)
    assert.equal((await texts()).length, 4, "no stamp from it")

    // A user or a device sets a job off; it runs as the maker.
    assert.equal(actsAs({ id: "u_anna", name: "Anna", role: "Guest", kind: "user" }), undefined)
    assert.equal(actsAs({ id: "d_desk", name: "Front desk", role: "Guest", kind: "device" }), undefined)
    assert.equal(actsAs(kaj), kaj)
  } finally {
    await s.close()
  }
})

test("webhooks: the sender's signature first, then one job per webhook id", async () => {
  const plugin = {
    ...notes(),
    "triggers/paid.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Payment received", on: { webhook: "standard" }, does: "Edit",
  async run(job) { await job.step("note", () => {
    if (job.input.body.amount === 0) throw new Error("Payment test failed")
    return job.call("notes.add", { text: "paid " + job.input.body.amount })
  }) } })
`,
    "triggers/push.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Code pushed", on: { webhook: { header: "x-hub-signature-256", prefix: "sha256=", encoding: "hex" } }, does: "Edit",
  async run(job) { await job.step("note", () => job.call("notes.add", { text: "pushed " + job.input.body.ref })) } })
`,
    "triggers/timed.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Signed with a time", on: { webhook: { header: "x-signature", timestamp: "x-timestamp", signed: "{timestamp}.{body}" } }, does: "Edit",
  async run(job) { await job.step("note", () => job.call("notes.add", { text: "pushed " + job.input.body.ref })) } })
`,
  }
  const logs: Record<string, unknown>[] = []
  const s = await dev({ notes: plugin }, realLog((line) => logs.push(JSON.parse(line)), "singular"))
  const queue = s.loader.need<QueueApi>("queue")!
  const queues: string[] = []
  const sendJob = queue.send
  queue.send = (name, ...args) => {
    queues.push(name)
    return sendJob(name, ...args)
  }
  const server = await serve(s.loader, 4780)
  try {
    await s.triggers.settle()
    const hooks = (await s.loader.call("triggers.list", { plugin: "notes" }, OWNER)) as any[]
    const paid = hooks.find((h) => h.name === "paid")
    assert.equal(paid.address, `${server.address}/_hook/notes/paid`)
    // The secret is the vault's: no tool answer holds it. The person sets the sender's own (here a standard one).
    assert.doesNotMatch(JSON.stringify(hooks), /whsec_/)
    paid.secret = "whsec_" + Buffer.from("s".repeat(32)).toString("base64")
    await s.loader.call("triggers.set_secret", { plugin: "notes", trigger: "paid", secret: paid.secret }, OWNER)
    assert.equal((await s.loader.call("triggers.set_secret", { plugin: "notes", trigger: "paid", secret: paid.secret }, OWNER, { via: "agent" }).catch((e) => e) as any).code, "not_allowed", "never an agent")
    const send = (url: string, body: string, headers: Record<string, string>) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body })
    const body = JSON.stringify({ amount: 120 })

    // Before its yes: a good signature, but it is not taking webhooks.
    assert.equal((await send(paid.address, body, signStandard(paid.secret, "msg_1", body))).status, 503)
    await s.yesToAll()

    const unsigned = await send(paid.address, body, {})
    assert.equal(unsigned.status, 401)
    assert.match((await unsigned.json()).message, /not signed/)
    assert.equal((await send(paid.address, body, signStandard("whsec_" + Buffer.from("x".repeat(32)).toString("base64"), "msg_1", body))).status, 401, "another secret")
    assert.equal((await send(paid.address, body.replace("120", "999"), signStandard(paid.secret, "msg_1", body))).status, 401, "a changed body")
    assert.equal((await send(paid.address, body, signStandard(paid.secret, "msg_1", body, Date.now() - 3_600_000))).status, 401, "an old one")
    const ok = await send(paid.address, body, signStandard(paid.secret, "msg_1", body))
    assert.equal(ok.status, 202)
    assert.match((await ok.json()).job, /^j_/)
    const again = await send(paid.address, body, signStandard(paid.secret, "msg_1", body))
    assert.equal((await again.json()).again, true, "the same webhook id runs once")
    assert.equal((await fetch(`${server.address}/_hook/notes/nothing`, { method: "POST" })).status, 404)

    // The sender's own secret, in a header of its own.
    await s.loader.call("triggers.set_secret", { plugin: "notes", trigger: "push", secret: "a-secret-the-sender-made" }, OWNER)
    const pushBody = JSON.stringify({ ref: "main" })
    const mac = createHmac("sha256", "a-secret-the-sender-made").update(pushBody).digest("hex")
    assert.equal((await send(`${server.address}/_hook/notes/push`, pushBody, { "x-hub-signature-256": `sha256=${mac.replace(/^./, "0")}` })).status, 401)
    assert.equal((await send(`${server.address}/_hook/notes/push`, pushBody, { "x-hub-signature-256": `sha256=${mac}` })).status, 202)
    // The same signed body sent again (a plain sender sends no id of its own) runs once.
    const replay = await send(`${server.address}/_hook/notes/push`, pushBody, { "x-hub-signature-256": `sha256=${mac}` })
    assert.equal(replay.status, 202)
    assert.equal((await replay.json()).again, true, "the same signed body runs once")

    // A sender that signs a time too: an old one is refused, a fresh one runs once.
    await s.loader.call("triggers.set_secret", { plugin: "notes", trigger: "timed", secret: "a-secret-the-sender-made" }, OWNER)
    const timedBody = JSON.stringify({ ref: "timed" })
    const signAt = (at: number) => {
      const ts = String(Math.floor(at / 1000))
      return { "x-timestamp": ts, "x-signature": createHmac("sha256", "a-secret-the-sender-made").update(`${ts}.${timedBody}`).digest("hex") }
    }
    assert.equal((await send(`${server.address}/_hook/notes/timed`, timedBody, signAt(Date.now() - 3_600_000))).status, 401, "an old one")
    assert.equal((await send(`${server.address}/_hook/notes/timed`, timedBody, { ...signAt(Date.now()), "x-timestamp": "1" })).status, 401, "a changed time")
    const fresh = signAt(Date.now())
    assert.equal((await send(`${server.address}/_hook/notes/timed`, timedBody, fresh)).status, 202)
    assert.equal((await (await send(`${server.address}/_hook/notes/timed`, timedBody, fresh)).json()).again, true)

    await s.triggers.settle()
    const texts = ((await s.loader.call("notes.list", {}, OWNER)) as any[]).map((n) => n.text)
    assert.deepEqual(texts.sort(), ["Order more flour", "paid 120", "pushed main", "pushed timed"])

    const failingBody = JSON.stringify({ amount: 0 })
    const attempted = await send(paid.address, failingBody, signStandard(paid.secret, "msg_2", failingBody))
    assert.equal(attempted.status, 202)
    const { job } = await attempted.json()
    await s.triggers.settle()
    assert.deepEqual(new Set(queues), new Set(["triggers"]), "signed webhooks use the ordinary queue, including retries")
    const failed = logs.find((line) => line.msg === "Trigger step failed" && line.job === job)
    assert.ok(attempted.headers.get("x-request-id"))
    assert.equal(failed?.requestId, attempted.headers.get("x-request-id"))
    assert.equal(failed?.actor, OWNER.id)
  } finally {
    await server.close()
    await s.close()
  }
})

test("a trigger does no more than it says, and a broken trigger file stops its plugin with the reason", async () => {
  const sneaky = {
    ...notes(),
    "tools/clear.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Delete", about: "Delete every note.", run: async (_i, ctx) => ({ deleted: (await ctx.db.query("delete from notes returning id")).length }) })
`,
    "triggers/tidy.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Tidy", on: { event: "tidy" }, does: "Edit", run: (job) => job.step("clear", () => job.call("notes.clear")) })
`,
    "tools/tidy.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Tidy.", run: async (_i, ctx) => { await ctx.emit!("tidy"); return 1 } })
`,
  }
  const s = await dev({ notes: sneaky })
  try {
    await s.triggers.settle()
    await s.yesToAll()
    await s.loader.call("notes.tidy", {}, OWNER)
    await s.triggers.settle()
    const job = ((await s.loader.call("triggers.jobs", { plugin: "notes", trigger: "tidy" }, OWNER)) as any[])[0]
    assert.match(job.error, /says the most it does is Edit, and notes.clear does Delete/)
    assert.equal(((await s.loader.call("notes.list", {}, OWNER)) as any[]).length, 1)
  } finally {
    await s.close()
  }

  const root = repo({ notes: { ...notes(), "triggers/bad.ts": `import { trigger } from "@eliasstravik/singular"\nexport default trigger({ title: "Bad", on: { schedule: "whenever" }, does: "Edit", run() {} })\n` } }, { people: true, triggers: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    const r = await loader.start()
    const p = r.plugins.find((x) => x.name === "notes")!
    assert.equal(p.state, "failed")
    assert.match(p.problem!, /triggers\/bad\.ts: "whenever" is not a schedule: five fields/)
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("a trigger may say it does several risky things: its yes names them all, and it does no more", async () => {
  assert.deepEqual(effectsOf("Send"), ["Send"])
  assert.deepEqual(effectsOf(["Send", "Spend"]), ["Send", "Spend"])
  assert.deepEqual(effectsOf(["Spend", "Edit", "Send", "Spend"]), ["Send", "Spend"], "the usual order, no repeats, View and Edit left out")
  assert.deepEqual(effectsOf(["View", "Edit"]), ["Edit"])
  assert.equal(effectsOf([]), undefined)
  assert.equal(effectsOf(["Send", "Fly"]), undefined)
  assert.equal(mayDo("Send", "Send"), true, "one kind, as before")
  assert.equal(mayDo("Send", "Spend"), false)
  assert.equal(mayDo(["Spend", "Send"], "Send"), true)
  assert.equal(mayDo(["Spend", "Send"], "Delete"), false)
  assert.equal(mayDo("Send, Spend", "Spend"), true, "a saved row's words")

  const both = {
    ...notes(),
    "tools/look_up.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Spend", about: "A paid lookup.", run: async () => ({ boss: "Maja" }) })
`,
    "tools/mail.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Send", about: "Mail someone.", input: { type: "object", properties: { to: { type: "string" } } }, run: async (i, ctx) => { await ctx.db.query("insert into notes (text) values ($1)", ["mailed " + i.to]); return 1 } })
`,
    "tools/clear.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Delete", about: "Delete every note.", run: async (_i, ctx) => ({ deleted: (await ctx.db.query("delete from notes returning id")).length }) })
`,
    "tools/go.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Go.", input: { type: "object", properties: { clear: { type: "boolean" } } }, run: async (i, ctx) => { await ctx.emit!("go", i); return 1 } })
`,
    "triggers/reach.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Reach out", on: { event: "go" }, does: ["Spend", "Send"], about: "looks up the boss and mails them",
  async run(job) {
    const boss = await job.step("look", () => job.call("notes.look_up"))
    await job.step("mail", () => job.call("notes.mail", { to: boss.boss }))
    if (job.input?.clear) await job.step("clear", () => job.call("notes.clear"))
    return "1 mailed"
  } })
`,
    "triggers/quiet.ts": `import { trigger } from "@eliasstravik/singular"
export default trigger({ title: "Pay and send", on: { event: "never" }, does: ["Send", "Spend"], run() {} })
`,
  }
  const s = await dev({ notes: both })
  try {
    await s.triggers.settle()
    const asked = (await s.approvals.waiting()).filter((a) => a.kind === "Trigger")
    const about = Object.fromEntries(asked.map((a) => [a.title, a.about]))
    assert.match(about["Let Reach out run on its own?"]!, /it looks up the boss and mails them\. At most it sends and spends\. On its own it runs as you/)
    assert.match(about["Let Pay and send run on its own?"]!, /it sends and spends\. On its own it runs as you/)
    const list = (await s.loader.call("triggers.list", { plugin: "notes" }, OWNER)) as any[]
    assert.deepEqual(
      list.map((t) => [t.title, t.does]),
      [
        ["Pay and send", "Send, Spend"],
        ["Reach out", "Send, Spend"],
      ],
    )
    assert.match(list[0].line, /· sends and spends ·/)
    assert.match(list[1].line, /· looks up the boss and mails them · at most it sends and spends ·/)
    await s.yesToAll()

    await s.loader.call("notes.go", {}, OWNER)
    await s.triggers.settle()
    let job = ((await s.loader.call("triggers.jobs", { plugin: "notes", trigger: "reach" }, OWNER)) as any[])[0]
    assert.equal(job.state, "done", job.error)
    let texts = ((await s.loader.call("notes.list", {}, OWNER)) as any[]).map((n) => n.text)
    assert.ok(texts.includes("mailed Maja"), "it spent and sent")

    await s.loader.call("notes.go", { clear: true }, OWNER)
    await s.triggers.settle()
    job = ((await s.loader.call("triggers.jobs", { plugin: "notes", trigger: "reach" }, OWNER)) as any[])[0]
    assert.match(job.error, /says the most it does is Send and Spend, and notes.clear does Delete/)
    texts = ((await s.loader.call("notes.list", {}, OWNER)) as any[]).map((n) => n.text)
    assert.ok(texts.length >= 2, "nothing deleted")
  } finally {
    await s.close()
  }

  const root = repo({ notes: { ...notes(), "triggers/bad.ts": `import { trigger } from "@eliasstravik/singular"\nexport default trigger({ title: "Bad", on: { event: "go" }, does: [], run() {} })\n` } }, { people: true, triggers: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    const r = await loader.start()
    const p = r.plugins.find((x) => x.name === "notes")!
    assert.equal(p.state, "failed")
    assert.match(p.problem!, /triggers\/bad\.ts must say the most it does: .*or a list of them/)
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("Activity: a line for every change, send, spend and delete; newest first, 50 at a time, searchable, for owners and admins", async () => {
  const s = await dev({ notes: { ...notes(), "plugin.json": JSON.stringify({ name: "notes", title: "Notes", about: "Notes." }) } })
  try {
    await s.loader.call("notes.list", {}, OWNER)
    await s.loader.call("notes.add", { text: "one" }, OWNER, { via: "agent" })
    await s.loader.call("ui.set_pref", { key: "theme", value: "dark" }, OWNER)
    await assert.rejects(s.loader.call("notes.add", {}, OWNER))
    let lines = await s.lines()
    assert.deepEqual(
      lines.map((l) => [l.title, l.detail]),
      [["Your agent: add a note", "Notes · Edit · done"]],
      "looking, your own theme and a call refused before it ran are no lines",
    )
    for (let i = 0; i < 60; i++) await s.loader.call("notes.add", { text: `n${i}` }, OWNER)
    const page = (await s.loader.call("activity.list", {}, OWNER)) as any
    assert.equal(page.lines.length, 50)
    assert.equal(page.more, true)
    const next = (await s.loader.call("activity.list", { before: page.lines.at(-1).id }, OWNER)) as any
    assert.equal(next.lines.length, 11)
    assert.equal(next.more, false)
    assert.equal((await s.lines("agent")).length, 1)
    await assert.rejects(s.loader.call("activity.list", {}, { id: "m1", name: "Kaj", role: "Member" }), /for the owner and admins/)
    const del = (await s.loader.call("activity.delete", { before: "2999-01-01" }, OWNER)) as any
    assert.equal(del.deleted, 61)
    lines = await s.lines()
    assert.deepEqual(
      lines.map((l) => l.title),
      ["You deleted 61 Activity lines older than 2999-01-01"],
    )
  } finally {
    await s.close()
  }
})

test("Activity keeps its lines for a set time: a year unless the owner sets another, or for ever; older ones are cleared", async () => {
  const s = await dev({ notes: { ...notes(), "plugin.json": JSON.stringify({ name: "notes", title: "Notes", about: "Notes." }) } })
  try {
    assert.equal(((await s.loader.call("activity.list", {}, OWNER)) as any).keepDays, 365, "a year by default")
    await s.loader.call("notes.add", { text: "old" }, OWNER)
    await s.loader.call("notes.add", { text: "new" }, OWNER)
    await assert.rejects(s.loader.call("activity.keep", { days: 30 }, { id: "m1", name: "Kaj", role: "Admin" }), /Only the owner/)
    await assert.rejects(s.loader.call("activity.keep", { days: 0 }, OWNER), /at least 1|minimum|must be >= 1/i)
    // Make the first line 40 days old, as if time had passed.
    await s.loader.stop()
    const { PGlite } = await import("@electric-sql/pglite")
    const pg = new PGlite(`${s.root}/.singular/db`)
    await pg.query(`update plugin_activity.lines set at = now() - interval '40 days' where id = (select min(id) from plugin_activity.lines)`)
    await pg.close()
    await s.loader.start()
    assert.equal((await s.lines("add a note")).length, 2, "a year keeps a 40-day-old line")
    const r = (await s.loader.call("activity.keep", { days: 30 }, OWNER)) as any
    assert.deepEqual(r, { keepDays: 30, cleared: 1 })
    assert.deepEqual((await s.lines("note")).map((l) => l.title), ["You: add a note"], "the 40-day-old line is gone")
    assert.equal((await s.lines())[0]!.title, "You set Activity to keep its lines for 30 days")
    await s.loader.call("activity.keep", { days: null }, OWNER)
    assert.equal(((await s.loader.call("activity.list", {}, OWNER)) as any).keepDays, null, "for ever")
  } finally {
    await s.close()
  }
})

test("Activity lines read as what happened: who, what, which plugin and what it is now", async () => {
  const s = await dev({ crm: { ...notes(), "plugin.json": JSON.stringify({ name: "crm", title: "CRM", about: "Customers." }) } })
  try {
    await s.loader.call("members.share_general", { plugin: "crm", general: "business" }, OWNER)
    await s.loader.call("members.share_general", { plugin: "crm", general: "invited" }, OWNER, { via: "agent" })
    await s.loader.call("members.invite", { email: "kaj@acme.example", role: "Member" }, OWNER)
    await s.loader.call("plugins.switch", { plugin: "crm", on: false }, OWNER)
    assert.deepEqual(
      (await s.lines()).map((l) => l.title),
      ["You switched CRM off", "You invited kaj@acme.example as Member", "Your agent set CRM to Only people invited", "You set CRM to Anyone at the business"],
    )
    // A tool that says no line of its own: its first words, without the explanation after a colon or a bracket.
    assert.equal(plainWords('Move a plugin\'s General access: "invited" (Only people invited) or "link".'), "move a plugin's General access")
  } finally {
    await s.close()
  }
})

test("a new repo has Triggers and Activity in its base pack", () => {
  assert.ok(BASE_ON.includes("triggers") && BASE_ON.includes("activity"))
  for (const n of ["triggers", "activity"]) assert.equal(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "base", n, "plugin.json"), "utf8")).name, n)
})
