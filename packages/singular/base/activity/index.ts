import { serverText } from "../../src/i18n.ts"
// Activity: one line for every change, send, spend and delete. Who did it (a person, their agent, or a trigger that
// runs as its starter or its maker), in which plugin, and how it went. The lines are written after every tool call that ran, and by
// the base's own work (a backup, an update, a stored sign-in used). Kept for a set time (a year unless the owner sets
// another, or for ever), cleared within the hour once past it; owners and admins read them in Settings, newest first.
import { type Db, type Person, plugin, Refusal, type Schema } from "../../src/index.ts"

/** What Activity offers the other plugins' code, as need("activity"). */
export type ActivityApi = {
  /** One line: the title says who did what; the detail, in a few words, where and how it went. */
  write: (l: { title: string; detail: string; plugin?: string; member?: string; does?: string; ok?: boolean }) => Promise<void>
}

export type Line = { id: number; at: string; title: string; detail: string; ok: boolean }

/** The keep-for choices Settings offers, in days; null is for ever. Any whole number of days works through the tool. */
export const KEEP_CHOICES = [30, 90, 365, 730, 2555, null] as const

/** "Maja's", or "your" for the person in dev, who is called You. */
const whose = (name: string) => (name === "You" ? "your" : `${name}'s`)

/** The newest this many lines show at once; "Show more" shows the next as many. */
export const PAGE = 50

/** A tool's own words, as a line's, for a tool that says no line of its own: its first sentence up to a colon or a bracket, starting small. */
export function plainWords(about: string): string {
  const first = about.split(/(?<=\.)\s/)[0]!.split(/:\s|\s\(/)[0]!.replace(/\.$/, "").trim()
  return /^[A-Z][a-z]/.test(first) ? first[0]!.toLowerCase() + first.slice(1) : first
}

export default plugin({
  start(ctx) {
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const titleOf = (name: string) => ctx.plugins().find((p) => p.name === name)?.title ?? name
    const isAdmin = (p: Person) => p.role === "Owner" || p.role === "Admin"

    const write: ActivityApi["write"] = async (l) => {
      await db().query("insert into lines (member, title, detail, plugin, does, ok) values ($1, $2, $3, $4, $5, $6)", [
        l.member ?? null,
        l.title.slice(0, 300),
        l.detail.slice(0, 600),
        l.plugin ?? null,
        l.does ?? null,
        l.ok ?? true,
      ])
    }
    ctx.provide("activity", { write } satisfies ActivityApi)

    // After every call that ran: a line for each change, send, spend and delete. Looking is not a line.
    ctx.after(async (c, o) => {
      if (c.does === "View") return
      const trigger = c.trigger ? (ctx.need<{ title: (id: string) => string | undefined }>("triggers")?.title(c.trigger) ?? c.trigger) : undefined
      const who = trigger ? `${trigger}, ${whose(c.person.name)} trigger,` : c.via === "agent" ? `${whose(c.person.name).replace(/^your$/, "Your")} agent` : c.person.name
      const title = o.ok && o.line ? `${who} ${o.line}` : `${who.replace(/,$/, "")}: ${plainWords(c.about)}`
      const how = !o.ok ? `failed: ${o.error.message}` : c.approved ? `approved by ${c.approved.by.id === c.person.id ? c.person.name : c.approved.by.name}` : "done"
      await write({ title, detail: [titleOf(c.plugin.name), c.does, how].join(" · "), plugin: c.plugin.name, member: c.person.id, does: c.does, ok: o.ok })
    })

    const list = async (person: Person, words: string, before?: number) => {
      if (!isAdmin(person)) throw new Refusal("not_allowed", serverText("server.activity.activityIsForTheOwnerAnd"))
      const params: unknown[] = []
      const where: string[] = []
      if (before) {
        params.push(before)
        where.push(`id < $${params.length}`)
      }
      for (const w of words.split(/\s+/).filter(Boolean).slice(0, 8)) {
        params.push(`%${w.replace(/[\\%_]/g, (x) => "\\" + x)}%`)
        where.push(`(title ilike $${params.length} or detail ilike $${params.length})`)
      }
      const rows = await db().query<{ id: string | number; at: string; title: string; detail: string; ok: boolean }>(
        `select id, at, title, detail, ok from lines ${where.length ? "where " + where.join(" and ") : ""} order by id desc limit ${PAGE + 1}`,
        params,
      )
      return {
        keepDays: await keepDays(),
        lines: rows.slice(0, PAGE).map((r) => ({ id: Number(r.id), at: new Date(r.at).toISOString(), title: r.title, detail: r.detail, ok: r.ok })),
        more: rows.length > PAGE,
      }
    }

    const keepDays = async () => {
      const r = await db().one<{ days: number | null }>("select days from keep where id = 1")
      return r ? r.days : 365
    }
    /** Lines older than the keep-for time go: run when Activity starts, then every hour (a box at a time is enough). */
    const clear = async () => {
      const days = await keepDays()
      if (days === null) return 0
      return (await db().query("delete from lines where at < now() - make_interval(days => $1::int) returning id", [days])).length
    }
    let timer: NodeJS.Timeout | undefined
    ctx.onStarted(() => {
      void clear().catch((e) => ctx.log(`clearing old lines failed: ${e?.message ?? e}`))
      timer = setInterval(() => void clear().catch((e) => ctx.log(`clearing old lines failed: ${e?.message ?? e}`)), 3600_000)
      timer.unref()
    })
    stopActivity = () => timer && clearInterval(timer)

    const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({ type: "object", properties, required })
    ctx.tool("list", {
      roles: ["Owner", "Admin"],
      does: "View",
      about: `Activity, newest first, ${PAGE} lines at a time (owners and admins): who did what, where, how it went. Search with words; pass the last id as before for the next lines.`,
      input: obj({ words: { type: "string", description: "Only lines holding all these words." }, before: { type: "integer", description: "Only lines older than this line's id." } }, []),
      run: (i, c) => list(c.person, String(i?.words ?? ""), i?.before ? Number(i.before) : undefined),
    })
    ctx.tool("keep", {
      roles: ["Owner"],
      does: "Edit",
      about: "Set how long Activity keeps its lines (the owner only): a number of days, or null for ever. A year unless set; older lines are cleared within the hour. The law may ask for a minimum: check before shortening it.",
      input: obj({ days: { type: ["integer", "null"], minimum: 1, description: "Days to keep a line, like 365; null keeps them for ever." } }),
      activity: (i: any) => (i.days === null ? serverText("server.activity.setActivityToKeepItsLines") : serverText("server.activity.setActivityToKeepItsLines2", { days: i.days })),
      run: async (i: { days: number | null }, c) => {
        if (c.person.role !== "Owner") throw new Refusal("not_allowed", serverText("server.activity.onlyTheOwnerSetsHowLong"))
        const days = i.days === null ? null : Number(i.days)
        if (days !== null && (!Number.isInteger(days) || days < 1)) throw new Refusal("bad_input", serverText("server.activity.sayAWholeNumberOfDays"))
        await db().query("update keep set days = $1 where id = 1", [days])
        return { keepDays: days, cleared: await clear() }
      },
    })
    ctx.tool("delete", {
      roles: ["Owner"],
      does: "Delete",
      about: "Delete Activity lines older than a date (the owner only). Lines older than the keep-for time also go by themselves within the hour.",
      input: obj({ before: { type: "string", description: "A date, like 2026-01-31: lines older than it go." } }),
      activity: (i: any, r: any) => serverText("server.activity.deletedActivityLinesOlderThan", { value: r?.deleted ?? "the", before: i.before }),
      run: async (i, c) => {
        if (c.person.role !== "Owner") throw new Refusal("not_allowed", serverText("server.activity.onlyTheOwnerDeletesActivityLines"))
        const at = new Date(String(i.before))
        if (Number.isNaN(at.getTime())) throw new Refusal("bad_input", serverText("server.activity.isNotADateSayIt", { before: i.before }))
        const r = await db().query("delete from lines where at < $1 returning id", [at.toISOString()])
        return { deleted: r.length }
      },
    })
  },
  stop() {
    stopActivity?.()
  },
})

let stopActivity: (() => void) | undefined
