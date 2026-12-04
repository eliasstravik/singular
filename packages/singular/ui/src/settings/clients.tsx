// Settings, Clients: each client in the repo's clients/ (apps, stations, connectors, systems), whether the owner let
// it in, the devices and people signed in through it, and the builds handed over. Ending a device's sign-in is a page
// of its own (/settings/clients/remove/<id>) with a ConfirmCard: no pop-ups.
import * as React from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ConfirmCard, SubPage } from "@/components/ui/page"
import { toast } from "@/components/ui/toast"
import { call, changed } from "@/lib/api"
import { format, useFormat } from "@/lib/format"
import { useTool } from "@/lib/hooks"
import { Link, useNav } from "@/lib/router"
import { Problem } from "@/screen"
import { Block, Facts } from "./parts"

type Client = { name: string; title: string; kind: string; for: string; signsInBy: string; reaches: string; offers: string[]; state: string; approval?: string; folder: string }
type Device = { client: string; id: string; name: string; kind: "device" | "person"; place?: string | null; lastSeen: string | null; madeBy?: string }
type Build = { client: string; version: string; platform: string; name: string; size: number; at: string; download: string }

const BACK = { to: "/settings/clients", get label() { return format().t("section.clients") } }

export function Clients() {
  const f = useFormat()
  const list = useTool<{ clients: Client[]; problems: { name: string; problem: string }[] }>("clients.list")
  const devices = useTool<Device[]>("clients.devices")
  const builds = useTool<Build[]>("clients.releases")
  if (list.error) return <Problem title={list.error.message} />
  if (!list.data) return null
  const { clients, problems } = list.data
  return (
    <>
      <Block title={f.t("clients.title")} hint={f.t("clients.hint")}>
        {!clients.length && <p className="text-base text-muted-foreground sm:text-sm">{f.t("clients.none")}</p>}
        <ul className="grid gap-3">
          {clients.map((c) => (
            <li key={c.name} className="grid gap-2 rounded-lg border p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{c.title}</span>
                <Badge variant="outline">{c.kind}</Badge>
                <Badge variant={c.state === "let in" ? "secondary" : "destructive"}>{c.state}</Badge>
              </div>
              <Facts
                rows={[
                  [f.t("clients.folder"), <code key="f">{c.folder}</code>],
                  [f.t("clients.for"), c.for],
                  [f.t("clients.signsIn"), c.signsInBy],
                  [f.t("clients.reaches"), c.reaches],
                  ...(c.offers.length ? [[f.t("clients.offers"), c.offers.join(", ")] as [string, React.ReactNode]] : []),
                ]}
              />
              {c.approval && (
                <div>
                  <Button size="sm" variant="outline" render={<Link to="/approvals" />}>
                    {f.t("clients.answer")}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
        {problems.map((p) => (
          <p key={p.name} className="text-base text-destructive sm:text-sm">
            {p.problem}
          </p>
        ))}
      </Block>
      <Block title={f.t("clients.devices")} hint={f.t("clients.devicesHint")}>
        {!devices.data?.length && <p className="text-base text-muted-foreground sm:text-sm">{f.t("clients.noDevices")}</p>}
        <ul className="grid gap-2">
          {(devices.data ?? []).map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-3">
              <div className="grid">
                <span className="font-medium">{d.name}</span>
                <span className="text-sm text-muted-foreground">{f.t("clients.deviceLine", { client: d.client, seen: d.lastSeen ? new Date(d.lastSeen).toLocaleString() : f.t("clients.never") })}</span>
              </div>
              <Button size="sm" variant="outline" render={<Link to={`/settings/clients/remove/${encodeURIComponent(d.id)}`} />}>
                {f.t("clients.end")}
              </Button>
            </li>
          ))}
        </ul>
      </Block>
      <Block title={f.t("clients.builds")} hint={f.t("clients.buildsHint")}>
        {!builds.data?.length && <p className="text-base text-muted-foreground sm:text-sm">{f.t("clients.noBuilds")}</p>}
        <ul className="grid gap-2">
          {(builds.data ?? []).map((b) => (
            <li key={`${b.client}-${b.platform}-${b.version}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-3">
              <span>
                {b.client} {b.version} · {b.platform}
              </span>
              <a className="text-sm underline underline-offset-4" href={b.download}>
                {f.t("clients.download")}
              </a>
            </li>
          ))}
        </ul>
      </Block>
    </>
  )
}

/** A page of its own under Clients: end one device's or person's sign-in. */
export function ClientsPage({ page, id }: { page: string; id?: string }) {
  const f = useFormat()
  const { go } = useNav()
  const devices = useTool<Device[]>("clients.devices")
  const [busy, setBusy] = React.useState(false)
  if (page !== "remove" || !id) return <Problem title={f.t("settings.noSuchPage")} />
  if (devices.error) return <Problem title={devices.error.message} />
  if (!devices.data) return null
  const d = devices.data.find((x) => x.id === id)
  if (!d) return <SubPage back={BACK} title={f.t("page.clients.remove")} className="mx-0"><Problem title={f.t("clients.gone")} /></SubPage>
  return (
    <SubPage back={BACK} title={f.t("page.clients.remove")} className="mx-0">
      <ConfirmCard
        title={f.t("clients.endTitle", { name: d.name })}
        description={f.t(d.kind === "device" ? "clients.endDevice" : "clients.endPerson", { name: d.name })}
        action={
          <>
            <Button variant="outline" onClick={() => go(BACK.to)}>
              {f.t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await call("clients.revoke", { device: d.id })
                  changed()
                  toast.success(f.t("clients.ended", { name: d.name }))
                  go(BACK.to)
                } catch (e: any) {
                  toast.error(e.message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {f.t("clients.end")}
            </Button>
          </>
        }
      />
    </SubPage>
  )
}
