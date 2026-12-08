// Settings, Calls: every call an agent made through the agent connection, newest first: which tool and service,
// through which pass, which logins it used, how it went and how long it took. Never what went in or came out.
// Each person sees their own; owners and admins can see everyone's. Filter by pass, service, failed only and time.
import * as React from "react"
import { format, useFormat } from "@/lib/format"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useFrame } from "@/frame/data"
import { call } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { Block } from "./parts"
import { when } from "./activity"

type CallLine = { id: number; at: string; person: string; pass: string | null; passName: string; tool: string; service: string | null; logins: string[]; ok: boolean; error: string | null; ms: number; job: string | null }
type Page = { calls: CallLine[]; more: boolean; keepDays: number; passes: { id: string | null; name: string }[]; services: string[] }

const ALL = "all"
/** The time choices, in hours back from now. */
const SINCE: Record<string, number> = { hour: 1, day: 24, week: 24 * 7, month: 24 * 30 }

/** One choice list, labelled for the screen reader. */
function Pick({ id, label, value, items, onChange }: { id: string; label: string; value: string; items: [string, string][]; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm text-muted-foreground" id={id}>
        {label}
      </span>
      <Select items={items.map(([v, l]) => ({ value: v, label: l }))} value={value} onValueChange={(v) => onChange(String(v))}>
        <SelectTrigger size="sm" aria-labelledby={id} className="min-w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map(([v, l]) => (
            <SelectItem key={v} value={v}>
              {l}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

/** "120 ms", "2.4 s", "3 min". */
function took(ms: number): string {
  const f = format()
  if (ms < 1000) return f.t("calls.ms", { ms })
  if (ms < 60_000) return f.t("calls.seconds", { seconds: Math.round(ms / 100) / 10 })
  return f.t("calls.minutes", { minutes: Math.round(ms / 60_000) })
}

export function Calls() {
  const f = useFormat()
  const { frame } = useFrame()
  const admin = frame.me.role === "Owner" || frame.me.role === "Admin"
  const [whose, setWhose] = React.useState(admin ? "everyone" : "mine")
  const [pass, setPass] = React.useState(ALL)
  const [service, setService] = React.useState(ALL)
  const [failed, setFailed] = React.useState(false)
  const [time, setTime] = React.useState<{ choice: string; since?: string }>({ choice: ALL })
  const query = {
    ...(whose === "everyone" ? { everyone: true } : {}),
    ...(pass !== ALL ? { pass: pass.replace(/^name:/, "") } : {}),
    ...(service !== ALL ? { service } : {}),
    ...(failed ? { failed: true } : {}),
    ...(time.since ? { since: time.since } : {}),
  }
  const first = useTool<Page>("agent.calls", query)
  const [older, setOlder] = React.useState<Page | null>(null)
  const [loading, setLoading] = React.useState(false)
  React.useEffect(() => setOlder(null), [first.data])
  const calls = [...(first.data?.calls ?? []), ...(older?.calls ?? [])]
  const more = older ? older.more : !!first.data?.more
  const showMore = async () => {
    const last = calls.at(-1)
    if (!last) return
    setLoading(true)
    try {
      const next = await call<Page>("agent.calls", { ...query, before: last.id })
      setOlder((o) => ({ ...next, calls: [...(o?.calls ?? []), ...next.calls] }))
    } finally {
      setLoading(false)
    }
  }
  const passes = first.data?.passes ?? []
  const services = first.data?.services ?? []
  const filtered = pass !== ALL || service !== ALL || failed || !!time.since

  return (
    <Block title={f.t("calls.title")} hint={f.t("calls.hint", { days: first.data?.keepDays ?? 30 })}>
      <div className="flex flex-wrap items-end gap-3">
        {admin && (
          <Pick
            id="calls-whose"
            label={f.t("calls.whose")}
            value={whose}
            items={[
              ["everyone", f.t("calls.everyone")],
              ["mine", f.t("calls.mine")],
            ]}
            onChange={setWhose}
          />
        )}
        <Pick
          id="calls-pass"
          label={f.t("calls.pass")}
          value={pass}
          items={[[ALL, f.t("calls.allPasses")], ...passes.map((p): [string, string] => [p.id ?? `name:${p.name}`, p.name]), ...(pass !== ALL && !passes.some((p) => (p.id ?? `name:${p.name}`) === pass) ? [[pass, pass.replace(/^name:/, "")] as [string, string]] : [])]}
          onChange={setPass}
        />
        <Pick
          id="calls-service"
          label={f.t("calls.service")}
          value={service}
          items={[[ALL, f.t("calls.allServices")], ...services.map((s): [string, string] => [s, s]), ...(service !== ALL && !services.includes(service) ? [[service, service] as [string, string]] : [])]}
          onChange={setService}
        />
        <Pick
          id="calls-time"
          label={f.t("calls.time")}
          value={time.choice}
          items={[
            [ALL, f.t("calls.anyTime", { days: first.data?.keepDays ?? 30 })],
            ["hour", f.t("calls.lastHour")],
            ["day", f.t("calls.lastDay")],
            ["week", f.t("calls.lastWeek")],
          ]}
          onChange={(v) => setTime(SINCE[v] ? { choice: v, since: new Date(Date.now() - SINCE[v]! * 3600_000).toISOString() } : { choice: ALL })}
        />
        <div className="flex h-8 items-center gap-2">
          <Switch id="calls-failed" checked={failed} onCheckedChange={(v) => setFailed(v === true)} />
          <Label htmlFor="calls-failed">{f.t("calls.failedOnly")}</Label>
        </div>
      </div>
      {first.error ? (
        <p className="text-base text-destructive sm:text-sm">{first.error.message}</p>
      ) : !first.data ? null : calls.length === 0 ? (
        <p className="py-3 text-base text-muted-foreground sm:text-sm">{filtered ? f.t("calls.noMatch") : f.t("calls.empty")}</p>
      ) : (
        <ul className="divide-y divide-foreground/5">
          {calls.map((c) => (
            <li key={c.id} className="flex items-baseline gap-3 py-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-base break-words sm:text-sm">
                  <span className="font-mono">{c.tool}</span>
                  {c.service && c.tool.startsWith(`${c.service}.`) ? null : c.service ? <span className="text-muted-foreground"> · {c.service}</span> : null}
                  <span className="text-muted-foreground"> · {c.ok ? f.t("calls.ok") : f.t("calls.failed")}</span>
                </span>
                <span className="text-base break-words text-muted-foreground sm:text-sm">
                  {[whose === "everyone" ? c.person : null, c.passName, ...c.logins.map((l) => f.t("calls.login", { login: l })), took(c.ms), c.job ? f.t("calls.background") : null].filter(Boolean).join(" · ")}
                </span>
                {c.error && <span className="text-base break-words text-destructive sm:text-sm">{c.error}</span>}
              </span>
              <time dateTime={c.at} title={format().dateTime(c.at)} className="shrink-0 text-base text-muted-foreground tabular-nums sm:text-sm">
                {when(c.at)}
              </time>
            </li>
          ))}
        </ul>
      )}
      {more && (
        <div>
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void showMore()}>
            {f.t("calls.showMore")}
          </Button>
        </div>
      )}
    </Block>
  )
}
