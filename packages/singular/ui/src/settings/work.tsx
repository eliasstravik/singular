// Settings, Members, Work accounts: people sign in with Google, Microsoft or the company's own login, once the owner
// types the business's own app entry at that service. The entry goes to the vault, through a link opened from Set up,
// a page of its own at /settings/members/work.
import * as React from "react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { PageFooter, SubPage } from "@/components/ui/page"
import { useNav } from "@/lib/router"
import { call, changed } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { Segmented } from "@/components/ui/tabs"
import { useFormat } from "@/lib/format"
import { Block, CopyRow, Facts } from "./parts"

type Work = { services: { service: "google" | "microsoft" | "company"; title: string; state: string }[]; backAddress: string; mayChange: boolean; vault: boolean }

export function WorkAccounts() {
  const f = useFormat()
  const w = useTool<Work>("members.work_accounts")
  const { go } = useNav()
  const v = w.data
  if (!v) return null
  const on = v.services.filter((s) => s.state !== "Off")
  return (
    <Block title={f.t("work.title")} hint={f.t("work.hint")}>
      <Facts rows={v.services.map((s) => [s.service === "company" && s.title !== "Company login" ? f.t("work.companyLoginNamed", { title: s.title }) : s.title, s.state] as [string, string])} />
      {v.mayChange ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => go("/settings/members/work")} disabled={!v.vault}>
            {f.t("work.setUp")}
          </Button>
          {on.map((s) => (
            <Button
              key={s.service}
              size="sm"
              variant="ghost"
              onClick={async () => {
                try {
                  await call("members.work_off", { service: s.service })
                  toast.success(f.t("work.signInOff", { title: s.title }))
                  changed()
                } catch (e: any) {
                  toast.error(e.message)
                }
              }}
            >
              {f.t("work.switchOff", { title: s.title })}
            </Button>
          ))}
        </div>
      ) : (
        <p className="text-base text-muted-foreground sm:text-sm">{f.t("work.ownerOnly")}</p>
      )}
      {!v.vault && <p className="text-base text-muted-foreground sm:text-sm">{f.t("work.noVault")}</p>}
    </Block>
  )
}

/** Set up a work account: a page of its own. Continue opens the vault's page for the app entry. */
export function WorkSetUpPage() {
  const f = useFormat()
  const w = useTool<Work>("members.work_accounts")
  const { go } = useNav()
  const [service, setService] = React.useState<"google" | "microsoft" | "company">("google")
  const [directory, setDirectory] = React.useState("")
  const [issuer, setIssuer] = React.useState("")
  const [title, setTitle] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const BACK = { to: "/settings/members", label: f.t("section.members") }
  const v = w.data
  if (w.error) return <p className="text-base text-destructive sm:text-sm">{w.error.message}</p>
  if (!v) return null
  const run = async () => {
    setBusy(true)
    // Opened at once, so the browser lets the page open it; the link goes in when it comes back.
    const tab = window.open("", "_blank")
    try {
      const r: any = await call("members.work_setup", { service, ...(service === "microsoft" ? { directory } : {}), ...(service === "company" ? { issuer, title } : {}) })
      if (tab) tab.location.href = r.link
      else window.location.href = r.link
      toast.success(f.t("work.typeEntry"))
      changed()
      go(BACK.to)
    } catch (e: any) {
      tab?.close()
      toast.error(e.message)
    }
    setBusy(false)
  }
  return (
    <SubPage back={BACK} title={f.t("work.setUpTitle")} description={f.t("work.setUpDescription")} className="mx-0">
      {!v.mayChange || !v.vault ? (
        <p className="text-base text-muted-foreground sm:text-sm">{!v.mayChange ? f.t("work.ownerOnly") : f.t("work.noVault")}</p>
      ) : (
        <form
          className="flex min-w-0 flex-col gap-6"
          onSubmit={(e) => {
            e.preventDefault()
            void run()
          }}
        >
          <Field>
            <FieldLabel>{f.t("work.service")}</FieldLabel>
            <Segmented
              label={f.t("work.service")}
              value={service}
              onChange={(x) => setService(x as typeof service)}
              options={[
                { value: "google", label: "Google" },
                { value: "microsoft", label: "Microsoft" },
                { value: "company", label: f.t("work.companyLogin") },
              ]}
            />
          </Field>
          <Field>
            <FieldLabel>{f.t("work.backAddress")}</FieldLabel>
            <CopyRow value={v.backAddress} label={f.t("work.backAddressCopied")} />
            <FieldDescription>{f.t("work.backAddressHint")}</FieldDescription>
          </Field>
          {service === "microsoft" && (
            <Field>
              <FieldLabel htmlFor="work-directory">{f.t("work.directory")}</FieldLabel>
              <Input id="work-directory" value={directory} onChange={(e) => setDirectory(e.target.value)} className="max-sm:text-base" />
            </Field>
          )}
          {service === "company" && (
            <>
              <Field>
                <FieldLabel htmlFor="work-issuer">{f.t("work.issuer")}</FieldLabel>
                <Input id="work-issuer" placeholder="https://…" value={issuer} onChange={(e) => setIssuer(e.target.value)} className="max-sm:text-base" />
              </Field>
              <Field>
                <FieldLabel htmlFor="work-title">{f.t("work.issuerTitle")}</FieldLabel>
                <Input id="work-title" value={title} onChange={(e) => setTitle(e.target.value)} className="max-sm:text-base" />
              </Field>
            </>
          )}
          <PageFooter>
            <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
              {f.t("common.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {f.t("work.continue")}
            </Button>
          </PageFooter>
        </form>
      )}
    </SubPage>
  )
}
