import { serverText } from "../../src/i18n.ts"
// Approvals: what waits for a person's yes. An approval is one record holding the exact call. A person answers it on
// the Approvals page, on the page it is about, in the chat or on the machine; no tool lets an agent answer one. On a
// yes, Singular itself runs that call, whether or not the agent is still there.
import { randomBytes } from "node:crypto"
import type http from "node:http"
import { type Answers, type Db, type Person, plugin, type PluginCtx, type Question, Refusal, type Schema, type Via } from "../../src/index.ts"
import { BodyTooLarge, readBody, sameOrigin, sendJson } from "../../src/page.ts"

export type Approval = {
  id: string
  tool: string
  input: unknown
  asker: string
  asker_kind: string
  answered_by: "self" | "admins"
  /** Someone else who may answer besides the owner and admins: a plugin's maker. */
  for_member: string | null
  via: "person" | "agent"
  about: string
  title: string | null
  kind: string | null
  state: "waiting" | "declined" | "done" | "failed"
  outcome: unknown
  answerer: string | null
  answered_where: string | null
  made_at: string
  answered_at: string | null
  /** A question: the form the person fills in. */
  form: Question | null
  answers: Answers | null
  approved_by: string | null
  /** The most the call may spend, in dollars (numeric: the database gives it as text). */
  spend: string | number | null
  /** The standing yes that approved it at once, when one did. */
  standing: string | null
}

/** A standing yes: one person's yes, once, to one tool's paid calls up to an amount a run and an amount a month. */
export type Standing = {
  id: string
  member: string
  tool: string
  per_run: string | number
  per_month: string | number
  made_from: string | null
  made_at: string
  revoked_at: string | null
  revoked_by: string | null
}

/** A standing yes as its person sees it: the caps, and what calls under it spent this month. */
export type StandingView = { id: string; tool: string; plugin: string; perRun: number; perMonth: number; spentThisMonth: number; leftThisMonth: number; callsThisMonth: number; madeAt: string }

/** What a person asks for while they say yes: don't ask again for this tool up to these amounts, in dollars. */
export type StandingAsk = { perRun: number; perMonth: number }

export type AskInput = { tool: string; input: unknown; person: Person; answeredBy: "self" | "admins" | "maker"; maker?: string; about: string; title?: string; kind?: string; via?: "person" | "agent"; form?: Question; spend?: number }

/** What Approvals offers the other plugins' code, as need("approvals"). */
export type ApprovalsApi = {
  ask: (a: AskInput) => Promise<string>
  /** A tool asked its person a question mid-call (a needs_answer refusal): hold the call until they answer. */
  question: (tool: string, input: unknown, person: Person, via: Via, refusal: { message: string; detail?: unknown }) => Promise<{ waitingForAnswer: true; id: string; question: string; fields: unknown[]; message: string }>
  /** One approval, for its asker or someone who may answer it. */
  get: (id: string, person: Person) => Promise<View | undefined>
  /** Approvals this person may answer, newest first; with no person, every one waiting (for the machine). */
  waiting: (person?: Person) => Promise<View[]>
  /**
   * Answer it. `where` says where it was answered: "command", "approvals", "page", "chat". A yes to a call that says
   * what it may spend can also be a standing yes (`standing`): its tool's next calls inside both caps run at once.
   */
  answer: (id: string, person: Person, yes: boolean, where: string, values?: Record<string, unknown>, standing?: StandingAsk) => Promise<View>
  /** This person's standing yeses, with what calls under each spent this month. */
  standing: (person: Person) => Promise<StandingView[]>
  /** Take back a standing yes of this person's: its tool asks again. */
  revoke: (id: string, person: Person) => Promise<void>
  /** A call approved with a spend says what it really spent, when less: the month's count goes down by the rest. */
  settle: (id: string, spent: number) => Promise<void>
  /** On the machine: answer as the person it is for (the asker, or the owner for an admins' approval). */
  answerOnMachine: (id: string, yes: boolean) => Promise<View>
  /** Hear each approval once it is answered and has run (or was declined): for events to agents. */
  onAnswered: (fn: (v: View) => void) => void
  /** Take back one that still waits, for the plugin's code that asked (a trigger whose code changed again). */
  withdraw: (id: string) => Promise<void>
}

export type View = {
  id: string
  title: string
  kind: string
  about: string
  tool: string
  plugin: string
  input: unknown
  state: Approval["state"]
  asker: string
  askedBy: string
  askerRole?: string
  via: "person" | "agent"
  answeredBy?: string
  answerer?: string
  where?: string
  outcome?: unknown
  /** For a question: what the person fills in. */
  question?: Question
  madeAt: string
  at: string
  /** Whether the person looking may answer it. */
  mayAnswer?: boolean
  /** The most the call may spend, in dollars, when it says. */
  spend?: number
  /** Whether the person looking may make their yes a standing one (their own call that says what it may spend). */
  mayStand?: boolean
  /** The standing yes it ran under, when one approved it at once. */
  standing?: string
}

type People = {
  person: (id: string) => Promise<Person | undefined>
  admins: () => Promise<Person[]>
  who: (req: http.IncomingMessage) => Promise<Person | undefined>
  makerOf: (plugin: string) => Promise<Person | undefined>
}

const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({ type: "object", properties, required })

export default plugin({
  start(ctx) {
    let db: Db | undefined
    const q = () => (db ??= ctx.from<Db>("db"))
    const people = () => {
      const p = ctx.need<People>("people")
      if (!p) throw new Error("Approvals needs the Members plugin: add base:members before base:approvals.")
      return p
    }
    const titleOf = (name: string) => ctx.plugins().find((p) => p.name === name)?.title ?? name
    /** The plugin an approval is about: the tool's own, or for a base tool (Share, say) the plugin it names. */
    const aboutPlugin = (a: Approval) => {
      const own = a.tool.split(".")[0]!
      const named = (a.input as any)?.plugin
      return ctx.plugins().find((p) => p.name === own)?.from === "base" && typeof named === "string" ? named : own
    }
    const requester = (a: Approval) => a.asker_kind === "user"
      ? ctx.need<{ person: (id: string) => Promise<Person | undefined> }>("users")?.person(a.asker)
      : people().person(a.asker)
    const isAsker = (a: Approval, p: Person) => a.asker === p.id && a.asker_kind === (p.kind ?? "member")
    const mayAnswer = (a: Approval, p: Person) =>
      a.answered_by === "self" ? isAsker(a, p) : a.asker !== p.id && (p.role === "Owner" || p.role === "Admin" || a.for_member === p.id)
    const spendOf = (a: Approval) => (a.spend === null || a.spend === undefined ? undefined : Number(a.spend))
    /** A standing yes is only ever a member's own, to their own agent's paid call: never someone else's, never a question. */
    const mayStand = (a: Approval, p: Person) => a.state === "waiting" && a.answered_by === "self" && isAsker(a, p) && a.asker_kind === "member" && !a.form && spendOf(a) !== undefined
    const view = async (a: Approval, looking?: Person): Promise<View> => {
      const asker = await requester(a)
      const answerer = a.answerer ? a.answerer === a.asker ? asker : await people().person(a.answerer) : undefined
      const pl = aboutPlugin(a)
      return {
        id: a.id,
        title: a.title ?? a.about,
        kind: a.kind ?? "Approval",
        about: a.about,
        tool: a.tool,
        plugin: titleOf(pl),
        input: a.input,
        state: a.state,
        asker: a.asker,
        askedBy: asker?.name ?? "someone who has left",
        ...(asker ? { askerRole: asker.role } : {}),
        via: a.via,
        ...(answerer ? { answeredBy: answerer.name, answerer: answerer.id } : {}),
        ...(a.answered_where ? { where: a.answered_where } : {}),
        ...(a.outcome !== null && a.outcome !== undefined ? { outcome: a.outcome } : {}),
        ...(a.form ? { question: a.form } : {}),
        madeAt: new Date(a.made_at).toISOString(),
        at: new Date(a.answered_at ?? a.made_at).toISOString(),
        ...(looking ? { mayAnswer: a.state === "waiting" && mayAnswer(a, looking) } : {}),
        ...(spendOf(a) !== undefined ? { spend: spendOf(a) } : {}),
        ...(looking && mayStand(a, looking) ? { mayStand: true } : {}),
        ...(a.standing ? { standing: a.standing } : {}),
      }
    }
    const expires = "made_at <= now() - interval '7 days'"
    const expire = (id?: string) => q().query(
      `update approvals set state = 'declined', answered_where = 'expired', answered_at = now(), outcome = $1::jsonb where state = 'waiting' and ${expires}${id === undefined ? "" : " and id = $2"}`,
      [JSON.stringify({ ok: false, error: "expired", message: serverText("server.approvals.thisApprovalExpiredAfterSevenDays") }), ...(id === undefined ? [] : [id])],
    )
    const one = async (id: string) => {
      const key = String(id ?? "")
      await expire(key)
      return q().one<Approval>("select * from approvals where id = $1", [key])
    }
    const newId = (p: string) => p + randomBytes(9).toString("base64url")

    /** A question's answer from what the person typed: every required field, a choice one of its options. */
    const valuesFor = (form: Question, values: Record<string, unknown> | undefined): Record<string, string> => {
      const out: Record<string, string> = {}
      for (const f of form.fields ?? []) {
        const v = String(values?.[f.name] ?? "").trim().slice(0, 2000)
        if (!v && f.required !== false) throw new Refusal("bad_input", serverText("server.approvals.fillIn", { label: f.label }))
        if (v && f.kind === "choice" && f.options && !f.options.includes(v)) throw new Refusal("bad_input", serverText("server.approvals.isOneOf", { label: f.label, value: f.options.join(", ") }))
        if (v && f.kind === "number" && !Number.isFinite(Number(v))) throw new Refusal("bad_input", serverText("server.approvals.isANumber", { label: f.label }))
        out[f.name] = v
      }
      return out
    }
    /** Hold a call that asked a question: a new approval of kind Question, or the same one again with the next question. */
    const holdQuestion = async (detail: unknown, o: { tool: string; input: unknown; person: Person; via: Via; again?: Approval; approvedBy?: string }) => {
      const form = (detail as any)?.question as Question | undefined
      if (!form?.question) throw new Refusal("failed", serverText("server.approvals.theToolAskedAQuestionWith"))
      const title = form.question.slice(0, 200)
      if (o.again) {
        await q().query("update approvals set state = 'waiting', made_at = now(), form = $2::jsonb, title = $3, kind = 'Question', answerer = null, answered_where = null, answered_at = null, outcome = null, approved_by = coalesce(approved_by, $4) where id = $1", [o.again.id, JSON.stringify(form), title, o.approvedBy ?? null])
        nudge([o.again.asker])
        return o.again.id
      }
      const id = newId("a_")
      await q().query("insert into approvals (id, tool, input, asker, answered_by, via, about, title, kind, form, asker_kind) values ($1, $2, $3::jsonb, $4, 'self', $5, $6, $7, 'Question', $8::jsonb, $9)", [
        id,
        o.tool,
        JSON.stringify(o.input ?? {}),
        o.person.id,
        o.via === "agent" ? "agent" : "person",
        `${o.tool} asks: ${form.question}`.slice(0, 500),
        title,
        JSON.stringify(form),
        o.person.kind ?? "member",
      ])
      nudge([o.person.id])
      return id
    }

    // ---------- standing yeses ----------

    /** The most a standing yes may be: a guard against a slip of the finger (an extra zero or three). */
    const MOST = 1_000_000
    const money = (n: number) => Math.round(n * 100) / 100
    /** A standing yes's caps from what the person typed: a run's at least what this call may spend, a month's at least a run's. */
    const capsFor = (a: Approval, p: Person, s: StandingAsk): StandingAsk => {
      if (!mayStand(a, p)) throw new Refusal("not_allowed", serverText("server.approvals.standingOnlyOwn"))
      const perRun = money(Number(s.perRun))
      const perMonth = money(Number(s.perMonth))
      if (!Number.isFinite(perRun) || perRun <= 0 || perRun > MOST) throw new Refusal("bad_input", serverText("server.approvals.standingRunAmount", { most: MOST }))
      if (!Number.isFinite(perMonth) || perMonth < perRun || perMonth > MOST) throw new Refusal("bad_input", serverText("server.approvals.standingMonthAmount"))
      if (perRun < spendOf(a)!) throw new Refusal("bad_input", serverText("server.approvals.standingRunBelowCall", { spend: spendOf(a) }))
      return { perRun, perMonth }
    }
    /** Keep a standing yes: the person's one live one for this tool, in place of any before it. */
    const stand = async (a: Approval, p: Person, caps: StandingAsk) => {
      const id = newId("s_")
      await q().tx(async (t) => {
        await t.query("update standing set revoked_at = now(), revoked_by = $3 where member = $1 and tool = $2 and revoked_at is null", [p.id, a.tool, p.id])
        await t.query("insert into standing (id, member, tool, per_run, per_month, made_from) values ($1, $2, $3, $4, $5, $6)", [id, p.id, a.tool, caps.perRun, caps.perMonth, a.id])
      })
      await ctx
        .need<{ write: (l: { title: string; detail: string; plugin?: string; member?: string; ok?: boolean }) => Promise<void> }>("activity")
        ?.write({ title: serverText("server.approvals.standingMade", { name: p.name, tool: a.tool, run: caps.perRun, month: caps.perMonth }), detail: [titleOf(aboutPlugin(a)), serverText("server.approvals.standingKind")].join(" · "), plugin: aboutPlugin(a), member: p.id, ok: true })
    }
    /** What calls under a standing yes spent this calendar month, and how many there were. Declined ones never ran. */
    const usedSql = "select coalesce(sum(spend), 0) as spent, count(*)::int as calls from approvals where standing = $1 and made_at >= date_trunc('month', now()) and state <> 'declined'"
    const standingView = async (s: Standing): Promise<StandingView> => {
      const u = (await q().one<{ spent: string; calls: number }>(usedSql, [s.id]))!
      const spent = money(Number(u.spent))
      return { id: s.id, tool: s.tool, plugin: titleOf(s.tool.split(".")[0]!), perRun: Number(s.per_run), perMonth: Number(s.per_month), spentThisMonth: spent, leftThisMonth: money(Math.max(0, Number(s.per_month) - spent)), callsThisMonth: u.calls, madeAt: new Date(s.made_at).toISOString() }
    }

    const hearers: ((v: View) => void)[] = []
    const told = async (id: string) => {
      const a = await one(id)
      if (!a || a.state === "waiting") return
      const v = await view(a)
      for (const h of hearers) {
        try {
          h(v)
        } catch {}
      }
    }
    const answer = async (id: string, person: Person, yes: boolean, where: string, values?: Record<string, unknown>, standing?: StandingAsk): Promise<View> => {
      const v = await answerNow(id, person, yes, where, values, standing)
      void told(v.id).catch(() => {})
      return v
    }
    const answerNow = async (id: string, person: Person, yes: boolean, where: string, values?: Record<string, unknown>, standing?: StandingAsk): Promise<View> => {
      const a = await one(id)
      if (!a || !(mayAnswer(a, person) || isAsker(a, person))) throw new Refusal("bad_input", serverText("server.approvals.thereIsNoApprovalForYou", { id }))
      if (!mayAnswer(a, person)) throw new Refusal("not_allowed", serverText("server.approvals.youAskedForThisOneAn"))
      // A standing yes comes with this yes, from the same click: checked first, kept only once the yes is taken.
      const caps = yes && standing && a.state === "waiting" ? capsFor(a, person, standing) : undefined
      // A question's answer is checked before it counts.
      const given = a.form && yes && a.state === "waiting" ? valuesFor(a.form, values) : undefined
      const answers: Answers = { ...(a.answers ?? {}), ...(given && a.form ? { [a.form.key ?? a.form.question]: given } : {}) }
      // Answered once: commit the person's fields together with their answer.
      const took = await q().one<Approval>(
        `update approvals set state = $2, answerer = $3, answered_where = $4, answered_at = now(), answers = coalesce($5::jsonb, answers) where id = $1 and state = 'waiting' and not (${expires}) returning *`,
        [a.id, yes ? "done" : "declined", person.id, where, given ? JSON.stringify(answers) : null],
      )
      if (!took) return view((await one(a.id)) ?? a, person)
      if (caps) await stand(a, person, caps)
      if (!yes) {
        await q().query("update approvals set outcome = $2::jsonb where id = $1", [a.id, JSON.stringify({ ok: false, error: "declined", message: serverText("server.approvals.declined2", { name: person.name }) })])
        const t = (took.title ?? a.about).replace(/\?$/, "")
        await ctx
          .need<{ write: (l: { title: string; detail: string; plugin?: string; member?: string; ok?: boolean }) => Promise<void> }>("activity")
          ?.write({ title: serverText("server.approvals.declined3", { name: person.name, toLowerCase: t[0]!.toLowerCase(), value: t.slice(1) }), detail: [titleOf(aboutPlugin(a)), a.kind ?? "Approval", "nothing changed"].join(" · "), plugin: aboutPlugin(a), member: person.id, ok: true })
        return view((await one(a.id))!, person)
      }
      const asker = await requester(a)
      let outcome: unknown
      let state: Approval["state"] = "done"
      if (!asker) {
        state = "failed"
        outcome = { ok: false, error: "failed", message: serverText("server.approvals.thePersonWhoAskedIsNo") }
      } else {
        // A question's yes is the answer, not a yes to what the tool does: a call that needed a yes had it before it asked.
        const by = a.form ? (a.approved_by ? await people().person(a.approved_by) : undefined) : person
        try {
          outcome = { ok: true, result: await ctx.call(a.tool, a.input, asker, { via: a.via, ...(by ? { approved: { id: a.id, by } } : {}), ...(Object.keys(answers).length ? { answers } : {}) }) }
        } catch (e: any) {
          if (e?.code === "needs_answer") {
            // It asks something more: the same approval waits again, now with the next question.
            await holdQuestion(e.detail, { tool: a.tool, input: a.input, person: asker, via: a.via, again: { ...a, answers }, approvedBy: a.form ? undefined : person.id })
            return view((await one(a.id))!, person)
          }
          state = "failed"
          outcome = { ok: false, error: e?.code ?? serverText("server.approvals.failed"), message: String(e?.message ?? e), ...(e?.detail !== undefined ? { detail: e.detail } : {}) }
        }
      }
      const text = JSON.stringify(outcome ?? null)
      await q().query("update approvals set state = $2, outcome = $3::jsonb where id = $1", [a.id, state, text.length > 100_000 ? JSON.stringify({ ok: state === "done", note: "The answer was too big to keep here." }) : text])
      return view((await one(a.id))!, person)
    }

    // The nudge: an installed app that allowed it hears "Something is waiting for you" when an approval comes. It never
    // holds up what asked.
    const nudge = (to: (string | undefined | null)[]) => {
      const ids = [...new Set(to.filter((x): x is string => !!x))]
      if (ids.length) void ctx.need<{ send: (ids: string[]) => Promise<void> }>("nudge")?.send(ids).catch(() => {})
    }

    const api = {
      onAnswered: (fn) => void hearers.push(fn),
      async question(tool, input, person, via, refusal) {
        const id = await holdQuestion(refusal.detail, { tool, input, person, via })
        const form = (refusal.detail as any).question as Question
        return { waitingForAnswer: true, id, question: form.question, fields: form.fields ?? [], message: serverText("server.approvals.asksThePersonTheyAnswerOn", { tool, question: form.question, id }) }
      },
      async ask(a) {
        const activation = a.tool === "plugins.add" || a.tool === "plugins.save"
        if (activation && Buffer.byteLength(a.about) > 65536) throw new Refusal("bad_input", "The permission list is too long to approve. Split this plugin change into smaller changes.")
        const id = newId("a_")
        const spend = typeof a.spend === "number" && Number.isFinite(a.spend) && a.spend >= 0 ? money(a.spend) : null
        // A paid call of a member's own agent, inside a standing yes of theirs for this tool: approved at once. The
        // check and the record are one step, holding the standing yes, so two calls at once cannot both take its last dollars.
        // Only a paid call can be covered: every other approval is one plain insert, as before.
        const mayBeCovered = spend !== null && a.answeredBy === "self" && (a.person.kind ?? "member") === "member"
        const covered = await (mayBeCovered ? q().tx.bind(q()) : (fn: (t: Pick<Db, "query" | "one">) => Promise<string | null>) => fn(q()))(async (t) => {
          let by: string | null = null
          if (mayBeCovered) {
            const s = await t.one<Standing>("select * from standing where member = $1 and tool = $2 and revoked_at is null for update", [a.person.id, a.tool])
            if (s && spend <= Number(s.per_run)) {
              const u = (await t.one<{ spent: string }>(usedSql, [s.id]))!
              if (Number(u.spent) + spend <= Number(s.per_month)) by = s.id
            }
          }
          await t.query("insert into approvals (id, tool, input, asker, answered_by, via, about, title, kind, for_member, asker_kind, spend, standing) values ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)", [
            id,
            a.tool,
            JSON.stringify(a.input ?? {}),
            a.person.id,
            a.answeredBy === "maker" ? "admins" : a.answeredBy,
            a.via ?? "agent",
            activation ? a.about : a.about.slice(0, 500),
            (a.title ?? a.about).slice(0, 200),
            a.kind ?? null,
            a.answeredBy === "maker" ? (a.maker ?? null) : null,
            a.person.kind ?? "member",
            spend,
            by,
          ])
          return by
        })
        await q().query("delete from approvals where state <> 'waiting' and answered_at < now() - interval '90 days'")
        if (covered) {
          // The person said yes in advance: it runs now, as if they had clicked Approve, and nobody is nudged.
          await answer(id, a.person, true, "standing")
          return id
        }
        nudge(a.answeredBy === "self" ? [a.person.id] : a.answeredBy === "maker" && a.maker ? [a.maker] : (await people().admins()).map((x) => x.id))
        return id
      },
      async get(id, person) {
        const a = await one(id)
        return a && (isAsker(a, person) || mayAnswer(a, person)) ? view(a, person) : undefined
      },
      async waiting(person) {
        await expire()
        const rows = await q().query<Approval>("select * from approvals where state = 'waiting' order by made_at desc limit 200")
        return Promise.all(rows.filter((a) => !person || mayAnswer(a, person)).map((a) => view(a, person)))
      },
      answer,
      async standing(person) {
        const rows = await q().query<Standing>("select * from standing where member = $1 and revoked_at is null order by made_at desc", [person.id])
        return Promise.all(rows.map(standingView))
      },
      async revoke(id, person) {
        const s = await q().one<Standing>("update standing set revoked_at = now(), revoked_by = $2 where id = $1 and member = $2 and revoked_at is null returning *", [String(id ?? ""), person.id])
        if (!s) throw new Refusal("bad_input", serverText("server.approvals.noStanding", { id }))
        await ctx
          .need<{ write: (l: { title: string; detail: string; plugin?: string; member?: string; ok?: boolean }) => Promise<void> }>("activity")
          ?.write({ title: serverText("server.approvals.standingRevoked", { name: person.name, tool: s.tool }), detail: [titleOf(s.tool.split(".")[0]!), serverText("server.approvals.standingKind"), serverText("server.approvals.standingAsksAgain")].join(" · "), plugin: s.tool.split(".")[0]!, member: person.id, ok: true })
      },
      async settle(id, spent) {
        const n = Number(spent)
        if (!Number.isFinite(n) || n < 0) throw new Refusal("bad_input", serverText("server.approvals.settleAmount"))
        await q().query("update approvals set spend = least(spend, $2) where id = $1 and spend is not null", [String(id ?? ""), money(n)])
      },
      async withdraw(id) {
        await q().query("update approvals set state = 'declined', answered_where = 'withdrawn', answered_at = now(), outcome = $2::jsonb where id = $1 and state = 'waiting'", [id, JSON.stringify({ ok: false, error: "declined", message: serverText("server.approvals.noLongerNeeded") })])
      },
      async answerOnMachine(id, yes) {
        const a = await one(id)
        if (!a) throw new Refusal("bad_input", serverText("server.approvals.thereIsNoApproval", { id }))
        let person: Person | undefined
        if (a.answered_by === "self") person = await requester(a)
        else if (a.for_member && a.for_member !== a.asker) person = await people().person(a.for_member)
        if (!person && a.answered_by !== "self") person = (await people().admins()).find((p) => p.id !== a.asker && p.role === "Owner") ?? (await people().admins()).find((p) => p.id !== a.asker)
        if (!person) throw new Refusal("bad_input", serverText("server.approvals.nobodyHereCanAnswerIt"))
        return answer(id, person, yes, "command")
      },
    } satisfies ApprovalsApi
    ctx.provide("approvals", api)

    // ---------- what a person sees ----------

    const list = async (person: Person, onlyPlugin?: string) => {
      await expire()
      const all = await q().query<Approval>("select * from approvals where state = 'waiting' or answered_at > now() - interval '90 days' order by coalesce(answered_at, made_at) desc limit 500")
      const ofPlugin = (a: Approval) => !onlyPlugin || aboutPlugin(a) === onlyPlugin
      const waiting = await Promise.all(all.filter((a) => a.state === "waiting" && mayAnswer(a, person) && ofPlugin(a)).map((a) => view(a, person)))
      // What you asked others for: approvals an admin or a maker answers. One you answer yourself is in waiting.
      const sent = await Promise.all(all.filter((a) => a.state === "waiting" && isAsker(a, person) && !mayAnswer(a, person) && ofPlugin(a)).map((a) => view(a, person)))
      const answered = await Promise.all(all.filter((a) => a.state !== "waiting" && (isAsker(a, person) || a.answerer === person.id) && ofPlugin(a)).map((a) => view(a, person)))
      return { waiting, sent, answered }
    }

    ctx.tool("list", {
      does: "View",
      about: "Approvals: what waits for your yes (waiting), what you asked others for that still waits (sent), and what was answered in the last 90 days (answered), newest first.",
      input: { type: "object", properties: { plugin: { type: "string", description: "Only those about this plugin." } } },
      run: (i, c) => list(c.person, i?.plugin ? String(i.plugin) : undefined),
    })
    ctx.tool("count", {
      does: "View",
      activity: false,
      about: "How many approvals wait for your yes.",
      run: async (_i, c) => {
        await expire()
        const rows = await q().query<Approval>("select * from approvals where state = 'waiting' limit 500")
        return { count: rows.filter((a) => mayAnswer(a, c.person)).length }
      },
    })
    ctx.tool("standing", {
      does: "View",
      about: "Your standing yeses: each tool whose paid calls run without asking, up to an amount a run and a month, with what they spent this month. Made only by your own click when you approve; take one back with approvals.revoke.",
      run: async (_i, c) => ({ standing: await api.standing(c.person) }),
    })
    ctx.tool("revoke", {
      does: "Edit",
      activity: false,
      about: "Take back one of your standing yeses: that tool's paid calls ask you again, every time.",
      input: obj({ id: { type: "string" } }),
      run: async (i, c) => {
        await api.revoke(String(i.id), c.person)
        return { revoked: String(i.id) }
      },
    })
    ctx.tool("withdraw", {
      does: "Edit",
      activity: () => serverText("server.approvals.withdrewSomethingTheyAskedFor"),
      about: "Withdraw an approval you asked for that still waits.",
      input: obj({ id: { type: "string" } }),
      run: async (i, c) => {
        const id = String(i.id)
        const a = await one(id)
        if (!a || a.asker !== c.person.id) throw new Refusal("bad_input", serverText("server.approvals.thereIsNoApprovalOfYours", { id }))
        await q().query("update approvals set state = 'declined', answerer = $2, answered_where = 'withdrawn', answered_at = now(), outcome = $3::jsonb where id = $1 and state = 'waiting'", [id, c.person.id, JSON.stringify({ ok: false, error: "declined", message: serverText("server.approvals.withdrawnByTheAsker") })])
        return view((await one(id))!, c.person)
      },
    })

    // Answering is a person's own act: in the browser, signed in, from this Singular's own pages. Never a tool.
    ctx.route("/_approvals/answer", async (req, res) => {
      if (req.method !== "POST") return false
      if (!sameOrigin(req) || req.headers["x-singular"] !== "1") return sendJson(res, 403, { ok: false, error: "not_allowed", message: serverText("server.approvals.thatDidNotComeFromThis") })
      const person = await people().who(req)
      if (!person) return sendJson(res, 401, { ok: false, error: "needs_sign_in", message: serverText("server.approvals.signInAgain") })
      let f: Record<string, any>
      try {
        f = await readBody(req)
      } catch (e) {
        if (e instanceof BodyTooLarge) throw e
        return sendJson(res, 400, { ok: false, error: "bad_input", message: serverText("server.approvals.sendJson") })
      }
      try {
        const where = f.where === "page" ? "page" : "approvals"
        const standing = f.standing && typeof f.standing === "object" ? { perRun: Number(f.standing.perRun), perMonth: Number(f.standing.perMonth) } : undefined
        return sendJson(res, 200, { ok: true, result: await answer(String(f.id ?? ""), person, !!f.yes, where, f.values && typeof f.values === "object" ? f.values : undefined, standing) })
      } catch (e: any) {
        return sendJson(res, 200, { ok: false, error: e?.code ?? serverText("server.approvals.failed"), message: String(e?.message ?? e) })
      }
    })

  },
})

export type { PluginCtx }
