// Settings, System: where this Singular runs, its time zone and backups, its version, Sharing outside, and Delete.
// Owners and admins; the owner-only cards show to admins but cannot be changed by them. Changing the time zone and
// Delete are pages of their own (/settings/system/zone, /settings/system/delete).
import * as React from "react"
import { toast } from "@/components/ui/toast"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { ConfirmCard, PageFooter, SubPage } from "@/components/ui/page"
import { useNav } from "@/lib/router"
import { Problem } from "@/screen"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { call, changed } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { useFrame } from "@/frame/data"
import { format, useFormat } from "@/lib/format"
import { Block, Facts } from "./parts"

type Hosting = { timeZone: string; backups?: string; ready?: string; deletable: boolean; deleteHow?: string; host?: string; safe: boolean }
type System = { state: string; runsOn: string; address: string; filesKept: string; version: string; sharingOutside: boolean; owner: boolean; hosting?: Hosting; triggerJobs?: boolean }
type Job = { id: string; trigger: string; state: "failed" | "stuck"; error: string | null }

const onlyOwner = () => format().t("system.onlyOwner")

export function System() {
  const { frame } = useFrame()
  const f = useFormat()
  const s = useTool<System>("ui.system")
  const [busy, setBusy] = React.useState(false)
  const { go } = useNav()
  if (s.error) return <p className="text-base text-destructive sm:text-sm">{s.error.message}</p>
  const v = s.data
  if (!v) return null
  const h = v.hosting
  const dev = v.state === "Dev"
  const run = async (tool: string, input: unknown, said?: (r: any) => string) => {
    setBusy(true)
    const r = await runTool(tool, input, said)
    setBusy(false)
    return r
  }
  return (
    <>
      <Block title={f.t("system.whereItRuns")}>
        <Facts
          rows={[
            [f.t("system.state"), <span key="state" className="flex flex-wrap items-center gap-2"><Badge variant="outline">{v.state}</Badge>{h?.safe && <Badge variant="secondary">{f.t("system.safeStart")}</Badge>}</span>],
            [f.t("system.runsOn"), v.runsOn],
            [f.t("system.address"), v.address],
            ...(h ? [[f.t("system.timeZone"), h.timeZone] as [string, React.ReactNode]] : []),
            ...(h?.backups ? [[f.t("system.backups"), h.backups] as [string, React.ReactNode]] : []),
            [f.t("system.filesKept"), v.filesKept],
          ]}
        />
        <p className="max-w-[65ch] text-base text-pretty text-muted-foreground sm:text-sm">
          {dev
            ? f.t(h ? "system.devHintZone" : "system.devHint")
            : f.t(h ? "system.realHintZone" : "system.realHint")}
        </p>
        {h && (
          <div>
            <Button size="sm" variant="outline" onClick={() => go("/settings/system/zone")}>
              {f.t("system.changeZone")}
            </Button>
          </div>
        )}
      </Block>
      <Block title={f.t("system.version")} hint={f.t("system.versionHint", { business: frame.business })}>
        <Facts rows={[[f.t("system.running"), v.version], ...(h?.ready ? [[f.t("system.ready"), h.ready] as [string, React.ReactNode]] : [])]} />
      </Block>
      <Block title={f.t("system.sharingOutside", { business: frame.business })} hint={f.t("system.sharingOutsideHint")}>
        <label className="flex min-h-11 max-w-md items-center justify-between gap-4 text-base sm:text-sm">
          {f.t("system.allowSharingOutside", { business: frame.business })}
          <Switch checked={v.sharingOutside} disabled={!v.owner || busy} aria-label={f.t("system.allowSharingOutside", { business: frame.business })} onCheckedChange={(on) => void run("members.sharing_outside", { on })} />
        </label>
        {!v.owner && <p className="text-base text-muted-foreground sm:text-sm">{onlyOwner()}</p>}
      </Block>
      {v.triggerJobs && (
        <Block title={f.t("system.jobsTitle")}>
          <div><Button size="sm" variant="outline" onClick={() => go("/settings/system/jobs")}>{f.t("system.reviewJobs")}</Button></div>
        </Block>
      )}
      {h?.deletable && (
        <Block title={f.t("system.deleteTitle")} hint={f.t("system.deleteHint")}>
          <div>
            <Button size="sm" variant="destructive" disabled={!v.owner} onClick={() => go("/settings/system/delete")}>
              {f.t("common.delete")}
            </Button>
          </div>
          {!v.owner && <p className="text-base text-muted-foreground sm:text-sm">{onlyOwner()}</p>}
        </Block>
      )}
      {h?.deleteHow && (
        <Block title={f.t("system.deleteTitle")} hint={h.host ? f.t("system.deleteElsewhere", { host: h.host }) : f.t("system.deleteElsewhereHost")}>
          <p className="max-w-prose text-base text-muted-foreground sm:text-sm">{h.deleteHow}</p>
        </Block>
      )}
    </>
  )
}

function zones(): string[] {
  try {
    return (Intl as any).supportedValuesOf("timeZone") as string[]
  } catch {
    return []
  }
}

async function runTool(tool: string, input: unknown, said?: (r: any) => string) {
  try {
    const r = await call(tool, input)
    if (said) toast.success(said(r))
    changed()
    return r ?? true
  } catch (e: any) {
    toast.error(e.message)
    return undefined
  }
}

const BACK = { to: "/settings/system", get label() { return format().t("section.system") } }

/** The pages of their own under System: zone and delete. */
export function SystemPage({ page }: { page: string }) {
  const { frame } = useFrame()
  const f = useFormat()
  const s = useTool<System>("ui.system")
  if (s.error) return <Problem title={s.error.message} />
  const h = s.data?.hosting
  if (!s.data) return null
  if (page === "jobs" && s.data.triggerJobs) return <JobsPage />
  if (!h) return <SubPage back={BACK} title={f.t("section.system")} className="mx-0"><Problem title={f.t("system.buildingCopy")} /></SubPage>
  if (page === "zone") return <ZonePage current={h.timeZone} />
  if (page === "delete") return h.deletable && s.data.owner ? <DeletePage business={frame.business} /> : <SubPage back={BACK} title={f.t("system.deleteTitle")} className="mx-0"><Problem title={s.data.owner ? h.deleteHow ?? f.t("system.cantDeleteHere") : onlyOwner()} /></SubPage>
  return <Problem title={f.t("system.noSuchPage")} />
}

function JobsPage() {
  const f = useFormat()
  const jobs = useTool<Job[]>("triggers.failed_jobs")
  const [busy, setBusy] = React.useState<string>()
  return (
    <SubPage back={BACK} title={f.t("system.jobsTitle")} className="mx-0">
      {jobs.error && <Problem title={jobs.error.message} />}
      {jobs.data?.length === 0 && <p className="text-muted-foreground">{f.t("system.jobsEmpty")}</p>}
      {jobs.data?.map((job) => (
        <Block key={job.id} title={job.trigger} hint={job.error ?? f.t(job.state === "stuck" ? "system.jobStuck" : "system.jobFailed")}>
          <div>
            <Button size="sm" variant="outline" disabled={busy !== undefined} onClick={async () => {
              setBusy(job.id)
              await runTool("triggers.retry_job", { id: job.id }, () => f.t("system.jobQueued"))
              setBusy(undefined)
            }}>
              {f.t("system.runJobAgain")}
            </Button>
          </div>
        </Block>
      ))}
    </SubPage>
  )
}

function ZonePage({ current }: { current: string }) {
  const f = useFormat()
  const { go } = useNav()
  const [zone, setZone] = React.useState(current)
  const list = React.useMemo(zones, [])
  return (
    <SubPage back={BACK} title={f.t("system.changeZone")} description={f.t("system.zoneHint")} className="mx-0">
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault()
          if (await runTool("hosting.set_time_zone", { time_zone: zone }, (r) => f.t("system.zoneSaved", { zone: r.timeZone }))) go(BACK.to)
        }}
      >
        <Field>
          <FieldLabel htmlFor="zone">{f.t("system.timeZone")}</FieldLabel>
          <Input id="zone" name="zone" list="zones" value={zone} onChange={(e) => setZone(e.target.value)} required autoComplete="off" className="max-sm:text-base" />
          <datalist id="zones">
            {list.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
          <FieldDescription>{f.t("system.now", { zone: current })}</FieldDescription>
        </Field>
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
            {f.t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!zone.trim() || zone === current}>
            {f.t("common.save")}
          </Button>
        </PageFooter>
      </form>
    </SubPage>
  )
}

function DeletePage({ business }: { business: string }) {
  const f = useFormat()
  const { go } = useNav()
  const [typed, setTyped] = React.useState("")
  return (
    <SubPage back={BACK} title={f.t("system.deleteTitle")} className="mx-0">
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (typed.trim() === business && (await runTool("hosting.delete", { name: typed }, (r) => r.message))) go(BACK.to)
        }}
      >
        <ConfirmCard
          title={f.t("system.deleteConfirm", { business })}
          description={f.t("system.deleteConfirmHint")}
          action={
            <>
              <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
                {f.t("common.cancel")}
              </Button>
              <Button type="submit" variant="destructive" disabled={typed.trim() !== business}>
                {f.t("common.delete")}
              </Button>
            </>
          }
        >
          <Field>
            <FieldLabel htmlFor="delete-name">{f.t("system.typeToGoOn", { business })}</FieldLabel>
            <Input id="delete-name" name="name" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="max-sm:text-base" />
          </Field>
        </ConfirmCard>
      </form>
    </SubPage>
  )
}
