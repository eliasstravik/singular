// The call history: one row for each call an agent makes through /mcp (search, execute, show, each tool a program
// calls, a background run's end): who, through which pass, which tool and service, which logins it used, how it went
// and how long it took. Never what went in or came out. Kept 30 days. Each person reads their own (their agents too,
// through agent.calls); owners and admins read everyone's.
import { type Db, type Person, Refusal } from "../../src/index.ts"
import type { Scope } from "./scope.ts"

/** How long a call stays in the history. */
export const KEEP_DAYS = 30
/** The newest this many calls show at once; ask with before for the next. */
export const PAGE = 50

export type CallLine = {
  id: number
  at: string
  /** The person, by name (for owners and admins reading everyone's). */
  person: string
  /** The pass the agent came through: its id (to filter by) and its name. */
  pass: string | null
  passName: string
  tool: string
  service: string | null
  logins: string[]
  ok: boolean
  error: string | null
  ms: number
  job: string | null
}

export type CallsQuery = { pass?: string; service?: string; tool?: string; failed?: boolean; since?: string; until?: string; before?: number; everyone?: boolean; member?: string; limit?: number }

/** The pass a call came through, as an id to filter by: a key's, else the link's, else the app sign-in's; none on the machine itself. */
export const passIdOf = (scope: Scope): string | null => (scope.grant?.key ? scope.grant.id : (scope.id ?? scope.grant?.id ?? null))

/** A narrow pass (some plugins or tools only) reads only its own calls. */
export const isNarrow = (scope: Scope) => !!(scope.plugins || scope.tools || scope.limits?.services)

/**
 * The service a tool belongs to: a service added in Services by its name (services.gmail_send: gmail), any other
 * plugin's tool by its plugin; none for search, execute and show.
 */
export function serviceOf(tool: string): string | null {
  const dot = tool.indexOf(".")
  if (dot < 0) return null
  const plugin = tool.slice(0, dot)
  if (plugin === "screen") return null
  if (plugin === "services") {
    const rest = tool.slice(dot + 1)
    const us = rest.indexOf("_")
    return us > 0 ? rest.slice(0, us) : plugin
  }
  return plugin
}

/** An error as the history keeps it: its code and its message, cut short. */
export function errorOf(e: unknown): string {
  const x = e as any
  const code = typeof x?.code === "string" ? x.code : "failed"
  return `${code}: ${String(x?.message ?? x)}`.slice(0, 300)
}

export function callHistory(db: () => Db, o: { nameOf: (member: string) => Promise<string | undefined>; log: (line: string) => void }) {
  const record = async (c: { member: string; kind?: string; pass: string | null; passName: string; tool: string; ok: boolean; error?: unknown; ms: number; logins?: string[]; job?: string }) => {
    try {
      await db().query("insert into calls (member, kind, pass, pass_name, tool, service, logins, ok, error, ms, job) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)", [
        c.member,
        c.kind ?? "member",
        c.pass,
        c.passName.slice(0, 200),
        c.tool.slice(0, 200),
        serviceOf(c.tool),
        c.logins?.length ? c.logins.slice(0, 20).map((l) => l.slice(0, 200)) : null,
        c.ok,
        c.ok ? null : errorOf(c.error),
        Math.max(0, Math.round(c.ms)),
        c.job ?? null,
      ])
    } catch (e: any) {
      o.log(`A call was not written to the history: ${e?.message ?? e}`)
    }
  }

  /** Calls, newest first: the person's own; everyone's for owners and admins who ask. */
  const list = async (person: Person, q: CallsQuery) => {
    const admin = person.role === "Owner" || person.role === "Admin"
    if ((q.everyone || (q.member && q.member !== person.id)) && !admin) throw new Refusal("not_allowed", "Only owners and admins read other people's calls.")
    const params: unknown[] = []
    const where: string[] = []
    const add = (sql: (n: string) => string, v: unknown) => {
      params.push(v)
      where.push(sql(`$${params.length}`))
    }
    if (q.member) add((n) => `member = ${n}`, q.member)
    else if (!q.everyone) add((n) => `member = ${n}`, person.id)
    if (q.pass) add((n) => `(pass = ${n} or lower(pass_name) = lower(${n}))`, String(q.pass))
    if (q.service) add((n) => `service = ${n}`, String(q.service).toLowerCase())
    if (q.tool) add((n) => `tool = ${n}`, String(q.tool))
    if (q.failed) where.push("not ok")
    const date = (v: string, what: string) => {
      const d = new Date(v)
      if (Number.isNaN(d.getTime())) throw new Refusal("bad_input", `${what} is a date or a time, like 2026-01-31 or 2026-01-31T09:00:00Z: not "${v}".`)
      return d.toISOString()
    }
    if (q.since) add((n) => `at >= ${n}`, date(q.since, "since"))
    if (q.until) add((n) => `at < ${n}`, date(q.until, "until"))
    if (q.before) add((n) => `id < ${n}`, Number(q.before))
    const limit = Math.min(200, Math.max(1, Math.floor(Number(q.limit) || PAGE)))
    const rows = await db().query<{ id: string | number; at: string; member: string; pass: string | null; pass_name: string; tool: string; service: string | null; logins: string[] | null; ok: boolean; error: string | null; ms: number; job: string | null }>(
      `select id, at, member, pass, pass_name, tool, service, logins, ok, error, ms, job from calls ${where.length ? "where " + where.join(" and ") : ""} order by id desc limit ${limit + 1}`,
      params,
    )
    const names = new Map<string, string>()
    const nameOf = async (m: string) => {
      if (m === person.id) return person.name
      if (!names.has(m)) names.set(m, (await o.nameOf(m).catch(() => undefined)) ?? "Someone no longer here")
      return names.get(m)!
    }
    const calls: CallLine[] = []
    for (const r of rows.slice(0, limit))
      calls.push({ id: Number(r.id), at: new Date(r.at).toISOString(), person: await nameOf(r.member), pass: r.pass, passName: r.pass_name, tool: r.tool, service: r.service, logins: r.logins ?? [], ok: r.ok, error: r.error, ms: r.ms, job: r.job })
    // The passes and services seen in the kept calls, to filter by.
    const mine = q.member || !q.everyone ? [q.member ?? person.id] : undefined
    const passes = await db().query<{ pass: string | null; name: string }>(
      `select pass, max(pass_name) as name from calls ${mine ? "where member = $1" : ""} group by pass order by max(id) desc limit 50`,
      mine ?? [],
    )
    const services = await db().query<{ service: string }>(`select distinct service from calls where service is not null ${mine ? "and member = $1" : ""} order by service limit 100`, mine ?? [])
    return { calls, more: rows.length > limit, keepDays: KEEP_DAYS, passes: passes.map((p) => ({ id: p.pass, name: p.name })), services: services.map((s) => s.service) }
  }

  /** Calls older than the keep time go: run when the plugin starts, then every hour. */
  const clear = async () => (await db().query("delete from calls where at < now() - make_interval(days => $1::int) returning id", [KEEP_DAYS])).length

  return { record, list, clear }
}
