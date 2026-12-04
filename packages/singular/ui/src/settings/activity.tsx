// Settings, Activity: one line for every change, send, spend and delete, newest first: who (or whose agent, or which
// trigger), what, where, how it went. The newest 50, then Show more; a search box. Owners and admins.
import * as React from "react"
import { format, useFormat } from "@/lib/format"
import { Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { toast } from "@/components/ui/toast"
import { useFrame } from "@/frame/data"
import { call } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { Block } from "./parts"

type Line = { id: number; at: string; title: string; detail: string; ok: boolean }
type Page = { lines: Line[]; more: boolean; keepDays?: number | null }

/** Each choice's label, in the person's language at the time it shows. */
const keepLabel = (v: string): string => {
  const t = format().t
  if (v === "ever") return t("activity.keepForever")
  const years: Record<string, number> = { "365": 1, "730": 2, "2555": 7 }
  return years[v] ? t("activity.keepYears", { years: years[v] }) : t("activity.keepDays", { days: Number(v) })
}
const KEEP = ["30", "90", "365", "730", "2555", "ever"]

/** How long the lines are kept: the owner picks; everyone else reads it. */
function Keep({ days, onChange }: { days: number | null; onChange: () => void }) {
  const { frame } = useFrame()
  const f = useFormat()
  const value = days === null ? "ever" : String(days)
  const items: Record<string, string> = Object.fromEntries((KEEP.includes(value) ? KEEP : [...KEEP.slice(0, -1), value].sort((a, b) => Number(a) - Number(b)).concat("ever")).map((v) => [v, keepLabel(v)]))
  const set = async (v: string) => {
    try {
      const r = await call<{ cleared: number }>("activity.keep", { days: v === "ever" ? null : Number(v) })
      toast.success(r.cleared ? f.t("activity.kept", { period: items[v]!.toLowerCase(), count: r.cleared }) : v === "ever" ? f.t("activity.keepsForever") : f.t("activity.keepsFor", { period: items[v]!.toLowerCase() }))
      onChange()
    } catch (e: any) {
      toast.error(e?.message ?? String(e))
    }
  }
  if (frame.me.role !== "Owner") return <p className="text-base text-muted-foreground sm:text-sm">{value === "ever" ? f.t("activity.linesKeptForever") : f.t("activity.linesKeptFor", { period: items[value]!.toLowerCase() })}</p>
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-base text-muted-foreground sm:text-sm" id="keep-label">{f.t("activity.keep")}</span>
      <Select items={Object.entries(items).map(([v, label]) => ({ value: v, label }))} value={value} onValueChange={(v) => void set(String(v))}>
        <SelectTrigger size="sm" aria-labelledby="keep-label">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(items).map(([v, label]) => (
            <SelectItem key={v} value={v}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function Activity() {
  const f = useFormat()
  const [typed, setTyped] = React.useState("")
  const [words, setWords] = React.useState("")
  React.useEffect(() => {
    const t = setTimeout(() => setWords(typed.trim()), 250)
    return () => clearTimeout(t)
  }, [typed])
  const first = useTool<Page>("activity.list", words ? { words } : {})
  const [older, setOlder] = React.useState<Page | null>(null)
  const [loading, setLoading] = React.useState(false)
  React.useEffect(() => setOlder(null), [words, first.data])
  const lines = [...(first.data?.lines ?? []), ...(older?.lines ?? [])]
  const more = older ? older.more : !!first.data?.more
  const showMore = async () => {
    const last = lines.at(-1)
    if (!last) return
    setLoading(true)
    try {
      const next = await call<Page>("activity.list", { ...(words ? { words } : {}), before: last.id })
      setOlder((o) => ({ lines: [...(o?.lines ?? []), ...next.lines], more: next.more }))
    } finally {
      setLoading(false)
    }
  }

  return (
    <Block title={f.t("activity.title")} hint={f.t("activity.hint")}>
      {first.data && first.data.keepDays !== undefined ? <Keep days={first.data.keepDays} onChange={() => first.reload?.()} /> : null}
      <div className="relative max-w-md">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" aria-label={f.t("activity.searchLabel")} placeholder={f.t("frame.search")} value={typed} onChange={(e) => setTyped(e.target.value)} className="pl-8 max-sm:text-base" />
      </div>
      {first.error ? (
        <p className="text-base text-destructive sm:text-sm">{first.error.message}</p>
      ) : !first.data ? null : lines.length === 0 ? (
        <p className="py-3 text-base text-muted-foreground sm:text-sm">{words ? f.t("activity.noMatch") : f.t("activity.empty")}</p>
      ) : (
        <ul className="divide-y divide-foreground/5">
          {lines.map((l) => (
            <li key={l.id} className="flex items-baseline gap-3 py-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-base break-words sm:text-sm">{l.title}</span>
                <span className={l.ok ? "text-base break-words text-muted-foreground sm:text-sm" : "text-base break-words text-destructive sm:text-sm"}>{l.detail}</span>
              </span>
              <time dateTime={l.at} title={format().dateTime(l.at)} className="shrink-0 text-base text-muted-foreground tabular-nums sm:text-sm">
                {when(l.at)}
              </time>
            </li>
          ))}
        </ul>
      )}
      {more && (
        <div>
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void showMore()}>
            {f.t("activity.showMore")}
          </Button>
        </div>
      )}
    </Block>
  )
}

/** "Today 09:14", "Yesterday 17:02", "Friday", "3 Nov": in the person's language and their region's way. */
export function when(iso: string, now = new Date()): string {
  const f = format()
  const d = new Date(iso)
  const days = Math.round((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86400000)
  if (days <= 0) return f.t("time.today", { time: f.time(d) })
  if (days === 1) return f.t("time.yesterday", { time: f.time(d) })
  if (days < 7) return f.weekday(d)
  return new Intl.DateTimeFormat(f.locale, { day: "numeric", month: "short", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) }).format(d)
}
