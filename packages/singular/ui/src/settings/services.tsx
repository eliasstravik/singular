// Settings, Services: outside services whose tools people and their agents use, added at runtime with no file in
// the repo. The list shows each service, its accounts (for everyone, or one person's own, labelled when several)
// and how many tools it gives. Add service is a page of its own (/settings/services/add): the catalog first, one pick
// and a sign-in link; then another service by its address (a tool server, an API description or a GraphQL API; an API
// signs in with a key, or with the business's own app entry at the addresses given). Removing one is a page with a ConfirmCard
// (/settings/services/remove/<name>?account=…): no pop-ups.
import * as React from "react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ConfirmCard, PageFooter, SubPage } from "@/components/ui/page"
import { Spinner } from "@/components/ui/spinner"
import { Segmented } from "@/components/ui/tabs"
import { toast } from "@/components/ui/toast"
import { call, changed } from "@/lib/api"
import { format, useFormat } from "@/lib/format"
import { useTool } from "@/lib/hooks"
import { useNav } from "@/lib/router"
import { Problem } from "@/screen"
import { Block } from "./parts"
import { SignInLink } from "./accounts"

type Account = { id: string; label: string; forWhom: "everyone" | "you" | "a member"; state: "waiting" | "connected" | "again" }
type Service = { name: string; title: string; catalog?: string; way: "server" | "api" | "graphql"; address: string; tools: string[]; problem?: string; accounts: Account[] }
type Pick = { id: string; title: string; about: string; ways: string[]; from: string; added: boolean }
type List = { services: Service[]; catalog: Pick[]; mayAddForEveryone: boolean; minutes: number }
type Made = { title: string; link: string; endsAt: string }

const BACK = {
  to: "/settings/services",
  get label() {
    return format().t("section.services")
  },
}

export function Services() {
  const f = useFormat()
  const l = useTool<List>("services.list")
  const nav = useNav()
  // Back from the browser's sign-in: read the states again.
  React.useEffect(() => {
    const back = () => document.visibilityState === "visible" && l.reload()
    document.addEventListener("visibilitychange", back)
    window.addEventListener("focus", back)
    return () => {
      document.removeEventListener("visibilitychange", back)
      window.removeEventListener("focus", back)
    }
  }, [l.reload])
  if (l.error) return <p className="text-base text-destructive sm:text-sm">{l.error.message}</p>
  const v = l.data
  if (!v) return null
  const forWhom = (a: Account) => (a.forWhom === "everyone" ? f.t("services.forEveryone") : a.forWhom === "you" ? f.t("services.forYou") : f.t("services.forMember"))
  return (
    <Block title={f.t("section.services")} hint={v.mayAddForEveryone ? f.t("services.hintAdmin") : f.t("services.hintMember")}>
      {v.services.length > 0 ? (
        <ul className="divide-y divide-foreground/5">
          {v.services.map((s) => (
            <li key={s.name} className="flex flex-col gap-2 py-3">
              <span className="flex min-w-0 flex-col">
                <span className="text-base font-medium sm:text-sm">{s.title}</span>
                <span className="text-base text-pretty text-muted-foreground sm:text-sm">
                  {f.t("services.tools", { count: s.tools.length })}
                  {s.problem ? ` · ${f.t("services.problem", { why: s.problem })}` : ""}
                </span>
              </span>
              <ul className="flex flex-col gap-1">
                {s.accounts.map((a) => (
                  <li key={a.id} className="flex items-center gap-3">
                    <span className="min-w-0 flex-1 truncate text-base text-muted-foreground sm:text-sm">
                      {[a.label, forWhom(a)].filter(Boolean).join(" · ")}
                    </span>
                    {a.state === "connected" ? (
                      <Badge variant="outline">{f.t("accounts.connected")}</Badge>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => nav.go(`/settings/accounts?again=${encodeURIComponent(a.id)}`)}>
                        {a.state === "waiting" ? f.t("accounts.signIn") : f.t("accounts.signInAgain")}
                      </Button>
                    )}
                    {(a.forWhom === "you" || v.mayAddForEveryone) && (
                      <Button size="sm" variant="ghost" onClick={() => nav.go(`/settings/services/remove/${encodeURIComponent(s.name)}?account=${encodeURIComponent(a.id)}`)}>
                        {f.t("services.remove")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-base text-muted-foreground sm:text-sm">{f.t("services.none")}</p>
      )}
      <div>
        <Button size="sm" variant="outline" onClick={() => nav.go("/settings/services/add")}>
          {f.t("services.add")}
        </Button>
      </div>
    </Block>
  )
}

/** Add service: the catalog, one pick; or another service by its address. Then its sign-in link, on the page. */
export function AddServicePage() {
  const f = useFormat()
  const l = useTool<List>("services.list")
  const { go } = useNav()
  const [picked, setPicked] = React.useState<string | null>(null)
  const [address, setAddress] = React.useState("")
  const [title, setTitle] = React.useState("")
  const [way, setWay] = React.useState("server")
  // An API: a key, or the business's own app entry, signed in at these addresses.
  const [signs, setSigns] = React.useState("key")
  const [authorize, setAuthorize] = React.useState("")
  const [token, setToken] = React.useState("")
  const [scope, setScope] = React.useState("")
  const [label, setLabel] = React.useState("")
  const [who, setWho] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [made, setMade] = React.useState<Made | null>(null)
  if (l.error) return <p className="text-base text-destructive sm:text-sm">{l.error.message}</p>
  const v = l.data
  if (!v) return null
  const forWho = who ?? (v.mayAddForEveryone ? "everyone" : "me")
  if (made)
    return (
      <SubPage back={BACK} title={f.t("accounts.signInTo", { title: made.title })} className="mx-0">
        <SignInLink made={made} minutes={v.minutes} onDone={() => go(BACK.to)} />
      </SubPage>
    )
  const pick = v.catalog.find((c) => c.id === picked)
  const add = async () => {
    setBusy(true)
    setError(null)
    try {
      const where = /^https?:\/\//.test(address) ? address : `https://${address}`
      const app = way !== "server" && signs === "app" ? { authorize: authorize.trim(), token: token.trim(), ...(scope.trim() ? { scope: scope.trim() } : {}) } : {}
      const input = pick ? { catalog: pick.id } : { [way]: where, ...(title.trim() ? { title } : {}), ...app }
      const r = await call("services.add", { ...input, ...(label.trim() ? { label } : {}), for: forWho })
      changed()
      setMade({ title: r.title, link: r.link, endsAt: r.endsAt })
    } catch (err: any) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  const host = (u: string) => {
    try {
      return new URL(u).host
    } catch {
      return u
    }
  }
  return (
    <SubPage back={BACK} title={f.t("services.addTitle")} description={f.t("services.addHint")} className="mx-0">
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <Field>
          <FieldLabel>{f.t("services.catalog")}</FieldLabel>
          <ul className="grid gap-2 sm:grid-cols-2" aria-label={f.t("services.catalog")}>
            {[...v.catalog.map((c) => ({ id: c.id, title: c.title, about: c.about, added: c.added })), { id: "", title: f.t("services.other"), about: f.t("services.otherHint"), added: false }].map((c) => {
              const on = (picked ?? "") === c.id && picked !== null
              return (
                <li key={c.id || "other"}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => setPicked(c.id)}
                    className="flex h-full w-full flex-col items-start gap-0.5 rounded-lg border p-3 text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:border-primary aria-pressed:bg-accent"
                  >
                    <span className="flex w-full items-center gap-2 text-base font-medium sm:text-sm">
                      <span className="flex-1">{c.title}</span>
                      {c.added && <Badge variant="outline">{f.t("services.added")}</Badge>}
                    </span>
                    <span className="text-base text-pretty text-muted-foreground sm:text-sm">{c.about}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          {pick && <FieldDescription>{f.t("services.from", { host: host(pick.from) })}</FieldDescription>}
        </Field>
        {picked === "" && (
          <>
            <Field>
              <FieldLabel>{f.t("accounts.how")}</FieldLabel>
              <Segmented
                label={f.t("accounts.how")}
                value={way}
                onChange={setWay}
                options={[
                  { value: "server", label: f.t("services.toolServer") },
                  { value: "api", label: f.t("services.apiDescription") },
                  { value: "graphql", label: f.t("services.graphql") },
                ]}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="service-address">{f.t("services.address")}</FieldLabel>
              <Input id="service-address" name="service-address" placeholder={f.t("services.addressPlaceholder")} value={address} onChange={(e) => setAddress(e.target.value)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} className="max-sm:text-base" />
            </Field>
            <Field>
              <FieldLabel htmlFor="service-title">{f.t("services.name")}</FieldLabel>
              <Input id="service-title" name="service-title" placeholder={f.t("services.namePlaceholder")} value={title} onChange={(e) => setTitle(e.target.value)} className="max-sm:text-base" />
            </Field>
            {way !== "server" && (
              <Field>
                <FieldLabel>{f.t("services.signsIn")}</FieldLabel>
                <Segmented
                  label={f.t("services.signsIn")}
                  value={signs}
                  onChange={setSigns}
                  options={[
                    { value: "key", label: f.t("services.withKey") },
                    { value: "app", label: f.t("services.withAppEntry") },
                  ]}
                />
                {signs === "app" && <FieldDescription>{f.t("services.appEntryHint")}</FieldDescription>}
              </Field>
            )}
            {way !== "server" && signs === "app" && (
              <>
                <Field>
                  <FieldLabel htmlFor="service-authorize">{f.t("services.authorize")}</FieldLabel>
                  <Input id="service-authorize" name="service-authorize" type="url" placeholder={f.t("services.authorizePlaceholder")} value={authorize} onChange={(e) => setAuthorize(e.target.value)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} className="max-sm:text-base" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="service-token">{f.t("services.token")}</FieldLabel>
                  <Input id="service-token" name="service-token" type="url" placeholder={f.t("services.tokenPlaceholder")} value={token} onChange={(e) => setToken(e.target.value)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} className="max-sm:text-base" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="service-scope">{f.t("services.scope")}</FieldLabel>
                  <Input id="service-scope" name="service-scope" placeholder={f.t("services.scopePlaceholder")} value={scope} onChange={(e) => setScope(e.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} className="max-sm:text-base" />
                  <FieldDescription>{f.t("services.scopeHint")}</FieldDescription>
                </Field>
              </>
            )}
          </>
        )}
        {picked !== null && (
          <>
            <Field>
              <FieldLabel htmlFor="service-label">{f.t("accounts.label")}</FieldLabel>
              <Input id="service-label" name="service-label" placeholder={f.t("accounts.labelPlaceholder")} value={label} onChange={(e) => setLabel(e.target.value)} autoCapitalize="none" className="max-sm:text-base" />
              <FieldDescription>{f.t("services.labelHint")}</FieldDescription>
            </Field>
            {v.mayAddForEveryone && (
              <Field>
                <FieldLabel>{f.t("accounts.for")}</FieldLabel>
                <Segmented
                  label={f.t("accounts.for")}
                  value={forWho}
                  onChange={setWho}
                  options={[
                    { value: "everyone", label: f.t("accounts.everyone") },
                    { value: "me", label: f.t("accounts.onlyMe") },
                  ]}
                />
              </Field>
            )}
          </>
        )}
        {error && <p className="text-base text-destructive sm:text-sm">{error}</p>}
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
            {f.t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy || picked === null}>
            {busy && <Spinner />}
            {f.t("accounts.makeLink")}
          </Button>
        </PageFooter>
      </form>
    </SubPage>
  )
}

/** Remove one account of a service (by its label): a page of its own with a ConfirmCard. */
export function RemoveServicePage({ name }: { name?: string }) {
  const f = useFormat()
  const l = useTool<List>("services.list")
  const { go, query } = useNav()
  const [busy, setBusy] = React.useState(false)
  const account = query.get("account") ?? ""
  if (l.error) return <Problem title={l.error.message} />
  if (!l.data) return null
  const s = l.data.services.find((x) => x.name === name)
  if (!s) return <SubPage back={BACK} title={f.t("page.services.remove")} className="mx-0"><Problem title={f.t("settings.noSuchPage")} /></SubPage>
  const label = s.accounts.find((a) => a.id === account)?.label
  const title = label ? `${s.title} · ${label}` : s.title
  return (
    <SubPage back={BACK} title={f.t("page.services.remove")} className="mx-0">
      <ConfirmCard
        title={f.t("services.removeTitle", { title })}
        description={f.t("services.removeHint")}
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
                  await call("services.remove", { name: s.name, account })
                  changed()
                  toast.success(f.t("services.removed", { title }))
                  go(BACK.to)
                } catch (e: any) {
                  toast.error(e.message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {f.t("services.remove")}
            </Button>
          </>
        }
      />
    </SubPage>
  )
}
