// The sandbox, offered to plugins: ctx.sandbox in a plugin's code (need("sandbox").for(plugin) in a base plugin's).
// A plugin runs a program it keeps (a saved workflow, say) with the few functions it gives it, by name, and nothing
// else: no tools, no network, no files, no modules, no clock to wait on. Each run has its limits.
//
// Given an id, a run is kept: each call's answer is written down as it comes, so a run taken up again (after a restart,
// or a trigger's step tried again) gets the answers it had and makes no call twice. A run that finished gives its answer
// again without running. Only a call that was still going when it stopped, or one that failed, is made again.
import { createHash } from "node:crypto"
import { type Db, type ProgramLimits, Refusal, type SandboxCtx } from "../../src/index.ts"
import { fnNameOk, LIMITS, runGiven } from "./sandbox.ts"

/** What need("sandbox") gives a base plugin. */
export type SandboxApi = { for: (plugin: string) => SandboxCtx }

/** Kept runs and their calls go after this long. */
const KEEP_DAYS = 30

const hash = (s: string) => createHash("sha256").update(s).digest("base64url")

type RunRow = { plugin: string; id: string; code_hash: string; input_hash: string; state: "running" | "done" | "failed"; answer: unknown; error: any; logs: string[] | null; made_at: Date; ended_at: Date | null }

export function programs(db: () => Db, o: { halted: () => boolean; log: (line: string) => void }) {
  /** Runs going on this box: Singular stopping ends them, to be taken up again. */
  const going = new Set<AbortController>()

  const limitsOf = (l: ProgramLimits | undefined) => {
    const num = (v: unknown, max: number, def: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), max) : def)
    return {
      ...LIMITS,
      ms: num(l?.ms, LIMITS.backgroundMs, LIMITS.ms),
      calls: num(l?.calls, LIMITS.calls, LIMITS.calls),
      memory: num(l?.memory, LIMITS.memory, LIMITS.memory),
      answer: num(l?.answer, LIMITS.answer, LIMITS.answer),
    }
  }

  const forPlugin = (plugin: string): SandboxCtx => ({
    async run(r) {
      const code = typeof r?.code === "string" ? r.code : ""
      const fns = r?.functions && typeof r.functions === "object" ? r.functions : {}
      const names = Object.keys(fns).filter((n) => typeof fns[n] === "function")
      const bad = Object.keys(fns).filter((n) => !names.includes(n) || !fnNameOk(n))
      if (bad.length) throw new Refusal("bad_input", `Each function needs a plain name (like fetch or add) and to be a function: ${bad.join(", ")}.`)
      if (r.id !== undefined && (typeof r.id !== "string" || !r.id.trim() || r.id.length > 200)) throw new Refusal("bad_input", "A run's id is text, at most 200 characters.")
      if (o.halted()) throw new Refusal("not_running", "Singular is stopping: run it again once it has started.")
      const input = r.input === undefined ? null : JSON.parse(JSON.stringify(r.input))
      const limits = limitsOf(r.limits)
      const id = r.id
      const stop = new AbortController()

      // A kept run: its record, held by this box while it runs (another box takes it up only once it stops renewing).
      const recorded = new Map<number, { name: string; args: string; value: unknown }>()
      let renew: NodeJS.Timeout | undefined
      if (id !== undefined) {
        const codeHash = hash(code)
        const inputHash = hash(JSON.stringify(input))
        await db().query("insert into program_runs (plugin, id, code_hash, input_hash) values ($1, $2, $3, $4) on conflict (plugin, id) do nothing", [plugin, id, codeHash, inputHash])
        const had = await db().one<RunRow>("select * from program_runs where plugin = $1 and id = $2", [plugin, id])
        if (!had) throw new Refusal("failed", `The run "${id}" could not be kept.`)
        if (had.code_hash !== codeHash || had.input_hash !== inputHash) throw new Refusal("bad_input", `The run "${id}" was started with ${had.code_hash !== codeHash ? "another program" : "another input"}: give a new id, or forget it first.`)
        const calls = (await db().query<{ n: number }>("select count(*)::int as n from program_calls where plugin = $1 and run = $2", [plugin, id]))[0]?.n ?? 0
        if (had.state === "done") return { ok: true, result: had.answer, logs: had.logs ?? [], made: 0, replayed: calls, kept: true }
        for (const c of await db().query<{ n: number; name: string; args: string; value: unknown }>("select n, name, args, value from program_calls where plugin = $1 and run = $2", [plugin, id])) recorded.set(c.n, c)
        const claimed = await db().one("update program_runs set claimed_at = now(), state = 'running' where plugin = $1 and id = $2 and (claimed_at is null or claimed_at < now() - interval '2 minutes') returning id", [plugin, id])
        if (!claimed) throw new Refusal("failed", `The run "${id}" is going already.`)
        renew = setInterval(() => void db().query("update program_runs set claimed_at = now() where plugin = $1 and id = $2", [plugin, id]).catch(() => {}), 30_000)
        renew.unref()
      }

      let at = 0
      let made = 0
      let replayed = 0
      /** What a function threw that ends the run (a trigger's pause, Singular stopping): thrown again from run. */
      let ended: { thrown: unknown } | undefined
      /** Taken up again, it called something else where it called before: it fails, and makes no call. */
      let wentAnotherWay: { code: string; message: string } | undefined
      going.add(stop)
      try {
        let ran = await runGiven(code, {
          functions: names,
          input,
          signal: stop.signal,
          fn: async (name, args) => {
            if (ended || wentAnotherWay) throw new Error("It was stopped.")
            const n = at++
            const key = JSON.stringify(args ?? [])
            const before = recorded.get(n)
            if (before) {
              if (before.name !== name || before.args !== key) {
                // Taken up again, it went another way: stopped rather than make a call twice.
                wentAnotherWay = { code: "failed", message: `Taken up again, the program called ${name} where it called ${before.name} before (call ${n + 1}): it was stopped rather than make a call twice. Keep a program's calls the same each time it runs (no clock or random numbers in what it sends).` }
                stop.abort()
                throw new Error("It was stopped.")
              }
              replayed++
              return before.value
            }
            if (o.halted()) {
              ended = { thrown: new Refusal("not_running", "Singular is stopping: this run is taken up again with the same id.") }
              stop.abort()
              throw ended.thrown
            }
            let value: unknown
            try {
              made++
              value = await fns[name]!(...(Array.isArray(args) ? args : []))
            } catch (e: any) {
              // Not an Error (a trigger's pause), one with code "stopped" (the plugin's own way to end it there), or the
              // plugin's process gone: the run ends here, its call unrecorded, and run throws it.
              if (!(e instanceof Error) || (e as any).code === "stopped" || (e as any).code === "not_running") {
                ended = { thrown: e }
                stop.abort()
              }
              throw e
            }
            const v = value === undefined ? null : JSON.parse(JSON.stringify(value))
            // Made and answered: written down even when the run is ending, so it is not made again.
            if (id !== undefined) {
              await db().query("insert into program_calls (plugin, run, n, name, args, value) values ($1, $2, $3, $4, $5, $6::jsonb) on conflict (plugin, run, n) do nothing", [plugin, id, n, name, key, JSON.stringify(v)])
            }
            if (ended) throw new Error("It was stopped.")
            return v
          },
        }, limits)
        if (wentAnotherWay) ran = { ok: false, error: wentAnotherWay, logs: ran.logs }
        else if (!ended && stop.signal.aborted) ended = { thrown: new Refusal("not_running", "Singular is stopping: this run is taken up again with the same id.") }
        if (ended) throw ended.thrown
        if (id !== undefined) {
          if (ran.ok) await db().query("update program_runs set state = 'done', answer = $3::jsonb, error = null, logs = $4::jsonb, ended_at = now(), claimed_at = null where plugin = $1 and id = $2", [plugin, id, JSON.stringify(ran.result ?? null), JSON.stringify(ran.logs)])
          else await db().query("update program_runs set state = 'failed', error = $3::jsonb, logs = $4::jsonb, ended_at = now(), claimed_at = null where plugin = $1 and id = $2", [plugin, id, JSON.stringify(ran.error), JSON.stringify(ran.logs)])
        }
        return { ...ran, made, replayed }
      } finally {
        going.delete(stop)
        if (renew) clearInterval(renew)
        // Ended mid-way (stopping, a pause): let go of it, so the next try takes it up at once.
        if (id !== undefined && ended) await db().query("update program_runs set claimed_at = null where plugin = $1 and id = $2 and state = 'running'", [plugin, id]).catch(() => {})
      }
    },
    async get(id) {
      const r = await db().one<RunRow>("select * from program_runs where plugin = $1 and id = $2", [plugin, String(id)])
      if (!r) return undefined
      const calls = (await db().query<{ n: number }>("select count(*)::int as n from program_calls where plugin = $1 and run = $2", [plugin, r.id]))[0]?.n ?? 0
      return {
        id: r.id,
        state: r.state,
        ...(r.state === "done" ? { result: r.answer } : {}),
        ...(r.state === "failed" ? { error: r.error } : {}),
        calls,
        startedAt: new Date(r.made_at).toISOString(),
        ...(r.ended_at ? { endedAt: new Date(r.ended_at).toISOString() } : {}),
      }
    },
    async forget(id) {
      await db().query("delete from program_calls where plugin = $1 and run = $2", [plugin, String(id)])
      await db().query("delete from program_runs where plugin = $1 and id = $2", [plugin, String(id)])
    },
  })

  return {
    forPlugin,
    /** Singular is stopping: every run going here ends, its record kept, to be taken up again. */
    stopAll() {
      for (const c of going) c.abort()
    },
    /** Kept runs older than a month, finished or left, go. */
    async tidy() {
      await db().query(`delete from program_calls c using program_runs r where c.plugin = r.plugin and c.run = r.id and coalesce(r.ended_at, r.made_at) < now() - interval '${KEEP_DAYS} days'`)
      await db().query(`delete from program_runs where coalesce(ended_at, made_at) < now() - interval '${KEEP_DAYS} days'`)
    },
  }
}
