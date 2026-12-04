// A plugin's Details: who made it, who has it, where it is from, its parts, what it reaches, its triggers; and switching
// it off or removing it, on the page. Its pages of their own: Share, Remove and New group (/<plugin>/details/<page>).
import * as React from "react"
import { toast } from "@/components/ui/toast"
import { format, useFormat } from "@/lib/format"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { ConfirmCard, PageHeader, SubPage } from "@/components/ui/page"
import { call, changed, inChat } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { Link, useNav } from "@/lib/router"
import { RemovePage } from "@/plugins/plugins"
import { useFrame } from "./data"
import { ago } from "@/lib/time"
import { Problem } from "@/screen"
import type { PluginInfo } from "./plugin"
import { installApp } from "./plugin"
import { ShareBody } from "./share"
import { NewGroupPage } from "./sidebar"

type Details = PluginInfo & { rows: [string, string][]; triggers: { name: string; title: string; line: string; state: string }[] }

export function DetailsPage({ plugin, page }: { plugin: string; page?: string }) {
  if (page === "remove") return <RemovePage plugin={plugin} />
  if (page === "share") return <SharePage plugin={plugin} />
  if (page === "group") return <NewGroupPage plugin={plugin} />
  if (page === "rollback") return <RollBackPage plugin={plugin} />
  return <About plugin={plugin} />
}

/** Share: who has it and General access, a page of its own. */
function SharePage({ plugin }: { plugin: string }) {
  const { frame } = useFrame()
  const item = frame.sidebar.find((s) => s.name === plugin)
  const title = item?.title ?? plugin
  const f = useFormat()
  return (
    <SubPage back={{ to: `/${plugin}`, label: title }} title={f.t("details.shareTitle", { title })} description={f.t("details.shareHint")}>
      <Card>
        <CardContent>
          <ShareBody plugin={{ name: plugin }} titled={false} />
        </CardContent>
      </Card>
    </SubPage>
  )
}

function About({ plugin }: { plugin: string }) {
  const d = useTool<Details>("ui.details", { plugin })
  const { frame } = useFrame()
  const { go } = useNav()
  const f = useFormat()
  const [busy, setBusy] = React.useState(false)
  const flip = async (on: boolean) => {
    setBusy(true)
    try {
      const r: any = await call("plugins.switch", { plugin, on })
      toast.success(r.message)
      changed()
    } catch (e: any) {
      toast.error(e.message)
    }
    setBusy(false)
  }
  if (d.error) return <Problem title={d.error.message} />
  const v = d.data
  if (!v) return null
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-8">
      <PageHeader back={{ to: `/${v.name}`, label: v.title }} title={f.t("details.title", { title: v.title })} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-base sm:text-sm">
        {v.rows.map(([k, val]) => (
          <React.Fragment key={k}>
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words">{k === "Last changed" ? lastChanged(val) : val}</dd>
          </React.Fragment>
        ))}
      </dl>
      {v.triggers.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-medium sm:text-sm">{f.t("details.triggers")}</h2>
          <ul className="divide-y divide-foreground/5">
            {v.triggers.map((t) => (
              <li key={t.name} className="flex items-center gap-3 py-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-base sm:text-sm">{t.title}</span>
                  <span className="text-base text-muted-foreground sm:text-sm">{t.line}</span>
                </span>
                <Badge variant="outline">{t.state}</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}
      {v.about && <p className="border-t pt-6 text-base text-pretty text-muted-foreground sm:text-sm">{v.about}</p>}
      {v.app && v.mayMenu && !inChat && (
        <section className="flex flex-wrap gap-2 border-t pt-6">
          <Button variant="outline" size="sm" onClick={() => void installApp()}>
            {f.t("details.installApp")}
          </Button>
        </section>
      )}
      {!inChat && v.mayChange && frame.plugins && (
        <Card className="gap-4">
          <CardHeader>
            <CardTitle>{v.off ? f.t("details.switchedOff") : f.t("details.switchOff")}</CardTitle>
            <CardDescription>
              {v.off ? f.t("details.offHint", { title: v.title }) : f.t("details.switchOffHint", { title: v.title })}
            </CardDescription>
          </CardHeader>
          <CardFooter className="justify-end border-t">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void flip(!!v.off)}>
              {v.off ? f.t("details.switchOn") : f.t("details.switchOffButton", { title: v.title })}
            </Button>
          </CardFooter>
        </Card>
      )}
      {!inChat && v.mayChange && frame.plugins && <Versions plugin={v.name} />}
      {!inChat && v.mayChange && frame.plugins && (
        <Card className="gap-4 border-destructive/40">
          <CardHeader>
            <CardTitle>{f.t("details.remove")}</CardTitle>
            <CardDescription>{f.t("details.removeHint", { business: frame.business })}</CardDescription>
          </CardHeader>
          <CardFooter className="justify-end border-t">
            <Button variant="destructive" size="sm" onClick={() => go(`/${v.name}/details/remove`)}>
              {f.t("details.removeButton", { title: v.title })}
            </Button>
          </CardFooter>
        </Card>
      )}
    </div>
  )
}

type Version = { commit: string; short: string; by: string; at: string; message: string; now?: boolean }

/** Its earlier saves, each with Roll back: the same as tools.plugins.versions and roll_back. */
function Versions({ plugin }: { plugin: string }) {
  const v = useTool<{ versions: Version[] }>("plugins.versions", { plugin })
  const { go } = useNav()
  const f = useFormat()
  const list = v.data?.versions ?? []
  if (v.error || list.length < 2) return null
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-base font-medium sm:text-sm">{f.t("details.earlierVersions")}</h2>
      <ul className="divide-y divide-foreground/5">
        {list.slice(0, 10).map((x) => (
          <li key={x.commit} className="flex items-center gap-3 py-3">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-base sm:text-sm">{x.message}</span>
              <span className="text-base text-muted-foreground sm:text-sm">
                {x.by} · {ago(x.at)} · <span className="font-mono">{x.short}</span>
              </span>
            </span>
            {x.now ? (
              <Badge variant="outline">{f.t("details.now")}</Badge>
            ) : (
              <Button variant="outline" size="sm" onClick={() => go(`/${plugin}/details/rollback?to=${x.commit}`)}>
                {f.t("details.rollBack")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Roll back to one save: a page of its own, then a new save with that code. */
function RollBackPage({ plugin }: { plugin: string }) {
  const { frame } = useFrame()
  const { go, query } = useNav()
  const v = useTool<{ versions: Version[] }>("plugins.versions", { plugin })
  const f = useFormat()
  const [busy, setBusy] = React.useState(false)
  const title = frame.sidebar.find((s) => s.name === plugin)?.title ?? plugin
  const back = { to: `/${plugin}/details`, label: f.t("details.title", { title }) }
  const x = v.data?.versions.find((y) => y.commit === query.get("to"))
  if (v.error) return <Problem title={v.error.message} />
  if (!v.data) return null
  if (!x || x.now) return <SubPage back={back} title={f.t("details.rollBack")}><Problem title={f.t("details.notAVersion")} /></SubPage>
  return (
    <SubPage back={back} title={f.t("details.rollBackTitle", { title })}>
      <ConfirmCard
        title={f.t("details.rollBackTo", { title, short: x.short })}
        description={f.t("details.rollBackHint", { message: x.message, by: x.by, when: ago(x.at) })}
        action={
          <>
            <Button variant="outline" onClick={() => go(back.to)}>
              {f.t("common.cancel")}
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  const r: any = await call("plugins.roll_back", { plugin, to: x.commit })
                  if (r?.waitingForApproval) toast(r.message)
                  else toast.success(r.message)
                  changed()
                  go(back.to)
                } catch (e: any) {
                  toast.error(e.message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {f.t("details.rollBack")}
            </Button>
          </>
        }
      />
    </SubPage>
  )
}

function lastChanged(v: string) {
  const [at, by] = v.split("|")
  const when = ago(at)
  return format().t("details.lastChanged", { when: `${when[0]!.toUpperCase()}${when.slice(1)}`, by: by ?? "" })
}
