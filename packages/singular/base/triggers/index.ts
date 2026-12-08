// Triggers: work that runs unwatched, inside Singular, with the work list in this plugin's own tables. A plugin's
// triggers/ folder holds one file per trigger: what starts it (a schedule, a webhook, an event), the most it does, and
// its work as a job of named steps. A finished step is not run again after a restart; a failed one is tried again
// with growing waits, five times, then it stops and a line in Activity says why. A job may wait for a time.
// A trigger runs once its code is in the repo (merged, or saved by its maker): nothing waits for a yes. A job a
// member starts from a tool (a run by hand, or an event their call tells) runs as that member, with their rights, and
// records who started it; one that starts on its own (a schedule, a webhook, an event outside anyone's call, or one a
// user or a device set off) runs as the maker. When and where a job runs is the shared job queue's (pg-boss, need("queue")): each start, retry
// or end of a wait is a queue job for that time, which wakes one box at once. The job's steps and its record stay in
// this plugin's own tables, and the box that runs it claims its row first (`for update skip locked`), so several boxes
// on one database never run a job twice; a claim is renewed while the job runs, and a job whose box stopped renewing
// it is sent again. A schedule's minute is one job, however many boxes see it (a unique slot). A long job (10,000 rows)
// works in slices (job.slices, job.each): each slice's end is kept, and every half minute it steps aside, back on the
// queue behind what waits, so it never holds a place for long and no queue job outlasts the queue's 15 minutes.
import { isoDay } from "../../src/i18n.ts"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import type http from "node:http"
import path from "node:path"
import { brand } from "../../src/brand.ts"
import { alertOut } from "../../src/alert.ts"
import { logActor, requestLog } from "../../src/logline.ts"
import { type Db, DOES, type Does, type Job, type Person, plugin, type PluginInfo, Refusal, type Schema, type TriggerDef } from "../../src/index.ts"
import { sendJson } from "../../src/page.ts"
import { type Cron, CronError, describe, due as dueAt, parseCron } from "./cron.ts"
import { type Signature, signatureProblem, verify } from "./signature.ts"
import type { QueueApi } from "../../src/queue.ts"
import { smallSecrets } from "../../src/vault.ts"
import { readConfig } from "../../src/config.ts"
import type { ConnectionApi } from "../agent/index.ts"
import type { Scope } from "../agent/scope.ts"

/** A webhook's secret, by name in the vault. */
const hookName = (plugin: string, trigger: string) => `hook:${plugin}/${trigger}`

/** Saved programs' jobs and webhooks go under this plugin's own name: /_hook/triggers/<id>. */
const SELF = "triggers"
/** At most this many saved programs a person. */
const SAVED_MAX = 50
/** A saved program, as its table keeps it. */
type Saved = { id: string; title: string; kind: "schedule" | "webhook"; spec: string; time_zone: string | null; code: string; member: string; link: string | null; scope: Scope; pass_name: string | null; state: "on" | "paused" | "stopped"; stopped_why: string | null; made_at: string; changed_at: string; last_at: string | null; last_ok: boolean | null; last_note: string | null }

/** Tries for a failing step: the first, then five more, waiting longer each time. */
export const RETRIES = 5
const WAIT_S = (n: number) => 15 * 4 ** (n - 1)
/** At most this many jobs run at once. */
const AT_ONCE = 4
/**
 * A long job's turn: after this long (half a minute; SINGULAR_JOB_TURN_MS for tests) it steps aside between two slices,
 * back on the queue behind what waits, so four long jobs never hold every place, and no queue job comes near the
 * queue's own 15 minutes.
 */
const turn = () => Number(process.env.SINGULAR_JOB_TURN_MS) || 30_000
/** Where a slice stopped, as JSON: small. */
const AT_LIMIT = 10_000
/** A list's slice: 100 items by default, at most this many. */
const SLICE_MAX = 10_000
const BODY_LIMIT = 1024 * 1024
/** The shared queue's name for this plugin's jobs. */
const QUEUE = "triggers"
const SCHEDULES = "trigger-schedules"

type Def = Omit<TriggerDef, "does"> & { does: string; effects: Does[]; name: string; plugin: string; hash: string; kind: "schedule" | "webhook" | "event"; spec: string; cron?: Cron; signature?: Signature; event?: string }

type Row = {
  plugin: string
  name: string
  title: string
  kind: string
  spec: string
  does: string
  hash: string
  state: "on" | "stopped"
  stopped_why: string | null
  secret: string | null
  last_at: string | null
  last_ok: boolean | null
  last_note: string | null
  last_by: Starter | null
}

/** Who a job runs as, kept with it. */
type Starter = { id: string; name: string; role: Person["role"]; kind?: Person["kind"] }

type JobRow = { id: string; plugin: string; trigger: string; slot: string | null; input: unknown; started_by?: Starter | null; state: string; run_at: string; tries: number; error: string | null; note: string | null; made_at: string; done_at: string | null; claimed_by?: string | null; claimed_at?: string | null; request_id: string | null }

/** This box's name on claims: different for every start. */
const BOX = `${process.pid}-${randomBytes(4).toString("hex")}`
/** A running job's claim is renewed every tick; one not renewed for this long is taken up by another box. */
const CLAIM_STALE = "2 minutes"

type People = {
  person: (id: string) => Promise<Person | undefined>
  makerOf: (plugin: string) => Promise<Person | undefined>
  mayUse: (person: Person, plugin: string) => Promise<boolean>
}
type ActivityApi = { write: (l: { title: string; detail: string; plugin?: string; member?: string; ok?: boolean }) => Promise<void> }

/** What Triggers offers the other plugins' code, as need("triggers"). */
export type TriggersApi = {
  /** A plugin's triggers as its Details page lists them, for a person who may open it. */
  list: (plugin: string, person: Person) => Promise<TriggerView[]>
  /** A trigger's name in words, from "plugin.name". */
  title: (id: string) => string | undefined
  /** Do now what the clock would do soon: start due schedules (at `at`), run due jobs to their next wait. For tests and checks. */
  settle: (opts?: { at?: Date; hurry?: boolean }) => Promise<void>
  /** Tell an event, as a plugin's code outside a tool call would (jobs run as each trigger's maker), or as a member's call would with `person` (they run as them). */
  emit: (plugin: string, event: string, data?: unknown, person?: Person) => Promise<void>
  /** Hear every event a plugin tells (plugin.event): for events to agents. */
  onEvent: (fn: (plugin: string, event: string, data: unknown) => void) => void
  /** Every trigger, for singular audit: what starts it, the most it does, and a webhook's signature. */
  audit: () => Promise<{ plugin: string; name: string; title: string; kind: string; does: string; state: string; signature?: string; signedTime?: boolean }[]>
}

export type TriggerView = { name: string; title: string; kind: string; line: string; state: "On" | "Stopped"; does: string; address?: string; secret?: string }

/** Thrown inside a job to stop it until a time: a wait, a step to run with new code, Singular stopping. */
class Pause {
  until: Date
  constructor(until: Date) {
    this.until = until
  }
}

/** "10 minutes", "2 hours", "1 day", "3 weeks", or milliseconds. */
export function duration(d: string | number): number {
  if (typeof d === "number" && Number.isFinite(d) && d >= 0) return d
  const m = /^\s*(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hours?|d|days?|w|weeks?)\s*$/i.exec(String(d))
  if (!m) throw new Error(`"${d}" is not a length of time: say "10 minutes", "2 hours", "1 day" or "3 weeks".`)
  const n = Number(m[1])
  const u = m[2]!.toLowerCase()[0]!
  return n * ({ s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as Record<string, number>)[u]!
}

/** "Maja's", or "your" for the person in dev, who is called You. */
export const whose = (name: string) => (name === "You" ? "your" : `${name}'s`)

const DOES_WORDS: Record<string, string> = { View: "only looks", Edit: "changes data", Send: "sends", Spend: "spends", Delete: "deletes" }

/** The member a job a person started runs as; a user or a device sets a job off, and it runs as its maker. */
export const actsAs = (p: Person | undefined): Person | undefined => (p && (p.kind ?? "member") === "member" ? p : undefined)
const starterOf = (p: Person): Starter => ({ id: p.id, name: p.name, role: p.role, ...(p.kind ? { kind: p.kind } : {}) })

/** "a", "a and b", "a, b and c". */
const and = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`)

/**
 * What a trigger says it does, as a list in the usual order without repeats: "Send" or ["Spend", "Send"]. View and
 * Edit leave a list that has a send, spend or delete, as they are always allowed; undefined when it is not one.
 */
export function effectsOf(does: unknown): Does[] | undefined {
  const list = Array.isArray(does) ? does : [does]
  if (!list.length || list.some((x) => !DOES.includes(x))) return undefined
  const out = DOES.filter((x) => list.includes(x))
  const risky = out.filter((x) => x !== "View" && x !== "Edit")
  return risky.length ? risky : [out.at(-1)!]
}

/** What it does, in words: "sends", "sends and spends", "changes data". */
const doesWords = (effects: readonly string[]) => and(effects.map((x) => DOES_WORDS[x]!))

/** Its own words for what it does, then every send, spend or delete it may do; or those words alone. */
const doesLine = (d: { about?: string; effects: readonly string[] }, glue: string) => {
  const about = d.about?.trim()
  const risky = d.effects.filter((x) => x !== "View" && x !== "Edit")
  return about ? `${about}${risky.length ? `${glue}${doesWords(risky)}` : ""}` : doesWords(d.effects)
}

/**
 * Whether a trigger that says it does `most` (one kind, or a list) may run a tool that does `does`: looking and
 * changing data always; a send, spend or delete only when it said so.
 */
export const mayDo = (most: string | readonly string[], does: string) => does === "View" || does === "Edit" || (typeof most === "string" ? most.split(/,\s*/) : most).includes(does)

let shutdown: (() => Promise<void>) | undefined

export default plugin({
  async stop() {
    await shutdown?.()
    shutdown = undefined
  },
  async start(ctx) {
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const small = smallSecrets(ctx.dataDir)
    const business = () => {
      try {
        return readConfig(ctx.root).name
      } catch {
        return brand.name
      }
    }
    const people = () => ctx.need<People>("people")
    const activity = () => ctx.need<ActivityApi>("activity")
    const isOff = async (name: string) => (await ctx.need<{ isOff: (p: string) => Promise<boolean> }>("plugins")?.isOff(name)) ?? false
    const timeZone = async () => (await ctx.need<{ timeZone: () => Promise<string> }>("hosting")?.timeZone()) || process.env.SINGULAR_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
    const titleOf = (name: string) => ctx.plugins().find((p) => p.name === name)?.title ?? name
    const newId = () => "j_" + randomBytes(9).toString("base64url")

    /** The triggers each running plugin has, as last loaded, and a count that moves on every load. */
    const defs = new Map<string, Map<string, Def>>()
    const generation = new Map<string, number>()
    const running = new Map<string, Promise<void>>()
    let stopping = false

    const def = (p: string, n: string) => defs.get(p)?.get(n)
    const row = (p: string, n: string) => db().one<Row>("select * from triggers where plugin = $1 and name = $2", [p, n])
    const makerOf = async (p: string): Promise<Person | undefined> => {
      const pp = people()
      if (!pp) return { id: "owner", name: "You", role: "Owner" }
      return pp.makerOf(p)
    }

    // ---------- reading a plugin's triggers/ folder ----------

    const read = async (p: PluginInfo): Promise<Map<string, Def>> => {
      const out = new Map<string, Def>()
      const dir = path.join(p.dir, "triggers")
      if (!p.dir || !fs.existsSync(dir)) return out
      for (const f of fs.readdirSync(dir).sort()) {
        const m = /^([a-z][a-z0-9_-]*)\.(ts|js|mjs)$/.exec(f)
        if (!m || f.endsWith(".d.ts") || /\.test\./.test(f)) continue
        const file = path.join(dir, f)
        const where = `triggers/${f}`
        const d = (await ctx.importFresh(file, p.dir)).default as TriggerDef | undefined
        if (!d || typeof d.run !== "function") throw new Error(`${where} has no default export with a run function. Write: export default trigger({ title, on, does, run })`)
        if (typeof d.title !== "string" || !d.title.trim()) throw new Error(`${where} needs a "title": its name in a few words, like "Remind late payers".`)
        const effects = effectsOf(d.does)
        if (!effects) throw new Error(`${where} must say the most it does: ${DOES.join(", ")}, or a list of them, like ["Spend", "Send"].`)
        const on = d.on as Record<string, unknown> | undefined
        const keys = on && typeof on === "object" ? Object.keys(on) : []
        if (keys.length !== 1 || !["schedule", "webhook", "event"].includes(keys[0]!)) throw new Error(`${where} needs "on": { schedule: "0 9 * * 1-5" }, { webhook: "standard" } or { event: "paid" }.`)
        const kind = keys[0] as Def["kind"]
        const base: Def = { ...d, does: effects.join(", "), effects, name: m[1]!, plugin: p.name, hash: createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 16), kind, spec: "" }
        if (kind === "schedule") {
          try {
            base.cron = parseCron(String(on!.schedule))
          } catch (e) {
            throw new Error(`${where}: ${e instanceof CronError ? e.message : e}`)
          }
          base.spec = base.cron.text
        } else if (kind === "webhook") {
          const problem = signatureProblem(on!.webhook)
          if (problem) throw new Error(`${where}: ${problem}`)
          base.signature = on!.webhook === true ? "standard" : (on!.webhook as Signature)
          base.spec = JSON.stringify(base.signature)
        } else {
          const e = String(on!.event ?? "")
          if (!/^([a-z][a-z0-9-]*\.)?[a-z][a-z0-9_-]*$/.test(e)) throw new Error(`${where}: "on.event" names an event: "paid" for this plugin's own, "invoices.paid" for another plugin's.`)
          base.event = e.includes(".") ? e : `${p.name}.${e}`
          base.spec = base.event
        }
        out.set(base.name, base)
      }
      return out
    }

    // Every plugin, as it loads and each time it reloads: its triggers are read and recorded. A broken trigger file
    // stops the plugin loading, with the reason, as a broken tool does.
    ctx.onLoad(async (p) => {
      const found = await read(p)
      generation.set(p.name, (generation.get(p.name) ?? 0) + 1)
      if (!found.size) {
        defs.delete(p.name)
        return
      }
      defs.set(p.name, found)
      for (const d of found.values()) {
        await db().query(
          `insert into triggers (plugin, name, title, kind, spec, does, hash, secret) values ($1, $2, $3, $4, $5, $6, $7, $8)
           on conflict (plugin, name) do update set title = excluded.title, kind = excluded.kind, spec = excluded.spec, does = excluded.does, hash = excluded.hash,
             state = case when triggers.hash <> excluded.hash then 'on' else triggers.state end,
             stopped_why = case when triggers.hash <> excluded.hash then null else triggers.stopped_why end`,
          [p.name, d.name, d.title.slice(0, 120), d.kind, d.spec, d.does, d.hash, null],
        )
        // A webhook's secret is made in the vault, which checks signatures; the table never holds it.
        if (d.kind === "webhook") {
          const old = await db().one<{ secret: string | null }>("select secret from triggers where plugin = $1 and name = $2", [p.name, d.name])
          if (old?.secret) {
            if (!(await small.has(hookName(p.name, d.name)))) await small.set(hookName(p.name, d.name), old.secret)
            await db().query("update triggers set secret = null where plugin = $1 and name = $2", [p.name, d.name])
          }
          await small.make(hookName(p.name, d.name), "whsec")
        }
      }
      wake()
    })

    const whenWords = (d: Pick<Def, "kind" | "cron" | "event" | "plugin" | "name">) =>
      d.kind === "schedule" ? describe(d.cron!) : d.kind === "webhook" ? `When a signed webhook comes in at /_hook/${d.plugin}/${d.name}` : `When ${titleOf(d.event!.split(".")[0]!)} tells "${d.event!.split(".")[1]}"`

    /** Whether a trigger may run now, or why not, in words for its Details line. */
    const blocked = async (d: Def, r: Row | undefined, maker: Person | undefined): Promise<string | undefined> => {
      const p = ctx.plugins().find((x) => x.name === d.plugin)
      if (!p || p.state !== "running") return `${titleOf(d.plugin)} is not running`
      if (await isOff(d.plugin)) return `${titleOf(d.plugin)} is switched off`
      if (!r || !maker) return "it has no maker"
      if (r.state === "stopped") return r.stopped_why ?? "stopped"
      return undefined
    }

    // ---------- starting jobs ----------

    /** A new job; `by` is the member who started it, which it runs as. */
    const enqueue = async (d: Def, input: unknown, slot?: string, by?: Person): Promise<string | undefined> => {
      const id = newId()
      const r = await db().one<{ id: string }>("insert into jobs (id, plugin, trigger, slot, input, request_id, started_by) values ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb) on conflict do nothing returning id", [
        id,
        d.plugin,
        d.name,
        slot ?? null,
        JSON.stringify(input ?? null),
        requestLog.getStore()?.requestId ?? null,
        by ? JSON.stringify(starterOf(by)) : null,
      ])
      if (r) await kick(r.id, undefined, d.kind === "schedule")
      return r?.id
    }

    /** Tell the queue a job is due at a time (now when left out): one box takes it then. */
    const kick = async (id: string, at?: Date, schedule?: boolean) => {
      const q = ctx.need<QueueApi>("queue")
      if (!q) return
      const timed = schedule ?? (await db().one<{ kind: Def["kind"] }>("select t.kind from jobs j join triggers t on t.plugin = j.plugin and t.name = j.trigger where j.id = $1", [id]))?.kind === "schedule"
      await q.send(timed ? SCHEDULES : QUEUE, { id }, at && at.getTime() > Date.now() ? { after: at } : {}).catch((e) => ctx.log(`the queue did not take job ${id}: ${e?.message ?? e}`, "warn"))
    }

    const schedules = async (at: Date) => {
      const tz = await timeZone()
      for (const m of defs.values())
        for (const d of m.values()) {
          if (d.kind !== "schedule") continue
          // The run in the minute up to now, as the library reads the schedule in the business's time zone. Its moment
          // is the slot: asked again (or by another box) it is the same, so it runs once.
          const when = dueAt(d.cron!, at, tz)
          if (!when) continue
          const r = await row(d.plugin, d.name)
          // Schedules run while the computer is on; a missed minute is not made up.
          if (await blocked(d, r, await makerOf(d.plugin))) continue
          await enqueue(d, null, when.toISOString())
        }
      // Saved programs on a schedule, once a minute (a run is due in the minute up to now, so none is missed).
      const minute = Math.floor(at.getTime() / 60_000)
      if (minute === lastSavedMinute) return
      lastSavedMinute = minute
      for (const s of await db().query<Saved>("select * from saved where kind = 'schedule' and state = 'on'")) {
        let when: Date | undefined
        try {
          when = dueAt(parseCron(s.spec), at, s.time_zone || tz)
        } catch {
          continue
        }
        if (when) await enqueueSaved(s, null, when.toISOString())
      }
    }
    let lastSavedMinute = -1

    const eventHearers: ((plugin: string, event: string, data: unknown) => void)[] = []
    /** `person`: whose call told it, when one did. A member's call starts each job as them. */
    const emit = async (from: string, event: string, data?: unknown, person?: Person) => {
      const by = actsAs(person)
      const e = String(event)
      const full = e.includes(".") ? e : `${from}.${e}`
      if (!/^[a-z][a-z0-9-]*\.[a-z][a-z0-9_-]*$/.test(full)) throw new Refusal("bad_input", `"${event}" is not an event name: lower case letters, digits, dashes and underscores.`)
      if (full.split(".")[0] !== from) throw new Refusal("not_allowed", `A plugin tells only its own events: "${e.split(".")[1]}", not "${full}".`)
      const text = JSON.stringify(data ?? null)
      if (text.length > 100_000) throw new Refusal("bad_input", "An event's data is at most 100 KB. Send what to look up, not the whole thing.")
      for (const h of eventHearers) {
        try {
          h(from, full, data ?? null)
        } catch {}
      }
      for (const m of defs.values())
        for (const d of m.values()) {
          if (d.kind !== "event" || d.event !== full) continue
          const maker = await makerOf(d.plugin)
          if (await blocked(d, await row(d.plugin, d.name), maker)) continue
          // A trigger hears another plugin's events only while its maker may use that plugin.
          if (d.plugin !== from && maker && people() && !(await people()!.mayUse(maker, from))) continue
          // A job runs as the member whose call told the event, and only where they may use the trigger's plugin: it
          // never takes the maker's rights in their place.
          if (by && people() && !(await people()!.mayUse(by, d.plugin))) continue
          await enqueue(d, data ?? null, undefined, by)
        }
    }
    // Told from a job's own call, the job's starter carries on; a job that runs as its maker starts the next ones as
    // theirs, so one maker's rights never pass to another maker's trigger.
    const teller = async (call?: { person: Person; trigger?: string }) => {
      if (!call?.trigger) return call?.person
      return call.person.id === (await makerOf(call.trigger.split(".")[0]!))?.id ? undefined : call.person
    }
    ctx.give("emit", (p, call) => async (event: string, data?: unknown) => emit(p.name, event, data, await teller(call)))

    // ---------- running a job ----------

    const runJob = async (j: JobRow) => {
      if (j.plugin === SELF) return runSavedJob(j)
      const d = def(j.plugin, j.trigger)
      if (!d) {
        await db().query("update jobs set state = 'failed', error = $2, done_at = now() where id = $1", [j.id, "The trigger is no longer there."])
        return
      }
      const r = await row(d.plugin, d.name)
      const maker = await makerOf(d.plugin)
      const why = await blocked(d, r, maker)
      if (why || !maker) {
        // Its triggers stop while it is off; the work waits with them.
        await db().query("update jobs set state = 'ready', run_at = now() + interval '1 minute' where id = $1", [j.id])
        await kick(j.id, new Date(Date.now() + 60_000), d.kind === "schedule")
        return
      }
      // Who it runs as: the member who started it, as they are now (a new role counts; one who left or lost the plugin
      // stops it, never the maker in their place), else its maker.
      let runner: Person = maker
      if (j.started_by) {
        const s = j.started_by
        const now = people() ? await people()!.person(s.id) : s
        const gone = !now ? `${s.name} who started it is no longer a member` : people() && !(await people()!.mayUse(now, d.plugin)) ? `${s.name} who started it may no longer use ${titleOf(d.plugin)}` : undefined
        if (gone) {
          await db().query("update jobs set state = 'failed', error = $2, done_at = now() where id = $1", [j.id, `It did not run: ${gone}.`])
          return
        }
        runner = now!
      }
      logActor(runner.id)
      const byLine = runner.id === maker.id ? [`${whose(maker.name)} trigger`] : [`${whose(maker.name)} trigger`, `started by ${runner.name === "You" ? "you" : runner.name}`]
      const gen = generation.get(d.plugin)
      const began = Date.now()
      /** Slices run in this turn: at least one each turn, so a job always gets somewhere. */
      let sliced = 0
      const done = new Map<string, { state: string; result: any }>()
      for (const s of await db().query<{ name: string; state: string; result: any }>("select name, state, result from steps where job = $1", [j.id])) done.set(s.name, s)
      const seen = new Set<string>()
      let progress = false
      const id = `${d.plugin}.${d.name}`
      const named = (name: string) => {
        const n = String(name ?? "").trim()
        if (!n) throw new Error("A step needs a name.")
        if (seen.has(n)) throw new Error(`Two steps are named "${n}". Give each its own name.`)
        seen.add(n)
        return n
      }
      // Running jobs finish their current step before new code takes over; the next step runs with the new code.
      const fresh = () => {
        if (stopping || generation.get(d.plugin) !== gen) throw new Pause(new Date())
      }
      const finish = async (n: string, result: unknown) => {
        const text = JSON.stringify(result ?? null)
        await db().query("insert into steps (job, name, state, result) values ($1, $2, 'done', $3::jsonb) on conflict (job, name) do update set state = 'done', result = excluded.result, at = now()", [j.id, n, text.length > 1_000_000 ? "null" : text])
        done.set(n, { state: "done", result: result ?? null })
        progress = true
      }
      /** Slices until fn answers null: each slice's end kept, stepping aside once the turn is used. */
      const slicing = async (n: string, fn: (at: any) => unknown, check?: (at: any) => void): Promise<number> => {
        const had = done.get(n)
        if (had?.state === "done") return had.result?.slices ?? 0
        // Part of the way through: a waiting step that says so, with where its last slice stopped.
        const partway = had?.state === "waiting" && had.result?.partway === true
        let at: any = partway ? had.result.at : null
        let count: number = partway ? had.result.slices : 0
        if (at !== null) check?.(at)
        for (;;) {
          fresh()
          // Its turn is over: back on the queue, behind what waits. It goes on from here.
          if (sliced > 0 && Date.now() - began >= turn()) throw new Pause(new Date())
          const next = await fn(at)
          sliced++
          count++
          if (next === null || next === undefined) {
            await finish(n, { slices: count })
            return count
          }
          const text = JSON.stringify(next)
          if (text === undefined) throw new Error(`A slice of "${n}" answered something that is not data: answer where the next slice starts (a number, a text or a small object), or null when there is no more.`)
          if (text.length > AT_LIMIT) throw new Error(`A slice of "${n}" answered ${Math.round(text.length / 1000)} KB as where the next one starts: answer a small place (an id, a number), at most 10 KB.`)
          if (text === JSON.stringify(at)) throw new Error(`Slice ${count} of "${n}" answered the place it started from, so it would never end: answer where the next slice starts, or null when there is no more.`)
          const result = { partway: true, at: next, slices: count }
          await db().query("insert into steps (job, name, state, result) values ($1, $2, 'waiting', $3::jsonb) on conflict (job, name) do update set state = 'waiting', result = excluded.result, at = now()", [j.id, n, JSON.stringify(result)])
          done.set(n, { state: "waiting", result })
          at = next
          progress = true
        }
      }
      const job: Job = {
        id: j.id,
        input: j.input,
        async step(name, fn) {
          const n = named(name)
          const had = done.get(n)
          if (had?.state === "done") return had.result
          fresh()
          let out: Awaited<ReturnType<typeof fn>>
          try {
            out = await fn()
          } catch (e: any) {
            if (!(e instanceof Pause)) {
              const requestId = requestLog.getStore()?.requestId
              ctx.log("Trigger step failed", "error", { requestId, job: j.id, trigger: `${d.plugin}.${d.name}`, step: n })
              void alertOut({ title: `${d.title} step failed`, detail: String(e?.message ?? e), source: "triggers", requestId })
            }
            throw e
          }
          await finish(n, out)
          return out as any
        },
        async wait(name, howLong) {
          const n = named(name)
          const had = done.get(n)
          if (had?.state === "done") return
          let until: Date
          if (had?.state === "waiting") until = new Date(had.result.until)
          else {
            until = howLong instanceof Date ? howLong : new Date(Date.now() + duration(howLong))
            if (Number.isNaN(until.getTime())) throw new Error(`"${String(howLong)}" is not a time to wait for.`)
            await db().query("insert into steps (job, name, state, result) values ($1, $2, 'waiting', $3::jsonb) on conflict (job, name) do nothing", [j.id, n, JSON.stringify({ until: until.toISOString() })])
            done.set(n, { state: "waiting", result: { until: until.toISOString() } })
          }
          if (Date.now() >= until.getTime()) return finish(n, { until: until.toISOString() })
          throw new Pause(until)
        },
        slices: (name, fn) => {
          const n = named(name)
          if (typeof fn !== "function") throw new Error(`slices("${n}", fn) needs fn: one slice's work, answering where the next starts or null.`)
          return slicing(n, fn as (at: any) => unknown)
        },
        async each(name, items, fn, opts = {}) {
          const n = named(name)
          if (!Array.isArray(items)) throw new Error(`each("${n}", items, fn) needs a list of items: job.input, or a step's answer.`)
          if (typeof fn !== "function") throw new Error(`each("${n}", items, fn) needs fn: what to do with one slice of items.`)
          const size = opts?.size ?? 100
          if (!Number.isInteger(size) || size < 1 || size > SLICE_MAX) throw new Error(`each("${n}"): a slice is 1 to ${SLICE_MAX} items, not ${size}.`)
          if (!items.length) {
            if (done.get(n)?.state !== "done") await finish(n, { slices: 0 })
            return 0
          }
          await slicing(
            n,
            async (at: { from: number; of: number } | null) => {
              const from = at?.from ?? 0
              await fn(items.slice(from, from + size), from)
              return from + size < items.length ? { from: from + size, of: items.length } : null
            },
            // Picking up where it stopped needs the same list: a list of another length would skip or repeat items.
            (at) => {
              if (at?.of !== items.length) throw new Error(`each("${n}") stopped at item ${at?.from} of ${at?.of} and now has ${items.length}: give it the same list each run, from job.input or a step's answer.`)
            },
          )
          return items.length
        },
        call: async (tool, input) => {
          const t = ctx.tools().find((x) => x.name === tool)
          if (t && !mayDo(d.effects, t.does)) throw new Refusal("not_allowed", `${d.title} says the most it does is ${and(d.effects)}, and ${tool} does ${t.does}. Change its "does".`)
          return ctx.call(tool, input ?? {}, runner, { via: "person", trigger: id }) as any
        },
      }
      try {
        const tctx = ctx.toolCtx(d.plugin, runner, { via: "person", trigger: id })
        const out = await d.run(job, tctx)
        const note = typeof out === "string" ? out.slice(0, 200) : typeof (out as any)?.note === "string" ? String((out as any).note).slice(0, 200) : null
        await db().query("update jobs set state = 'done', note = $2, error = null, done_at = now() where id = $1", [j.id, note])
        await db().query("update triggers set last_at = now(), last_ok = true, last_note = $3, last_by = $4::jsonb where plugin = $1 and name = $2", [d.plugin, d.name, note, JSON.stringify(starterOf(runner))])
        if (d.does !== "View") await activity()?.write({ title: `${d.title} ran`, detail: [titleOf(d.plugin), d.does, ...byLine, note ?? "finished"].join(" · "), plugin: d.plugin, member: runner.id, ok: true })
      } catch (e: any) {
        if (e instanceof Pause) {
          await db().query("update jobs set state = $2, run_at = $3 where id = $1", [j.id, e.until.getTime() <= Date.now() ? "ready" : "waiting", e.until.toISOString()])
          await kick(j.id, e.until, d.kind === "schedule")
          return
        }
        const msg = String(e?.message ?? e).slice(0, 1000)
        const tries = (progress ? 0 : j.tries) + 1
        if (tries <= RETRIES) {
          await db().query("update jobs set state = 'ready', tries = $2, error = $3, run_at = now() + make_interval(secs => $4) where id = $1", [j.id, tries, msg, WAIT_S(tries)])
          await kick(j.id, new Date(Date.now() + WAIT_S(tries) * 1000), d.kind === "schedule")
          return
        }
        // Tried again five times: it stops, and its maker hears why.
        const line = `failed ${tries} times: ${msg}`
        await db().query("update jobs set state = 'failed', tries = $2, error = $3, done_at = now() where id = $1", [j.id, tries, msg])
        await db().query("update triggers set state = 'stopped', stopped_why = $3, last_at = now(), last_ok = false, last_note = $3, last_by = $4::jsonb where plugin = $1 and name = $2", [d.plugin, d.name, `last run ${line}`.slice(0, 1000), JSON.stringify(starterOf(runner))])
        await activity()?.write({ title: `${d.title} stopped`, detail: [titleOf(d.plugin), d.does, ...byLine, line].join(" · "), plugin: d.plugin, member: runner.id, ok: false })
      }
    }

    /** Start what is due (one job when `only` names it), up to a few at once. Returns the runs started. */
    const claim = async (only?: string): Promise<Promise<void>[]> => {
      if (stopping || (!only && running.size >= AT_ONCE)) return []
      // Claim what is due, at most what this box may still start: a job another box claimed is skipped, not waited for.
      const rows = await db().query<JobRow>(
        `update jobs set state = 'running', claimed_by = $1, claimed_at = now()
          where id in (select id from jobs
            where ((state in ('ready', 'waiting') and run_at <= now() + interval '1 second') or (state = 'running' and coalesce(claimed_at, run_at) < now() - interval '${CLAIM_STALE}'))
              and ($3::text is null or id = $3) and not (id = any($4::text[]))
            order by run_at limit $2 for update skip locked)
          returning *`,
        // A job still in the running map (a run that stepped aside, not yet let go) is not claimed again here.
        [BOX, only ? 1 : AT_ONCE - running.size, only ?? null, [...running.keys()]],
      )
      const started: Promise<void>[] = []
      for (const j of rows) {
        if (running.has(j.id)) continue
        const p = requestLog.run({ requestId: j.request_id ?? j.id }, () => runJob(j))
          .catch((e) => ctx.log(`job ${j.id} (${j.plugin}.${j.trigger}): ${e?.stack ?? e}`))
          .finally(() => running.delete(j.id))
        running.set(j.id, p)
        started.push(p)
      }
      return started
    }
    // Keep claims in order until the jobs are also visible in the running map.
    let claiming: Promise<unknown> = Promise.resolve()
    const due = (only?: string): Promise<Promise<void>[]> => {
      // A job told again while its run steps aside is claimed once that run has let go.
      const current = only ? running.get(only) : undefined
      if (current) return current.then(() => due(only))
      const next = claiming.then(() => claim(only))
      claiming = next.catch(() => {})
      return next
    }

    let lastHour = 0
    const tick = async (at = new Date()) => {
      // Still here: renew the claims on what this box runs.
      if (running.size) await db().query("update jobs set claimed_at = now() where claimed_by = $1 and state = 'running'", [BOX])
      await schedules(at)
      if (Date.now() - lastHour > 3_600_000) {
        lastHour = Date.now()
        // The work list keeps done runs 30 days and failed ones 90.
        await db().query("delete from jobs where (state = 'done' and done_at < now() - interval '30 days') or (state = 'failed' and done_at < now() - interval '90 days')")
      }
      // A safety net, once a minute: a due job the queue does not hold (made before it, or its box stopped) is sent again.
      if (Date.now() - lastSweep > 60_000) {
        lastSweep = Date.now()
        for (const r of await db().query<{ id: string; kind: Def["kind"] | null }>(
          `select j.id, t.kind from jobs j left join triggers t on t.plugin = j.plugin and t.name = j.trigger
            where (j.state in ('ready', 'waiting') and j.run_at <= now() - interval '30 seconds') or (j.state = 'running' and coalesce(j.claimed_at, j.run_at) < now() - interval '${CLAIM_STALE}')
            order by t.kind is distinct from 'schedule', j.run_at limit 100`,
        ))
          await kick(r.id, undefined, r.kind === "schedule")
      }
    }
    let lastSweep = 0
    // Each queue job runs one of this plugin's jobs to its end or its next wait, a few at once on this box.
    const queue = ctx.need<QueueApi>("queue")
    const startJob = async ({ id }: { id: string }) => { await Promise.all(await due(String(id))) }
    await queue?.work(QUEUE, startJob, { atOnce: AT_ONCE })
    await queue?.work(SCHEDULES, startJob, { atOnce: 2 })

    // The clock: a short loop that never overlaps itself. A newly loaded trigger wakes it at once.
    let timer: NodeJS.Timeout | undefined
    let busy: Promise<void> | undefined
    const loop = () => {
      if (stopping) return
      busy = (async () => {
        try {
          await tick()
        } catch (e: any) {
          // A plugin still loading has no login yet: the next tick, a second later, finds it.
          if (!/role "plugin_\w+" does not exist/.test(String(e?.message))) ctx.log(`the clock: ${e?.message ?? e}`)
        }
      })().finally(() => {
        busy = undefined
        if (!stopping) timer = setTimeout(loop, 1000)
      })
    }
    function wake() {
      if (busy || stopping) return
      clearTimeout(timer)
      timer = setTimeout(loop, 50)
    }
    // A candidate box (the updater's trial start, or the host's pre-deploy step) only proves it starts: it runs no jobs.
    if (!process.env.SINGULAR_CANDIDATE) timer = setTimeout(loop, 500)
    shutdown = async () => {
      stopping = true
      clearTimeout(timer)
      await Promise.all([queue?.off(QUEUE), queue?.off(SCHEDULES)])
      await busy
      // Running jobs finish their current step, then wait for the next start.
      await Promise.all(running.values())
    }

    // ---------- what people see ----------

    const isAdmin = (p: Person) => p.role === "Owner" || p.role === "Admin"
    const tz = timeZone
    const dayWords = async (at: string | Date) => {
      const zone = await tz()
      const d = new Date(at)
      // Words for an agent and a list alike: today, yesterday, or the day as YYYY-MM-DD (no one country's way).
      const day = (x: Date) => isoDay(x, zone)
      const today = new Date()
      if (day(d) === day(today)) return "today"
      if (day(d) === day(new Date(today.getTime() - 86_400_000))) return "yesterday"
      return "on " + day(d)
    }

    const viewOf = async (d: Def, person: Person): Promise<TriggerView> => {
      const r = (await row(d.plugin, d.name))!
      const maker = await makerOf(d.plugin)
      const you = (id: string | null | undefined, name: string) => (id === person.id ? "You" : name)
      const parts = [whenWords(d), doesLine(d, " · at most it ")]
      const why = await blocked(d, r, maker)
      const lastBy = r.last_by && r.last_by.id !== maker?.id ? ` by ${you(r.last_by.id, r.last_by.name)}` : ""
      if (r.last_at) parts.push(r.last_ok ? `last run ${await dayWords(r.last_at)}${lastBy}${r.last_note ? `, ${r.last_note}` : ""}` : `${r.last_note ?? "last run failed"}${lastBy}`)
      else if (!why) parts.push("not run yet")
      if (why && r.state !== "stopped") parts.push(why)
      const mine = maker?.id === person.id
      return {
        name: d.name,
        title: d.title,
        kind: d.kind,
        does: d.does,
        line: parts.join(" · "),
        state: why ? "Stopped" : "On",
        ...(d.kind === "webhook" ? { address: `${ctx.address()}/_hook/${d.plugin}/${d.name}` } : {}),
        ...(d.kind === "webhook" && (mine || isAdmin(person)) ? { secret: "Kept by the vault: triggers.secret_page gives the person a link to see it once, or to paste the sender's own." } : {}),
      }
    }

    const mayOpen = async (person: Person, name: string) => {
      const p = ctx.plugins().find((x) => x.name === name)
      if (!p) throw new Refusal("bad_input", `There is no plugin "${name}".`)
      if (people() && p.from !== "base" && !(await people()!.mayUse(person, name))) throw new Refusal("not_shared", `${p.title} is not shared with you.`)
      return p
    }
    const mayManage = async (person: Person, name: string) => {
      const p = await mayOpen(person, name)
      const maker = await makerOf(name)
      if (maker?.id !== person.id && !isAdmin(person)) throw new Refusal("not_allowed", "Only its maker and admins can change this.")
      return p
    }
    const found = (plugin: unknown, trigger: unknown) => {
      const d = def(String(plugin), String(trigger))
      if (!d) {
        const have = [...(defs.get(String(plugin))?.keys() ?? [])]
        throw new Refusal("bad_input", `${titleOf(String(plugin))} has no trigger "${trigger}".${have.length ? ` It has: ${have.join(", ")}.` : ""}`)
      }
      return d
    }

    const list = async (name: string, person: Person) => {
      await mayOpen(person, name)
      return Promise.all([...(defs.get(name)?.values() ?? [])].map((d) => viewOf(d, person)))
    }

    ctx.provide("triggers", {
      list,
      audit: async () => {
        const out: { plugin: string; name: string; title: string; kind: string; does: string; state: string; signature?: string; signedTime?: boolean }[] = []
        for (const [, m] of defs)
          for (const d of m.values()) {
            const r = await row(d.plugin, d.name)
            const sig = d.signature
            out.push({ plugin: d.plugin, name: d.name, title: d.title, kind: d.kind, does: d.does, state: r?.state ?? "on", ...(d.kind === "webhook" ? { signature: sig === "standard" || !sig ? "standard" : "plain", signedTime: sig === "standard" || !sig || !!(sig as any).timestamp } : {}) })
          }
        // Saved programs: each may do what its pass reaches.
        for (const s of await db().query<Saved>("select * from saved order by made_at")) {
          const sig = s.kind === "webhook" ? (JSON.parse(s.spec) as Signature) : undefined
          out.push({ plugin: SELF, name: s.id, title: `${s.title} (saved program)`, kind: s.kind, does: `what ${s.pass_name ?? "its person"} reaches`, state: s.state, ...(sig ? { signature: sig === "standard" ? "standard" : "plain", signedTime: sig === "standard" || !!(sig as any).timestamp } : {}) })
        }
        return out
      },
      title: (id) => {
        const [p, n] = id.split(".")
        return def(p!, n!)?.title
      },
      async settle(opts = {}) {
        // For tests: every wait is over now.
        const hurry = async () => {
          if (!opts.hurry) return
          await db().query("update steps set result = jsonb_build_object('until', to_char(now() at time zone 'utc', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')) where state = 'waiting' and result ? 'until'")
          await db().query("update jobs set run_at = now() where state in ('ready', 'waiting') and run_at > now()")
        }
        await hurry()
        lastSavedMinute = -1
        await schedules(opts.at ?? new Date())
        // Run what is due until nothing more is: each job to its end, or to its next wait.
        for (let i = 0; i < 50; i++) {
          await claiming
          await Promise.all(running.values())
          await hurry()
          const started = await due()
          if (!started.length && !running.size) break
          await Promise.all(started)
        }
      },
      emit: (p, e, data, person) => emit(p, e, data, person),
      onEvent: (fn) => void eventHearers.push(fn),
    } satisfies TriggersApi)

    const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({ type: "object", properties, required })
    const which = { plugin: { type: "string" }, trigger: { type: "string", description: "The trigger's file name, without .ts." } } satisfies Record<string, Schema>

    ctx.tool("list", {
      does: "View",
      about: "A plugin's triggers: what starts each, what it does, its last run, and On or Stopped. For its maker and admins, a webhook's address and secret.",
      input: obj({ plugin: { type: "string" } }),
      run: (i, c) => list(String(i.plugin), c.person),
    })
    ctx.tool("jobs", {
      does: "View",
      about: "A trigger's latest runs, newest first: when, how far, who started it and runs as them (else its maker), and why one failed.",
      input: obj(which),
      run: async (i, c) => {
        await mayOpen(c.person, String(i.plugin))
        const d = found(i.plugin, i.trigger)
        const rows = await db().query<JobRow>("select * from jobs where plugin = $1 and trigger = $2 order by made_at desc limit 20", [d.plugin, d.name])
        const maker = await makerOf(d.plugin)
        const out = []
        for (const j of rows) {
          const steps = (await db().query<{ name: string; state: string; result: any }>("select name, state, result from steps where job = $1 order by at", [j.id])).map((x) => {
            // A long step: partway, its slices so far, and for a list how far through it is.
            const partway = x.state === "waiting" && x.result?.partway === true
            const sliced = partway || (x.state === "done" && x.result && typeof x.result.slices === "number" && Object.keys(x.result).length === 1)
            return {
              name: x.name,
              state: partway ? "partway" : x.state,
              ...(sliced ? { slices: x.result.slices } : {}),
              ...(partway && typeof x.result.at?.of === "number" ? { items: `${x.result.at.from} of ${x.result.at.of}` } : {}),
            }
          })
          const s = j.started_by
          out.push({ id: j.id, state: j.state, made: new Date(j.made_at).toISOString(), tries: j.tries, startedBy: s ? { id: s.id, name: s.name } : null, runsAs: s ? { id: s.id, name: s.name } : maker ? { id: maker.id, name: maker.name } : null, ...(j.error ? { error: j.error } : {}), ...(j.note ? { note: j.note } : {}), steps })
        }
        return out
      },
    })
    const needsAttention = `state = 'failed' or (state = 'running' and coalesce(claimed_at, run_at) < now() - interval '${CLAIM_STALE}')`
    ctx.tool("failed_jobs", {
      does: "View",
      about: "List failed and stuck trigger jobs across the business. For owners and admins.",
      run: async (_i, c) => {
        if (!isAdmin(c.person)) throw new Refusal("not_allowed", "Failed jobs are for owners and admins.")
        return (await db().query<JobRow>(`select * from jobs where ${needsAttention} order by made_at desc limit 100`)).map((j) => ({
          id: j.id, trigger: `${j.plugin}.${j.trigger}`, state: j.state === "running" ? "stuck" : "failed", error: j.error,
        }))
      },
    })
    ctx.tool("retry_job", {
      does: "Edit",
      about: "Run a failed or stuck job again, keeping its completed steps. For owners and admins.",
      input: obj({ id: { type: "string" } }, ["id"]),
      run: async (i, c) => {
        if (!isAdmin(c.person)) throw new Refusal("not_allowed", "Only owners and admins can retry these jobs.")
        const job = await db().one<JobRow>(`select * from jobs where id = $1 and (${needsAttention})`, [i.id])
        if (!job) throw new Refusal("bad_input", "That job is no longer failed or stuck.")
        if (job.plugin === SELF) {
          const sv = await savedRow(job.trigger)
          if (!sv) throw new Refusal("bad_input", "Its saved program was deleted.")
          if (job.state === "failed") await db().query("update jobs set state = 'ready', tries = 0, error = null, run_at = now(), done_at = null where id = $1 and state = 'failed'", [job.id])
          if (sv.state === "stopped") await db().query("update saved set state = 'on', stopped_why = null where id = $1", [sv.id])
          await kick(job.id)
          return { job: job.id }
        }
        const d = found(job.plugin, job.trigger)
        const current = await row(d.plugin, d.name)
        const failedHere = job.state === "failed" && current?.state === "stopped" && current.stopped_why?.startsWith("last run failed ")
        const why = await blocked(d, failedHere ? { ...current, state: "on" } : current, await makerOf(d.plugin))
        if (why) throw new Refusal("not_running", `${d.title} can't run: ${why}.`)
        if (job.state === "failed") {
          await db().tx(async (tx) => {
            const ready = await tx.one("update jobs set state = 'ready', tries = 0, error = null, run_at = now(), done_at = null where id = $1 and state = 'failed' returning id", [job.id])
            if (!ready) throw new Refusal("bad_input", "That job is already going again.")
            if (failedHere) await tx.query("update triggers set state = 'on', stopped_why = null where plugin = $1 and name = $2 and stopped_why = $3", [d.plugin, d.name, current.stopped_why])
          })
        }
        await kick(job.id, undefined, d.kind === "schedule")
        return { job: job.id }
      },
    })
    ctx.tool("run", {
      does: "Edit",
      about: "Run a trigger now, once, as you (its maker and admins), with your rights; input is what a webhook or event would bring.",
      input: obj({ ...which, input: { description: "What the run gets as job.input." } }, ["plugin", "trigger"]),
      activity: (i: any) => `ran the trigger ${def(i.plugin, i.trigger)?.title ?? i.trigger} by hand`,
      run: async (i, c) => {
        await mayManage(c.person, String(i.plugin))
        const d = found(i.plugin, i.trigger)
        const why = await blocked(d, await row(d.plugin, d.name), await makerOf(d.plugin))
        if (why) throw new Refusal("not_running", `${d.title} can't run: ${why}.`)
        // A member runs it as themselves; their agent too, as its person.
        const id = await enqueue(d, i.input ?? null, undefined, actsAs(c.person))
        return { job: id, message: `${d.title} runs now, as you. Follow it with triggers.jobs.` }
      },
    })
    ctx.tool("start", {
      does: "Edit",
      about: "Start a trigger again after it stopped (its maker and admins), once what failed is fixed.",
      input: obj(which),
      activity: (i: any) => `started the trigger ${def(i.plugin, i.trigger)?.title ?? i.trigger} again`,
      run: async (i, c) => {
        await mayManage(c.person, String(i.plugin))
        const d = found(i.plugin, i.trigger)
        await db().query("update triggers set state = 'on', stopped_why = null where plugin = $1 and name = $2", [d.plugin, d.name])
        wake()
        return { trigger: `${d.plugin}.${d.name}`, message: `${d.title} is on again.` }
      },
    })
    /** Only a person sees or sets a secret, on the vault's own page: an agent never gets a way to. */
    const personOnly = (via: string) => {
      if (via !== "person") throw new Refusal("not_allowed", "A webhook's secret is the person's to see or set, on the vault's own page: ask them to open the webhook in its plugin's Details, or run triggers.secret_page themselves.")
    }
    ctx.tool("secret_page", {
      does: "Edit",
      about: "A link, single use for 30 minutes, to the vault's own page for a webhook's secret: it shows the secret Singular made once, or takes the sender's own (its maker and admins, in the browser; never an agent).",
      input: obj(which),
      activity: (i: any) => `opened the secret of the webhook ${def(i.plugin, i.trigger)?.title ?? (i.plugin === SELF ? `of the saved program ${i.trigger}` : i.trigger)}`,
      run: async (i, c) => {
        personOnly(c.via)
        const d = String(i.plugin) === SELF ? await savedHook(c.person, i.trigger) : (await mayManage(c.person, String(i.plugin)), found(i.plugin, i.trigger))
        if (d.kind !== "webhook") throw new Refusal("bad_input", `${d.title} is not a webhook.`)
        if (!small.link) throw new Refusal("failed", "There is no vault here to show it: run singular dev, or the real one.")
        const l = await small.link({ name: hookName(d.plugin, d.name), title: d.title, mark: business(), address: ctx.address() })
        return { trigger: `${d.plugin}.${d.name}`, link: l.link, endsAt: l.endsAt, message: "Open this link in your browser: it shows the secret once, or takes the sender's own." }
      },
    })
    ctx.tool("set_secret", {
      does: "Edit",
      about: "Give a webhook the secret its sender signs with, when the sender makes its own (its maker and admins, as themselves; never an agent). The vault keeps it.",
      input: obj({ ...which, secret: { type: "string" } }),
      activity: (i: any) => `changed the secret of the webhook ${def(i.plugin, i.trigger)?.title ?? (i.plugin === SELF ? `of the saved program ${i.trigger}` : i.trigger)}`,
      run: async (i, c) => {
        personOnly(c.via)
        const d = String(i.plugin) === SELF ? await savedHook(c.person, i.trigger) : (await mayManage(c.person, String(i.plugin)), found(i.plugin, i.trigger))
        if (d.kind !== "webhook") throw new Refusal("bad_input", `${d.title} is not a webhook.`)
        const s = String(i.secret ?? "").trim()
        if (s.length < 16 || s.length > 500) throw new Refusal("bad_input", "A secret is at least 16 characters.")
        await small.set(hookName(d.plugin, d.name), s)
        return { trigger: `${d.plugin}.${d.name}`, message: "The webhook checks that secret from now on." }
      },
    })

    // ---------- saved programs: schedules and webhooks with no code in the repo ----------
    // A person (or their agent) saves a small program for the sandbox and says when it runs: on a schedule, in a time
    // zone, or when its webhook address is called (the signature checked first, the secret in the vault). Each run is a
    // job here (the clock, the queue, the retries) and a background run of the Agent connection: as the person who
    // saved it, under the pass they saved it through as that pass is now, with its limits. Lasting work belongs in the
    // repo, as a trigger: a saved program is for a small job that recurs.

    function conn() {
      return ctx.need<ConnectionApi>("connection")
    }
    function savedRow(id: unknown) {
      return typeof id === "string" && /^p[0-9a-f]{16}$/.test(id) ? db().one<Saved>("select * from saved where id = $1", [id]) : Promise.resolve(undefined)
    }
    /** A saved program's run, as a job: `slot` is a schedule's minute or a webhook's delivery, so it runs once. */
    async function enqueueSaved(s: Saved, input: unknown, slot?: string, by?: Person): Promise<string | undefined> {
      const r = await db().one<{ id: string }>("insert into jobs (id, plugin, trigger, slot, input, request_id, started_by) values ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb) on conflict do nothing returning id", [
        newId(), SELF, s.id, slot ?? null, JSON.stringify(input ?? null), requestLog.getStore()?.requestId ?? null, by ? JSON.stringify(starterOf(by)) : null,
      ])
      if (r) await kick(r.id, undefined, s.kind === "schedule")
      return r?.id
    }
    /** The background run of a saved program's job: its id, which job(id) reads. */
    function runIdOf(job: string) {
      return `job_${job.slice(2)}`
    }
    function noteOf(v: unknown) {
      const t = typeof v === "string" ? v : JSON.stringify(v ?? null)
      return t.length > 200 ? `${t.slice(0, 199)}…` : t
    }
    async function runSavedJob(j: JobRow) {
      const s = await savedRow(j.trigger)
      const fail = (why: string) => db().query("update jobs set state = 'failed', error = $2, done_at = now() where id = $1", [j.id, why])
      if (!s) return void (await fail("Its saved program was deleted."))
      const c = conn()
      if (!c) return void (await fail("The Agent connection is not running here."))
      let ran: Awaited<ReturnType<ConnectionApi["runSaved"]>>
      try {
        ran = await c.runSaved({ run: runIdOf(j.id), saved: s.id, member: s.member, link: s.link, scope: s.scope, code: s.code, input: j.input })
      } catch (e: any) {
        if (stopping || e?.code === "not_running") {
          // Singular is stopping: the run is taken up again at the next start, its answered calls kept.
          await db().query("update jobs set state = 'ready', run_at = now() where id = $1", [j.id])
          await kick(j.id, new Date(), s.kind === "schedule")
          return
        }
        ran = { ok: false, error: { code: typeof e?.code === "string" ? e.code : "failed", message: String(e?.message ?? e) }, logs: [] }
      }
      if (ran.ok) {
        const note = noteOf(ran.result)
        await db().query("update jobs set state = 'done', note = $2, error = null, done_at = now() where id = $1", [j.id, note])
        await db().query("update saved set last_at = now(), last_ok = true, last_note = $2 where id = $1", [s.id, note])
        return
      }
      const msg = String(ran.error.message).slice(0, 1000)
      const tries = j.tries + 1
      if (!("ended" in ran && ran.ended) && tries <= RETRIES) {
        await db().query("update jobs set state = 'ready', tries = $2, error = $3, run_at = now() + make_interval(secs => $4) where id = $1", [j.id, tries, msg, WAIT_S(tries)])
        await kick(j.id, new Date(Date.now() + WAIT_S(tries) * 1000), s.kind === "schedule")
        return
      }
      // Its pass or person is gone, or it failed six times: it stops, and Activity says why.
      const line = "ended" in ran && ran.ended ? msg : `failed ${tries} times: ${msg}`
      await db().query("update jobs set state = 'failed', tries = $2, error = $3, done_at = now() where id = $1", [j.id, tries, msg])
      await db().query("update saved set state = 'stopped', stopped_why = $2, last_at = now(), last_ok = false, last_note = $2 where id = $1", [s.id, `last run ${line}`.slice(0, 1000)])
      await activity()?.write({ title: `${s.title} stopped`, detail: ["Saved program", line].join(" · "), member: s.member, ok: false })
    }

    const ownerOk = (p: Person) => (p.kind ?? "member") === "member" && p.role !== "Guest"
    /** A saved program this person may change: their own, or any for the owner and admins. */
    const mine = async (person: Person, id: unknown) => {
      if (!ownerOk(person)) throw new Refusal("not_allowed", "Saved programs are for members.")
      const s = await savedRow(id)
      if (!s || (s.member !== person.id && !isAdmin(person))) throw new Refusal("bad_input", `There is no saved program "${id}" of yours. triggers.programs lists them.`)
      return s
    }
    /** A saved webhook, for its secret's page: as a trigger's fields. */
    async function savedHook(person: Person, id: unknown) {
      const s = await mine(person, id)
      return { kind: s.kind, title: s.title, plugin: SELF, name: s.id }
    }
    const savedWhen = async (s: Saved) => {
      if (s.kind === "webhook") return `When a signed webhook comes in at /_hook/${SELF}/${s.id}`
      return `${describe(parseCron(s.spec))} (${s.time_zone || (await timeZone())})`
    }
    const savedView = async (s: Saved, person: Person, full = false) => {
      const who = s.member === person.id ? "You" : ((await people()?.person(s.member))?.name ?? "Someone who left")
      return {
        id: s.id,
        title: s.title,
        kind: s.kind,
        when: await savedWhen(s),
        ...(s.kind === "schedule" ? { schedule: s.spec, timeZone: s.time_zone || (await timeZone()) } : { address: `${ctx.address()}/_hook/${SELF}/${s.id}`, signature: JSON.parse(s.spec) }),
        state: s.state === "on" ? "On" : s.state === "paused" ? "Paused" : "Stopped",
        ...(s.stopped_why ? { why: s.stopped_why } : {}),
        by: who,
        pass: s.pass_name ?? (s.link ? "a pass" : "their own reach"),
        ...(s.last_at ? { last: { at: new Date(s.last_at).toISOString(), ok: !!s.last_ok, ...(s.last_note ? { note: s.last_note } : {}) } } : {}),
        changedAt: new Date(s.changed_at).toISOString(),
        ...(full ? { code: s.code } : {}),
      }
    }
    const zoneOk = (z: string) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: z })
        return true
      } catch {
        return false
      }
    }
    const savedInput = {
      type: "object",
      properties: {
        id: { type: "string", description: "To change one: its id (from triggers.programs). Leave out to save a new one." },
        title: { type: "string", description: "Its name in a few words, like \"Morning summary\"." },
        code: { type: "string", description: "Needed for a new one. The program, as execute takes it: async () => { … }, calling tools.<plugin>.<tool>(input). A webhook's program gets what came in: async (input) => …, input.body and input.headers." },
        schedule: { type: "string", description: "When it runs: five fields (minute hour day month weekday), like \"0 9 * * 1-5\" for every weekday at 09:00." },
        timeZone: { type: "string", description: "The schedule's time zone, like \"Europe/Stockholm\". Default: the business's." },
        webhook: { description: "Instead of a schedule: true (signed the standard way, Standard Webhooks), or the sender's own way { header, algorithm, encoding, prefix?, timestamp? }." },
      },
      required: ["title"],
    } satisfies Schema

    ctx.tool("programs", {
      does: "View",
      about: "Your saved programs (the owner and admins: everyone's): small programs that run on a schedule or when their webhook address is called, as you, under the pass you saved them through. Each with when it runs, On, Paused or Stopped (and why), and its last run.",
      run: async (_i, c) => {
        if (!ownerOk(c.person)) return []
        const rows = isAdmin(c.person) ? await db().query<Saved>("select * from saved order by made_at") : await db().query<Saved>("select * from saved where member = $1 order by made_at", [c.person.id])
        return Promise.all(rows.map((s) => savedView(s, c.person)))
      },
    })
    ctx.tool("program", {
      does: "View",
      about: "One saved program, with its code.",
      input: obj({ id: { type: "string" } }),
      run: async (i, c) => savedView(await mine(c.person, i.id), c.person, true),
    })
    ctx.tool("save_program", {
      does: "Edit",
      about: "Save a small program that runs by itself: on a schedule (with a time zone) or when its webhook address is called (the sender's signature checked first; the person reads the secret in Settings, Saved programs). It runs as you, under the pass you save it through (as that pass is then), with a background run's limits: no code in the repo, nothing waits for a yes. Change one by its id: new code runs under the pass that changed it. Lasting features belong in the repo, as a plugin's trigger.",
      input: savedInput,
      activity: (i: any) => `${i.id ? "changed" : "saved"} the program ${String(i.title ?? i.id).slice(0, 80)}`,
      run: async (i: any, c) => {
        if (!ownerOk(c.person)) throw new Refusal("not_allowed", "Saved programs are for members.")
        if (c.trigger) throw new Refusal("not_allowed", "A trigger's job does not save programs.")
        const was = i.id ? await mine(c.person, i.id) : undefined
        const title = String(i.title ?? was?.title ?? "").trim()
        if (!title || title.length > 120) throw new Refusal("bad_input", "Give it a title: a few words, at most 120 characters.")
        const code = typeof i.code === "string" ? i.code : (was?.code ?? "")
        if (!code.trim()) throw new Refusal("bad_input", "Send its code: an async function, like async () => tools.notes.list().")
        if (code.length > 50_000) throw new Refusal("bad_input", "A program is at most 50,000 characters.")
        const hasSchedule = i.schedule !== undefined && i.schedule !== null && i.schedule !== ""
        const hasHook = i.webhook !== undefined && i.webhook !== null && i.webhook !== false
        if (hasSchedule && hasHook) throw new Refusal("bad_input", "A saved program runs on a schedule or by a webhook, not both.")
        let kind: Saved["kind"]
        let spec: string
        let zone: string | null = null
        if (hasSchedule || (!hasHook && was?.kind === "schedule")) {
          kind = "schedule"
          const text = hasSchedule ? String(i.schedule) : was!.spec
          try {
            spec = parseCron(text).text
          } catch (e) {
            throw new Refusal("bad_input", e instanceof CronError ? e.message : String(e))
          }
          zone = i.timeZone !== undefined ? (String(i.timeZone ?? "").trim() || null) : (was?.time_zone ?? null)
          if (zone && !zoneOk(zone)) throw new Refusal("bad_input", `"${zone}" is not a time zone: say one like "Europe/Stockholm" or "America/New_York".`)
        } else if (hasHook || was?.kind === "webhook") {
          kind = "webhook"
          const sig = hasHook ? (i.webhook === true ? "standard" : i.webhook) : JSON.parse(was!.spec)
          const problem = signatureProblem(sig)
          if (problem) throw new Refusal("bad_input", problem)
          spec = JSON.stringify(sig)
        } else throw new Refusal("bad_input", 'Say when it runs: schedule: "0 9 * * 1-5" (with timeZone), or webhook: true.')
        // New code runs under the pass that saved it; a new title or time alone keeps the pass it had.
        const rebind = !was || (typeof i.code === "string" && i.code !== was.code)
        const scope = rebind ? conn()?.scopeOf(c.pass, c.via) : was!.scope
        if (!scope) throw new Refusal("failed", "The Agent connection is not running here.")
        const link = rebind ? (scope.id?.startsWith("l_") ? scope.id : null) : was!.link
        const passName = rebind ? (c.pass ? await c.pass.name().catch(() => "An agent") : c.via === "person" ? "Settings" : "An agent") : was!.pass_name
        let id = was?.id
        if (!was) {
          const n = (await db().one<{ n: number }>("select count(*)::int as n from saved where member = $1", [c.person.id]))?.n ?? 0
          if (n >= SAVED_MAX) throw new Refusal("too_many", `At most ${SAVED_MAX} saved programs a person: delete one first, or build it into a plugin.`)
          id = "p" + randomBytes(8).toString("hex")
          await db().query("insert into saved (id, title, kind, spec, time_zone, code, member, link, scope, pass_name) values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)", [id, title, kind, spec, zone, code, c.person.id, link, JSON.stringify(scope), passName])
        } else {
          await db().query(
            `update saved set title = $2, kind = $3, spec = $4, time_zone = $5, code = $6, member = $7, link = $8, scope = $9::jsonb, pass_name = $10, changed_at = now(),
               state = case when state = 'stopped' then 'on' else state end, stopped_why = case when state = 'stopped' then null else stopped_why end where id = $1`,
            [id, title, kind, spec, zone, code, rebind ? c.person.id : was.member, link, JSON.stringify(scope), passName],
          )
        }
        // A webhook's secret is made in the vault, which checks signatures; the table never holds it.
        if (kind === "webhook") await small.make(hookName(SELF, id!), "whsec")
        const view = await savedView((await savedRow(id))!, c.person)
        return { ...view, message: kind === "webhook" ? "Saved. The sender signs with the webhook's secret: the person sees it once (or pastes the sender's own) in Settings, Saved programs." : `Saved: it runs ${view.when.charAt(0).toLowerCase()}${view.when.slice(1)}.` }
      },
    })
    const setState = (to: "on" | "paused", word: string) => async (i: any, c: { person: Person }) => {
      const s = await mine(c.person, i.id)
      await db().query("update saved set state = $2, stopped_why = null where id = $1", [s.id, to])
      return { id: s.id, state: to === "on" ? "On" : "Paused", message: `${s.title} is ${word}.` }
    }
    ctx.tool("pause_program", { does: "Edit", about: "Pause a saved program: its schedule stops and its webhook says it is not taking any, until it is resumed.", input: obj({ id: { type: "string" } }), activity: (i: any) => `paused the saved program ${i.id}`, run: setState("paused", "paused") })
    ctx.tool("resume_program", { does: "Edit", about: "Resume a saved program that was paused or stopped (once what failed is fixed).", input: obj({ id: { type: "string" } }), activity: (i: any) => `resumed the saved program ${i.id}`, run: setState("on", "on again") })
    ctx.tool("delete_program", {
      does: "Delete",
      about: "Delete a saved program, with its webhook's secret. Its past runs stay in the work list for a while.",
      input: obj({ id: { type: "string" } }),
      activity: (i: any) => `deleted the saved program ${i.id}`,
      run: async (i, c) => {
        const s = await mine(c.person, i.id)
        await db().query("delete from saved where id = $1", [s.id])
        if (s.kind === "webhook") await small.remove(hookName(SELF, s.id))
        return { id: s.id, message: `${s.title} is deleted.` }
      },
    })
    ctx.tool("run_program", {
      does: "Edit",
      about: "Run a saved program now, once, as it would run on its own (as its person, under its pass); input is what a webhook would bring. Follow it with triggers.program_runs.",
      input: obj({ id: { type: "string" }, input: { description: "What the program gets, as a webhook's { body, headers } would be." } }, ["id"]),
      activity: (i: any) => `ran the saved program ${i.id} by hand`,
      run: async (i, c) => {
        const s = await mine(c.person, i.id)
        const job = await enqueueSaved(s, i.input ?? null, undefined, actsAs(c.person))
        return { id: s.id, job: job ? runIdOf(job) : undefined, message: `${s.title} runs now. triggers.program_runs shows how it went; job(id) in a program reads it too.` }
      },
    })
    ctx.tool("program_runs", {
      does: "View",
      about: "A saved program's latest runs, newest first: when, how it went (its answer, or why it failed, and its logs), and tries.",
      input: obj({ id: { type: "string" } }),
      run: async (i, c) => {
        const s = await mine(c.person, i.id)
        const rows = await db().query<JobRow>("select * from jobs where plugin = $1 and trigger = $2 order by made_at desc limit 20", [SELF, s.id])
        const out = []
        for (const j of rows) {
          const run = await conn()?.runOf(runIdOf(j.id))
          out.push({
            job: runIdOf(j.id),
            state: j.state === "ready" && j.tries ? "retrying" : j.state,
            at: new Date(j.made_at).toISOString(),
            ...(j.done_at ? { endedAt: new Date(j.done_at).toISOString() } : {}),
            tries: j.tries,
            ...(j.started_by ? { startedBy: j.started_by.name } : {}),
            ...(run?.state === "done" ? { result: run.result } : {}),
            ...(j.error ? { error: j.error } : {}),
            ...(run?.logs?.length ? { logs: run.logs } : {}),
            ...(run ? { toolCalls: run.toolCalls } : {}),
          })
        }
        return out
      },
    })

    /** A saved program's webhook: the signature first, then a job. */
    async function savedWebhook(req: http.IncomingMessage, res: http.ServerResponse, id: string) {
      const s = await savedRow(id)
      if (!s || s.kind !== "webhook") return sendJson(res, 404, { ok: false, error: "no_such_tool", message: "There is no webhook here." })
      let body: Buffer
      try {
        body = await raw(req)
      } catch {
        return sendJson(res, 413, { ok: false, error: "bad_input", message: "It is too big: at most 1 MB." })
      }
      const name = hookName(SELF, s.id)
      const v = await verify(JSON.parse(s.spec) as Signature, { mac: (data, text) => small.mac(name, data, { text }), standard: (data, h) => small.standard(name, data, h) }, req.headers, body)
      if (!v.ok) return sendJson(res, 401, { ok: false, error: "not_allowed", message: v.why })
      if (s.state !== "on") return sendJson(res, 503, { ok: false, error: "not_running", message: `It is not taking webhooks now: it is ${s.state}.` })
      const type = String(req.headers["content-type"] ?? "")
      let parsed: unknown = body.toString("utf8")
      if (type.includes("json")) {
        try {
          parsed = JSON.parse(String(parsed) || "null")
        } catch {
          return sendJson(res, 400, { ok: false, error: "bad_input", message: "It says JSON and is not." })
        }
      }
      const keep = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["cookie", "authorization", "proxy-authorization"].includes(k)))
      const job = await enqueueSaved(s, { body: parsed, headers: keep }, v.slot)
      return sendJson(res, 202, { ok: true, ...(job ? { job: runIdOf(job) } : { again: true, message: "It came in before; it runs once." }) })
    }

    // ---------- webhooks: the signature before anything else ----------

    ctx.route("/_hook", async (req, res, url) => {
      const m = /^\/_hook\/([a-z][a-z0-9-]*)\/([a-z][a-z0-9_-]*)\/?$/.exec(url.pathname)
      if (!m) return false
      if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "bad_input", message: "A webhook is sent with POST." }, { allow: "POST" })
      if (m[1] === SELF) return savedWebhook(req, res, m[2]!)
      const d = def(m[1]!, m[2]!)
      if (!d || d.kind !== "webhook") return sendJson(res, 404, { ok: false, error: "no_such_tool", message: "There is no webhook here." })
      let body: Buffer
      try {
        body = await raw(req)
      } catch {
        return sendJson(res, 413, { ok: false, error: "bad_input", message: "It is too big: at most 1 MB." })
      }
      const r = await row(d.plugin, d.name)
      // The vault checks: it signs what came in with the secret it keeps, and only the signature comes back.
      const v = await verify(d.signature!, { mac: (data, text) => small.mac(hookName(d.plugin, d.name), data, { text }), standard: (data, h) => small.standard(hookName(d.plugin, d.name), data, h) }, req.headers, body)
      if (!v.ok) return sendJson(res, 401, { ok: false, error: "not_allowed", message: v.why })
      const why = await blocked(d, r, await makerOf(d.plugin))
      if (why) return sendJson(res, 503, { ok: false, error: "not_running", message: `It is not taking webhooks now: ${why}.` })
      const type = String(req.headers["content-type"] ?? "")
      let parsed: unknown = body.toString("utf8")
      if (type.includes("json")) {
        try {
          parsed = JSON.parse(String(parsed) || "null")
        } catch {
          return sendJson(res, 400, { ok: false, error: "bad_input", message: "It says JSON and is not." })
        }
      }
      const keep = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !["cookie", "authorization", "proxy-authorization"].includes(k)))
      // One delivery runs once: the standard way's id, else the signature and the body (a plain sender's resend).
      const id = await enqueue(d, { body: parsed, headers: keep }, v.slot)
      return sendJson(res, 202, { ok: true, ...(id ? { job: id } : { again: true, message: "It came in before; it runs once." }) })
    })
  },
})

function raw(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (c: Buffer) => {
      size += c.length
      if (size > BODY_LIMIT) {
        reject(new Error("too big"))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on("end", () => resolve(Buffer.concat(chunks)))
    req.on("error", reject)
  })
}
