// Settings, Accounts: stored sign-ins to outside services, kept in the vault. Owners and admins see all of them (a
// member's own only that it exists) and add them for everyone; a member sees and adds their own. Adding one, or
// signing in again, makes a link the person opens in the browser: the key is typed on the vault's own page. Add
// account is a page of its own (/settings/accounts/add); a sign-in link shows on the page, never in a pop-up. A pasted key
// a plugin names (plugin.json's keys) has its own page, /settings/accounts/key?name=…: its field and Save, straight to
// the vault, where every plugin's Add key leads.
import * as React from "react"
import { ExternalLink } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { PageFooter, SubPage } from "@/components/ui/page"
import { Spinner } from "@/components/ui/spinner"
import { Input } from "@/components/ui/input"
import { call, changed } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { useNav } from "@/lib/router"
import { Segmented } from "@/components/ui/tabs"
import { useFormat } from "@/lib/format"
import { Block, CopyRow } from "./parts"
import { keyPage, useKeyForm } from "@/components/add-key"

type Account = { id: string; title: string; label?: string; line: string; state: "waiting" | "connected" | "again"; why?: string; maySignIn: boolean; mayRemove: boolean; key?: string }
type Missing = { name: string; title: string; usedBy: string[] }
type List = { accounts: Account[]; missing?: Missing[]; mayAddForEveryone: boolean; minutes: number }
type Made = { title: string; link: string; endsAt: string }

export function Accounts() {
  const f = useFormat()
  const l = useTool<List>("accounts.list")
  const nav = useNav()
  const [made, setMade] = React.useState<Made | null>(null)
  const asked = nav.query.get("again")

  const again = React.useCallback(async (a: { id: string; title: string }) => {
    try {
      const r = await call("accounts.again", { id: a.id })
      setMade({ title: a.title, link: r.link, endsAt: r.endsAt })
    } catch (e: any) {
      toast.error(e.message)
    }
  }, [])

  // Opened with ?again=<id> (a link to sign an account in again): the link for that account, at once.
  const opened = React.useRef<string | null>(null)
  React.useEffect(() => {
    const a = asked && l.data?.accounts.find((x) => x.id === asked)
    if (a && a.maySignIn && opened.current !== asked) {
      opened.current = asked
      if (a.state !== "connected") void again(a)
    }
  }, [asked, l.data, again])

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
  return (
    <Block
      title={f.t("section.accounts")}
      hint={v.mayAddForEveryone ? f.t("accounts.hintAdmin") : f.t("accounts.hintMember")}
    >
      {made && <SignInLink made={made} minutes={v.minutes} onDone={() => (setMade(null), l.reload())} />}
      {(v.missing?.length ?? 0) > 0 && (
        <ul className="divide-y divide-foreground/5" aria-label={f.t("accounts.missing")}>
          {v.missing!.map((m) => (
            <li key={m.name} className="flex items-center gap-3 py-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-base font-medium sm:text-sm">{m.title}</span>
                <span className="text-base text-pretty text-muted-foreground sm:text-sm">{f.t("accounts.missingLine", { plugins: m.usedBy.join(", ") })}</span>
              </span>
              <Button size="sm" onClick={() => nav.go(keyPage(m.name))}>
                {f.t("kit.key.add")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {v.accounts.length > 0 ? (
        <ul className="divide-y divide-foreground/5">
          {v.accounts.map((a) => (
            <li key={a.id} className="flex items-center gap-3 py-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-base font-medium sm:text-sm">
                  {a.title}
                  {a.label && !a.title.toLowerCase().includes(a.label) ? ` · ${a.label}` : ""}
                </span>
                <span className="text-base text-pretty text-muted-foreground sm:text-sm">{a.line}</span>
              </span>
              {a.state === "connected" ? (
                <Badge variant="outline">{f.t("accounts.connected")}</Badge>
              ) : a.key ? (
                <Button size="sm" variant="outline" onClick={() => nav.go(keyPage(a.key!))}>
                  {f.t("kit.key.add")}
                </Button>
              ) : a.maySignIn ? (
                <Button size="sm" variant="outline" onClick={() => void again(a)}>
                  {a.state === "waiting" ? f.t("accounts.signIn") : f.t("accounts.signInAgain")}
                </Button>
              ) : (
                <Badge variant="outline">{a.state === "waiting" ? f.t("accounts.notSignedIn") : f.t("accounts.needsSignIn")}</Badge>
              )}
            </li>
          ))}
        </ul>
      ) : v.missing?.length ? null : (
        <p className="text-base text-muted-foreground sm:text-sm">{v.mayAddForEveryone ? f.t("accounts.none") : f.t("accounts.noneOwn")}</p>
      )}
      <div>
        <Button size="sm" variant="outline" onClick={() => nav.go("/settings/accounts/add")}>
          {f.t("accounts.add")}
        </Button>
      </div>
    </Block>
  )
}

const KINDS = [
  { value: "key", label: "accounts.kindKey" },
  { value: "server", label: "accounts.kindServer" },
  { value: "app", label: "accounts.kindApp" },
]
const KIND_HINT: Record<string, string> = {
  key: "accounts.kindKeyHint",
  server: "accounts.kindServerHint",
  app: "accounts.kindAppHint",
}

/** Add account: a page of its own. Make the link, then open it in the browser from the same page. */
export function AddAccountPage() {
  const f = useFormat()
  const l = useTool<List>("accounts.list")
  const { go } = useNav()
  const [title, setTitle] = React.useState("")
  const [address, setAddress] = React.useState("")
  const [label, setLabel] = React.useState("")
  const [kind, setKind] = React.useState("key")
  const [who, setWho] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [made, setMade] = React.useState<Made | null>(null)
  const BACK = { to: "/settings/accounts", label: f.t("section.accounts") }
  if (l.error) return <p className="text-base text-destructive sm:text-sm">{l.error.message}</p>
  const v = l.data
  if (!v) return null
  const forEveryone = v.mayAddForEveryone
  const forWho = who ?? (forEveryone ? "everyone" : "me")
  if (made)
    return (
      <SubPage back={BACK} title={f.t("accounts.signInTo", { title: made.title })} className="mx-0">
        <SignInLink made={made} minutes={v.minutes} onDone={() => go(BACK.to)} />
      </SubPage>
    )
  return (
    <SubPage back={BACK} title={f.t("accounts.addTitle")} description={f.t("accounts.addHint")} className="mx-0">
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          try {
            const r = await call("accounts.add", { title, ...(label.trim() ? { label } : {}), address: /^https?:\/\//.test(address) ? address : `https://${address}`, kind, for: forWho })
            changed()
            setMade({ title: r.title, link: r.link, endsAt: r.endsAt })
          } catch (err: any) {
            setError(err.message)
          } finally {
            setBusy(false)
          }
        }}
      >
        <Field>
          <FieldLabel htmlFor="account-title">{f.t("accounts.name")}</FieldLabel>
          <Input id="account-title" name="account-title" placeholder={f.t("accounts.namePlaceholder")} value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus className="max-sm:text-base" />
        </Field>
        <Field>
          <FieldLabel htmlFor="account-label">{f.t("accounts.label")}</FieldLabel>
          <Input id="account-label" name="account-label" placeholder={f.t("accounts.labelPlaceholder")} value={label} onChange={(e) => setLabel(e.target.value)} autoCapitalize="none" className="max-sm:text-base" />
          <FieldDescription>{f.t("accounts.labelHint")}</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="account-address">{f.t("accounts.address")}</FieldLabel>
          <Input id="account-address" name="account-address" placeholder={f.t("accounts.addressPlaceholder")} value={address} onChange={(e) => setAddress(e.target.value)} required autoCapitalize="none" autoCorrect="off" spellCheck={false} className="max-sm:text-base" />
        </Field>
        <Field>
          <FieldLabel>{f.t("accounts.how")}</FieldLabel>
          <Segmented label={f.t("accounts.how")} value={kind} onChange={setKind} options={KINDS.map((k) => ({ value: k.value, label: f.t(k.label) }))} />
          <FieldDescription>{KIND_HINT[kind] ? f.t(KIND_HINT[kind]) : null}</FieldDescription>
        </Field>
        {forEveryone && (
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
        {error && <p className="text-base text-destructive sm:text-sm">{error}</p>}
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
            {f.t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <Spinner />}
            {f.t("accounts.makeLink")}
          </Button>
        </PageFooter>
      </form>
    </SubPage>
  )
}

/** A pasted key's own page: its field and Save, straight to the vault; then back to where the person came from. */
export function AddKeyPage() {
  const f = useFormat()
  const l = useTool<List>("accounts.list")
  const { query, go } = useNav()
  const name = query.get("name") ?? ""
  const from = query.get("from")
  const back = from && from.startsWith("/") && !from.startsWith("//") ? { to: from, label: f.t("common.back") } : { to: "/settings/accounts", label: f.t("section.accounts") }
  const k = useKeyForm({ account: name, onCancel: () => go(back.to) })
  const started = React.useRef(false)
  React.useEffect(() => {
    if (name && !started.current) {
      started.current = true
      void k.open()
    }
  }, [name])
  const title = l.data?.missing?.find((m) => m.name === name)?.title ?? l.data?.accounts.find((a) => a.key === name)?.title ?? name
  return (
    <SubPage back={back} title={f.t("accounts.keyTitle", { title })} className="mx-0">
      <div className="flex min-w-0 flex-col gap-4">
        {k.panel}
        {k.state === "idle" && k.button}
        {k.state === "saved" && (
          <div>
            <Button onClick={() => go(back.to)}>{f.t("accounts.done")}</Button>
          </div>
        )}
      </div>
    </SubPage>
  )
}

/** A sign-in link, on the page: open it in the browser, or copy it. */
function SignInLink({ made, minutes, onDone }: { made: Made; minutes: number; onDone: () => void }) {
  const f = useFormat()
  return (
    <Card className="gap-4" data-slot="sign-in-link">
      <CardHeader>
        <CardTitle>{f.t("accounts.signInTo", { title: made.title })}</CardTitle>
        <CardDescription>{f.t("accounts.linkHint", { minutes })}</CardDescription>
      </CardHeader>
      <CardContent>
        <CopyRow value={made.link} label={f.t("accounts.linkCopied")} />
      </CardContent>
      <CardFooter className="flex-col-reverse gap-2 border-t sm:flex-row sm:justify-end">
        <Button variant="outline" onClick={onDone}>
          {f.t("accounts.done")}
        </Button>
        <Button render={<a href={made.link} target="_blank" rel="noopener noreferrer" />}>
          <ExternalLink />
          {f.t("accounts.openLink")}
        </Button>
      </CardFooter>
    </Card>
  )
}
