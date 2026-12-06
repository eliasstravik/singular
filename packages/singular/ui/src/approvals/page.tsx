// The Approvals page: what waits for your yes, each in plain words with Approve and Deny, what you asked an admin for,
// and below, what was decided in the last 90 days. Reached from the profile menu, where a count shows while
// something waits.
import * as React from "react"
import { CircleCheckIcon as IconCircleCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ViewTabs } from "@/components/ui/tabs"
import { toast } from "@/components/ui/toast"
import { call, changed } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { ago } from "@/lib/time"
import { useFrame } from "@/frame/data"
import { Problem } from "@/screen"
import { useFormat } from "@/lib/format"
import { ApprovalCard, askedBy, Decision, detail, whereWords, useSticky, type ApprovalView } from "./approval"

type List = { waiting: ApprovalView[]; sent: ApprovalView[]; answered: ApprovalView[] }

export function ApprovalsPage() {
  const { frame } = useFrame()
  const f = useFormat()
  const l = useTool<List>("approvals.list")
  const me = frame.me.id
  const waiting = useSticky(l.data?.waiting, "approvals")
  const [tab, setTab] = React.useState("waiting")
  if (l.error) return <Problem title={l.error.message} />
  if (!l.data)
    return (
      <div className="flex justify-center py-10 text-muted-foreground">
        <Spinner />
      </div>
    )
  const open = waiting.filter((a) => a.state === "waiting").length
  const sent = l.data.sent
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{f.t("frame.approvals")}</h1>
        <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">{f.t("approvals.intro")}</p>
      </div>
      {sent.length > 0 && (
        <ViewTabs
          label={f.t("frame.approvals")}
          value={tab}
          onChange={setTab}
          options={[
            { value: "waiting", label: f.t("approvals.forYou"), count: open },
            { value: "sent", label: f.t("approvals.youAsked"), count: sent.length },
          ]}
        />
      )}
      {tab === "sent" && sent.length > 0 ? (
        <section aria-label={f.t("approvals.youAsked")} className="flex flex-col gap-3">
          {sent.map((a) => (
            <div key={a.id} className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-xs sm:flex-row sm:items-center">
              <div className="grid min-w-0 flex-1 gap-1">
                <p className="font-medium text-pretty">{a.title}</p>
                <p className="text-sm text-muted-foreground">
                  {f.t("approvals.sentLine", { plugin: a.plugin, when: ago(a.madeAt) })}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  try {
                    await call("approvals.withdraw", { id: a.id })
                    toast.success(f.t("approvals.withdrawnDone"))
                    changed()
                  } catch (e: any) {
                    toast.error(e.message)
                  }
                }}
              >
                {f.t("approvals.withdraw")}
              </Button>
            </div>
          ))}
        </section>
      ) : waiting.length ? (
        <section aria-label={f.t("approvals.waitingForYou")} className="flex flex-col gap-3">
          {waiting.map((a) => (
            <ApprovalCard key={a.id} a={a} me={me} where="approvals" />
          ))}
        </section>
      ) : (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <IconCircleCheck />
            </EmptyMedia>
            <EmptyTitle>{f.t("approvals.nothingWaits")}</EmptyTitle>
            <EmptyDescription>{f.t("approvals.nothingWaitsHint")}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      <Allowed />
      <History rows={l.data.answered} me={me} />
    </div>
  )
}

type StandingView = { id: string; tool: string; plugin: string; perRun: number; perMonth: number; spentThisMonth: number; leftThisMonth: number; callsThisMonth: number; madeAt: string }

/** The tools you said yes to in advance, with what they spent this month, each with Revoke. Hidden while there are none. */
function Allowed() {
  const f = useFormat()
  const l = useTool<{ standing: StandingView[] }>("approvals.standing")
  const [busy, setBusy] = React.useState<string | null>(null)
  const rows = l.data?.standing ?? []
  if (!rows.length) return null
  const usd = (n: number) => f.money(n, "USD")
  return (
    <section aria-labelledby="allowed" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="allowed" className="text-base font-semibold">
          {f.t("approvals.allowed")}
        </h2>
        <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">{f.t("approvals.allowedHint")}</p>
      </div>
      <ul className="divide-y rounded-lg border">
        {rows.map((s) => (
          <li key={s.id} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:gap-4 sm:px-4">
            <div className="grid min-w-0 flex-1 gap-1">
              <p className="text-sm font-medium">
                {s.plugin} <span className="font-mono text-xs font-normal text-muted-foreground">{s.tool}</span>
              </p>
              <p className="text-sm text-muted-foreground tabular-nums">{f.t("approvals.allowedCaps", { run: usd(s.perRun), month: usd(s.perMonth) })}</p>
              <p className="text-xs text-muted-foreground tabular-nums">{f.t("approvals.allowedSpent", { spent: usd(s.spentThisMonth), month: usd(s.perMonth), calls: s.callsThisMonth })}</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={busy === s.id}
              onClick={async () => {
                setBusy(s.id)
                try {
                  await call("approvals.revoke", { id: s.id })
                  toast.success(f.t("approvals.revoked"))
                  changed()
                } catch (e: any) {
                  toast.error(e.message)
                } finally {
                  setBusy(null)
                }
              }}
            >
              {busy === s.id ? <Spinner /> : null}
              {f.t("approvals.revoke")}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function History({ rows, me }: { rows: ApprovalView[]; me: string }) {
  const f = useFormat()
  return (
    <section aria-labelledby="history" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="history" className="text-base font-semibold">
          {f.t("approvals.history")}
        </h2>
        <span className="text-sm text-muted-foreground">{f.t("approvals.last90")}</span>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{f.t("approvals.nothingDecided")}</p>
      ) : (
        <>
          <div className="overflow-hidden rounded-lg border max-md:hidden">
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead className="pl-4">{f.t("approvals.colRequest")}</TableHead>
                  <TableHead>{f.t("approvals.colAskedBy")}</TableHead>
                  <TableHead>{f.t("approvals.colDecision")}</TableHead>
                  <TableHead>{f.t("approvals.colBy")}</TableHead>
                  <TableHead className="pr-4 text-right">{f.t("approvals.colWhen")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="max-w-80 pl-4 whitespace-normal">
                      <div className="font-medium">{a.title}</div>
                      <div className="truncate font-mono text-xs text-muted-foreground" title={detail(a)}>
                        {a.tool}
                        {detail(a) ? ` · ${detail(a)}` : ""}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{askedBy(a, me)}</TableCell>
                    <TableCell>
                      <Decision a={a} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {a.where === "withdrawn" ? "—" : a.answerer === me ? f.t("approvals.you") : (a.answeredBy ?? "—")}
                      {a.where && a.where !== "withdrawn" ? <span className="block text-xs">{whereWords(a.where)}</span> : null}
                    </TableCell>
                    <TableCell className="pr-4 text-right text-muted-foreground tabular-nums">{ago(a.at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="divide-y rounded-lg border md:hidden">
            {rows.map((a) => (
              <li key={a.id} className="flex flex-col gap-1 p-3">
                <div className="flex items-start gap-2">
                  <span className="min-w-0 flex-1 text-sm font-medium">{a.title}</span>
                  <Decision a={a} />
                </div>
                <span className="text-xs text-muted-foreground">
                  {askedBy(a, me)} · {a.where === "withdrawn" ? f.t("approvals.withdrawnLower") : `${a.answerer === me ? f.t("approvals.youLower") : (a.answeredBy ?? f.t("approvals.someone"))} ${whereWords(a.where) ?? ""}`} · {ago(a.at)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}


