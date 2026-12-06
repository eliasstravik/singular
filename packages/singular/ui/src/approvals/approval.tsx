// An approval: who asks, which tool, what it will do, the exact input, then Approve or Deny. The same record wherever
// it shows: on the Approvals page, on the page it is about and as a card in the chat. Answered in one place, it reads
// answered everywhere, and the first answer is the one that counts.
import * as React from "react"
import { CheckIcon as IconCheck, XIcon as IconX } from "lucide-react"
import { cn } from "cn"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { answer, changed } from "@/lib/api"
import { ago } from "@/lib/time"
import { format, useFormat } from "@/lib/format"

export type ApprovalView = {
  id: string
  title: string
  kind: string
  about: string
  tool: string
  plugin: string
  input: unknown
  state: "waiting" | "declined" | "done" | "failed"
  asker: string
  askedBy: string
  askerRole?: string
  via: "person" | "agent"
  answeredBy?: string
  answerer?: string
  where?: string
  outcome?: any
  madeAt: string
  at: string
  mayAnswer?: boolean
  /** The most the call may spend, in dollars, when it says. */
  spend?: number
  /** Whether the person may make their yes a standing one: their own paid call that says what it may spend. */
  mayStand?: boolean
  /** The standing yes it ran under, when one approved it at once. */
  standing?: string
  /** A question the tool asks: the person fills it in. */
  question?: { key?: string; question: string; fields?: { name: string; label: string; kind?: "text" | "choice" | "number"; options?: string[]; required?: boolean }[] }
}

const WHERE_IDS: Record<string, string> = { chat: "approvals.whereChat", approvals: "approvals.whereApprovals", page: "approvals.wherePage", command: "approvals.whereCommand", standing: "approvals.whereStanding" }

/** Where an answer was given, in words: "in the chat". */
export const whereWords = (w: string | undefined): string | undefined => (w && WHERE_IDS[w] ? format().t(WHERE_IDS[w]) : undefined)

/** "Your agent, for you", or "Kaj, a Member". */
export function askedBy(a: ApprovalView, me: string) {
  const f = format()
  if (a.asker === me) return a.via === "agent" ? f.t("approvals.yourAgentForYou") : f.t("approvals.you")
  const name = a.askedBy.split(" ")[0]
  const who = a.via === "agent" ? f.t("approvals.agentOf", { name }) : name
  return a.askerRole ? f.t("approvals.whoWithRole", { who, role: a.askerRole }) : who
}

const EFFECTS: Record<string, string> = {
  send: "approvals.effectSend",
  spend: "approvals.effectSpend",
  delete: "approvals.effectDelete",
  trigger: "approvals.effectTrigger",
  share: "approvals.effectShare",
  code: "approvals.effectCode",
  change: "approvals.effectChange",
  question: "approvals.effectQuestion",
}

/** What the yes lets happen, in plain words: "It sends", "It spends", "It deletes". */
export function effect(a: ApprovalView) {
  const k = a.kind.toLowerCase()
  return EFFECTS[k] ? format().t(EFFECTS[k]) : a.kind
}

/** Kinds whose own words say what changes, line by line: a code change lists its files, tools, accounts and addresses. */
export const isActivation = (a: ApprovalView) => a.tool === "plugins.add" || a.tool === "plugins.save"
export const SAYS = ["code", "change"]

/** The call's input, as name and value pairs. */
export function inputRows(a: ApprovalView): [string, string][] {
  if (a.kind === "Trigger" || !a.input || typeof a.input !== "object") return []
  return Object.entries(a.input as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])
}

/** The call's input, in a line: "text: Order flour". */
export function detail(a: ApprovalView) {
  if (a.kind === "Trigger") return a.about
  return inputRows(a)
    .map(([k, v]) => `${k}: ${v}`)
    .join(", ")
    .slice(0, 200)
}

/** "Approved by you in the chat · yesterday". */
export function answeredLine(a: ApprovalView, me: string) {
  const f = format()
  if (a.where === "withdrawn") return f.t("approvals.withdrawnAgo", { when: ago(a.at) })
  const who = a.answerer === me ? f.t("approvals.youLower") : (a.answeredBy ?? f.t("approvals.someone"))
  const what = a.question ? (a.state === "declined" ? "notAnswered" : "answered") : a.state === "declined" ? "denied" : "approved"
  const place = whereWords(a.where)
  const line = place ? f.t("approvals.answeredWhere", { what, who, where: place, when: ago(a.at) }) : f.t("approvals.answeredLine", { what, who, when: ago(a.at) })
  return a.state === "failed" ? f.t("approvals.answeredFailed", { line, why: a.outcome?.message ?? f.t("approvals.itFailed") }) : line
}

export function Decision({ a }: { a: ApprovalView }) {
  const f = useFormat()
  if (a.state === "waiting") return <Badge variant="outline">{f.t("approvals.stateWaiting")}</Badge>
  if (a.where === "withdrawn") return <Badge variant="secondary">{f.t("approvals.stateWithdrawn")}</Badge>
  if (a.state === "declined") return <Badge variant="secondary">{f.t("approvals.stateDenied")}</Badge>
  if (a.state === "failed") return <Badge variant="destructive">{f.t("approvals.stateFailed")}</Badge>
  return <Badge variant="success">{f.t("approvals.stateApproved")}</Badge>
}

/** Answer one: the person's own click. Keeps what it answered, so the card reads answered at once. */
export function useAnswer(a: ApprovalView, where: "approvals" | "page" | "chat", key?: string) {
  const [now, setNow] = React.useState<ApprovalView | null>(null)
  const [busy, setBusy] = React.useState<"yes" | "no" | null>(null)
  const go = async (yes: boolean, values?: Record<string, string>, standing?: StandingAsk) => {
    setBusy(yes ? "yes" : "no")
    try {
      setNow(await answer(a.id, yes, where, key, values, standing))
      changed()
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setBusy(null)
    }
  }
  return { shown: now ?? a, busy, go }
}

/**
 * One request, in full: what it is, who asked, what the yes does, the tool and its exact input, then Deny and Approve.
 * `compact` leaves out the input (a strip on a plugin's page).
 */
export function ApprovalCard({ a, me, where, answerKey, compact, className }: { a: ApprovalView; me: string; where: "approvals" | "page" | "chat"; answerKey?: string; compact?: boolean; className?: string }) {
  const f = useFormat()
  const { shown, busy, go } = useAnswer(a, where, answerKey)
  const rows = inputRows(a)
  const waiting = shown.state === "waiting"
  const stand = useStanding(a)
  return (
    <article data-slot="approval" aria-label={a.title} className={cn("flex flex-col gap-4 rounded-xl border bg-card p-4 text-card-foreground shadow-xs sm:p-5", className)}>
      <header className="flex items-start gap-3">
        <div className="grid min-w-0 flex-1 gap-1">
          <h3 className="leading-snug font-semibold text-pretty">{a.title}</h3>
          <p className="text-sm text-muted-foreground">
            {askedBy(a, me)} · {a.plugin} · {ago(a.madeAt)}
          </p>
        </div>
        <Badge variant="outline" className="shrink-0">
          {a.kind}
        </Badge>
      </header>
      {(!compact || isActivation(a)) && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">{f.t("approvals.whatHappens")}</dt>
          <dd className="min-w-0 text-pretty">{a.kind === "Trigger" ? a.about : `${effect(a)}.`}</dd>
          {a.spend !== undefined && (
            <>
              <dt className="text-muted-foreground">{f.t("approvals.mostItSpends")}</dt>
              <dd className="min-w-0 tabular-nums">{f.money(a.spend, "USD")}</dd>
            </>
          )}
          {(isActivation(a) || SAYS.includes(a.kind.toLowerCase())) && (
            <>
              <dt className="text-muted-foreground">{f.t("approvals.changes")}</dt>
              <dd className="min-w-0 text-pretty break-words whitespace-pre-wrap">{a.about}</dd>
            </>
          )}
          <dt className="text-muted-foreground">{f.t("approvals.tool")}</dt>
          <dd className="min-w-0 font-mono text-[0.8125rem] break-all">{a.tool}</dd>
          {rows.length > 0 && (
            <>
              <dt className="text-muted-foreground">{f.t("approvals.input")}</dt>
              <dd className="min-w-0">
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border bg-muted/40 p-2.5 font-mono text-[0.8125rem]">
                  {rows.slice(0, 12).map(([k, v]) => (
                    <React.Fragment key={k}>
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="min-w-0 break-words whitespace-pre-wrap">{v.length > 600 ? v.slice(0, 600) + "…" : v}</dd>
                    </React.Fragment>
                  ))}
                </dl>
              </dd>
            </>
          )}
        </dl>
      )}
      {waiting && shown.mayAnswer !== false && shown.question ? (
        <QuestionForm q={shown.question} busy={busy} go={go} />
      ) : waiting && shown.mayAnswer !== false ? (
        <>
        {shown.mayStand && <StandingChoice id={a.id} s={stand} />}
        <footer className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" disabled={!!busy} onClick={() => void go(false)}>
            {busy === "no" ? <Spinner /> : <IconX />}
            {f.t("approvals.deny")}
          </Button>
          <Button disabled={!!busy || stand.bad} onClick={() => void go(true, undefined, stand.value)}>
            {busy === "yes" ? <Spinner /> : <IconCheck />}
            {f.t("approvals.approve")}
          </Button>
        </footer>
        </>
      ) : waiting ? (
        <p className="text-sm text-muted-foreground">{f.t("approvals.adminAnswers")}</p>
      ) : (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          {shown.state === "declined" ? <IconX className="size-4 shrink-0" /> : <IconCheck className="size-4 shrink-0 text-success" />}
          {answeredLine(shown, me)}
        </p>
      )}
    </article>
  )
}

export type StandingAsk = { perRun: number; perMonth: number }

/**
 * The choice to say yes in advance, kept with the card: off, the yes is for this call only. On, this tool's next paid
 * calls run without asking while each stays under a run's amount and together under a month's. Starts at what this
 * call may spend, and ten of those a month.
 */
export function useStanding(a: ApprovalView) {
  const start = Math.max(1, Math.ceil(a.spend ?? 1))
  const [on, setOn] = React.useState(false)
  const [run, setRun] = React.useState(String(start))
  const [month, setMonth] = React.useState(String(start * 10))
  const r = Number(run)
  const m = Number(month)
  const bad = on && !(Number.isFinite(r) && Number.isFinite(m) && r > 0 && r >= (a.spend ?? 0) && m >= r)
  return { on, setOn, run, setRun, month, setMonth, bad, spend: a.spend ?? 0, value: on && !bad ? { perRun: r, perMonth: m } : undefined }
}

/** "Don't ask again for this tool", and when ticked, the two amounts. */
export function StandingChoice({ id, s }: { id: string; s: ReturnType<typeof useStanding> }) {
  const f = useFormat()
  const tooLow = s.on && Number(s.run) < s.spend
  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3">
      <label className="flex items-start gap-2 text-sm">
        <Checkbox className="mt-0.5" checked={s.on} onCheckedChange={(v) => s.setOn(v === true)} />
        <span className="grid gap-0.5">
          <span className="font-medium">{f.t("approvals.standingAsk")}</span>
          <span className="text-muted-foreground">{f.t("approvals.standingAskHint")}</span>
        </span>
      </label>
      {s.on && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`run-${id}`} className="text-sm font-medium">
              {f.t("approvals.standingPerRun")}
            </label>
            <Input id={`run-${id}`} inputMode="decimal" value={s.run} onChange={(e) => s.setRun(e.target.value)} autoComplete="off" aria-invalid={tooLow || undefined} className="tabular-nums max-sm:text-base" />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`month-${id}`} className="text-sm font-medium">
              {f.t("approvals.standingPerMonth")}
            </label>
            <Input id={`month-${id}`} inputMode="decimal" value={s.month} onChange={(e) => s.setMonth(e.target.value)} autoComplete="off" aria-invalid={(s.bad && !tooLow) || undefined} className="tabular-nums max-sm:text-base" />
          </div>
          {s.bad && (
            <p role="alert" className="text-sm text-destructive sm:col-span-2">
              {tooLow ? f.t("approvals.standingTooLow", { spend: f.money(s.spend, "USD") }) : f.t("approvals.standingMonthLow")}
            </p>
          )}
        </div>
      )}
    </fieldset>
  )
}

/** A question's small form: each field, then Answer (or Skip, which answers no). */
function QuestionForm({ q, busy, go }: { q: NonNullable<ApprovalView["question"]>; busy: "yes" | "no" | null; go: (yes: boolean, values?: Record<string, string>) => Promise<void> }) {
  const fields = q.fields?.length ? q.fields : [{ name: "answer", label: q.question, kind: "text" as const, required: true }]
  const t = useFormat().t
  const [values, setValues] = React.useState<Record<string, string>>({})
  const set = (n: string, v: string) => setValues((x) => ({ ...x, [n]: v }))
  const missing = fields.some((f) => f.required !== false && !(values[f.name] ?? "").trim())
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        void go(true, values)
      }}
    >
      {fields.map((f) => (
        <div key={f.name} className="flex flex-col gap-1.5">
          <label htmlFor={`q-${f.name}`} className="text-sm font-medium">
            {f.label}
          </label>
          {f.kind === "choice" && f.options?.length ? (
            <div role="radiogroup" aria-label={f.label} className="flex flex-wrap gap-2">
              {f.options.map((o) => (
                <Button key={o} type="button" size="sm" variant={values[f.name] === o ? "default" : "outline"} aria-pressed={values[f.name] === o} onClick={() => set(f.name, o)}>
                  {o}
                </Button>
              ))}
            </div>
          ) : (
            <Input id={`q-${f.name}`} inputMode={f.kind === "number" ? "decimal" : undefined} value={values[f.name] ?? ""} onChange={(e) => set(f.name, e.target.value)} autoComplete="off" className="max-sm:text-base" />
          )}
        </div>
      ))}
      <footer className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" disabled={!!busy} onClick={() => void go(false)}>
          {busy === "no" ? <Spinner /> : <IconX />}
          {t("approvals.skip")}
        </Button>
        <Button type="submit" disabled={!!busy || missing}>
          {busy === "yes" ? <Spinner /> : <IconCheck />}
          {t("approvals.answer")}
        </Button>
      </footer>
    </form>
  )
}

/** A list that keeps the rows it showed until `reset` changes, so an answered row stays, reading answered. */
export function useSticky<T extends { id: string }>(rows: T[] | undefined, reset: string): T[] {
  const kept = React.useRef<{ reset: string; rows: T[] }>({ reset, rows: [] })
  if (kept.current.reset !== reset) kept.current = { reset, rows: [] }
  if (!rows) return kept.current.rows
  const now = new Map(rows.map((r) => [r.id, r]))
  const merged = kept.current.rows.map((r) => now.get(r.id) ?? r)
  for (const r of rows) if (!merged.some((m) => m.id === r.id)) merged.push(r)
  kept.current.rows = merged
  return merged
}
