// Share, on every plugin: the people with access, and General access, a ladder of three.
import * as React from "react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { call, changed } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { useFormat, roleName } from "@/lib/format"
import { useFrame } from "./data"
import type { PluginInfo } from "./plugin"

type ShareView = {
  plugin: string
  title: string
  maker: { id: string; name: string } | null
  people: { id: string; name: string; role: string }[]
  groups?: { id: string; name: string; members: number }[]
  general: "invited" | "business" | "link"
  ladder: { step: string; words: string; greyed?: string }[]
  canChange: boolean
}
type Member = { id: string; name: string; role: string; email?: string }

export function ShareBody({ plugin, titled = true }: { plugin: Pick<PluginInfo, "name">; titled?: boolean }) {
  const { frame } = useFrame()
  const f = useFormat()
  const s = useTool<ShareView>("members.share", { plugin: plugin.name })
  const members = useTool<{ members: Member[] }>(s.data?.canChange ? "members.list" : null)
  const groups = useTool<{ groups: { id: string; name: string; members: unknown[] }[] }>(s.data?.canChange ? "members.groups" : null)
  const [find, setFind] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const v = s.data
  if (!v) return <p className="text-sm text-muted-foreground">{s.error?.message ?? "…"}</p>
  const run = async (tool: string, input: Record<string, unknown>) => {
    setBusy(true)
    try {
      const r = await call(tool, { plugin: plugin.name, ...input })
      if (r?.waitingForApproval) toast(r.message)
      changed()
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setBusy(false)
    }
  }
  const have = new Set([v.maker?.id, ...v.people.map((p) => p.id)])
  const want = find.trim().toLowerCase()
  const sharedGroups = new Set((v.groups ?? []).map((g) => g.id))
  const matches: (Member & { group?: true })[] = want
    ? [
        ...(groups.data?.groups ?? []).filter((g) => !sharedGroups.has(g.id) && g.name.toLowerCase().includes(want)).map((g) => ({ id: g.id, name: g.name, role: f.t("share.groupCount", { count: g.members.length }), group: true as const })),
        ...(members.data?.members ?? []).filter((m) => !have.has(m.id) && (m.name.toLowerCase().includes(want) || m.email?.toLowerCase().includes(want))),
      ].slice(0, 6)
    : []
  const you = (id: string, name: string) => (id === frame.me.id && name !== "You" ? f.t("share.you", { name }) : name)
  const host = (() => {
    try {
      return new URL(frame.address).host
    } catch {
      return frame.address
    }
  })()
  const rows: [string, string, string, boolean][] = [...(v.maker ? [[v.maker.id, you(v.maker.id, v.maker.name), f.t("share.maker"), true] as [string, string, string, boolean]] : []), ...v.people.filter((p) => p.id !== v.maker?.id).map((p) => [p.id, you(p.id, p.name), p.role === "Guest" ? f.t("share.invitedGuest") : f.t("share.invited"), false] as [string, string, string, boolean])]
  const hints: Record<string, string> = {
    invited: "",
    business: f.t("share.businessHint"),
    link: f.t("share.linkHint", { business: frame.business, address: `${host}/p/${plugin.name}` }),
  }
  const names: Record<string, string> = { invited: f.t("share.invitedOnly"), business: f.t("share.anyoneAt", { business: frame.business }), link: f.t("share.anyoneLink") }
  return (
    <div className="flex flex-col gap-4">
      {titled && <p className="text-sm font-medium">{f.t("details.shareTitle", { title: v.title })}</p>}
      {v.canChange ? (
        <div className="relative">
          <Input name="add-people" aria-label={f.t("share.addPeople")} placeholder={f.t("share.addPlaceholder")} value={find} onChange={(e) => setFind(e.target.value)} className="max-sm:text-base" autoComplete="off" />
          {matches.length > 0 && (
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: a combobox's list of choices
            <ul role="listbox" aria-label={f.t("share.peopleToAdd")} className="mt-1 flex flex-col rounded-lg border bg-popover p-1">
              {matches.map((m) => (
                <li key={m.id}>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    className="h-auto min-h-9 w-full justify-start gap-2 px-2 text-left font-normal sm:min-h-8"
                    onClick={() => {
                      setFind("")
                      void (m.group ? run("members.share_group", { group: m.id }) : run("members.share_add", { member: m.id }))
                    }}
                  >
                    <span className="flex-1 truncate">{m.name}</span>
                    <span className="text-muted-foreground">{roleName(f, m.role)}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {want && members.data && matches.length === 0 && <p className="mt-1 text-sm text-muted-foreground">{f.t("share.nobody")}</p>}
        </div>
      ) : (
        <p className="text-base text-muted-foreground sm:text-sm">{f.t("share.onlyMaker", { who: v.maker && v.maker.id !== frame.me.id ? "named" : "maker", maker: v.maker?.name ?? "" })}</p>
      )}
      <div className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">{f.t("share.withAccess")}</p>
        <ul className="flex flex-col">
          {(v.groups ?? []).map((g) => (
            <li key={g.id} className="flex min-h-11 items-center gap-3 text-base sm:text-sm">
              <span className="min-w-0 flex-1 truncate">{g.name}</span>
              <span className="text-muted-foreground">
                {f.t("share.groupPeople", { count: g.members })}
              </span>
              {v.canChange && (
                <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={busy} onClick={() => run("members.share_group", { group: g.id, on: false })}>
                  {f.t("share.remove")}
                </Button>
              )}
            </li>
          ))}
          {rows.map(([id, n, r, maker]) => (
            <li key={id} className="flex min-h-11 items-center gap-3 text-base sm:text-sm">
              <span className="min-w-0 flex-1 truncate">{n}</span>
              <span className="text-muted-foreground">{r}</span>
              {v.canChange && !maker && (
                <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={busy} onClick={() => run("members.share_remove", { member: id })}>
                  {f.t("share.remove")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">{f.t("share.general")}</p>
        <RadioGroup value={v.general} onValueChange={(x) => run("members.share_general", { general: String(x) })} aria-label={f.t("share.general")}>
          {v.ladder.map((step) => {
            const off = !!step.greyed
            const hint = off ? f.t("share.outsideOff", { business: frame.business }) : hints[step.step]
            return (
              <label key={step.step} className="flex min-h-11 items-start gap-3 py-1 text-base aria-disabled:opacity-50 sm:text-sm" aria-disabled={off || !v.canChange || undefined}>
                <span className="flex h-lh items-center">
                  <RadioGroupItem value={step.step} disabled={off || !v.canChange || busy} />
                </span>
                <span className="flex flex-col">
                  {names[step.step] ?? step.words}
                  {hint ? <span className="text-muted-foreground">{hint}</span> : null}
                </span>
              </label>
            )
          })}
        </RadioGroup>
      </div>
    </div>
  )
}
