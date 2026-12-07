// Add key: a plugin's screen links a missing key to its own page in Settings, Accounts (/settings/accounts/key), where
// the key is typed, kept with every other account and usable by every plugin that names it. On that page the field
// posts straight to the vault: Accounts gives an owner or admin a one-time form address, and the key never passes
// through a tool, an agent or the chat, and is never shown back (only its last four, once). A member's press asks the
// admins instead. In a chat app whose view may not reach the site, the vault's own page opens through the chat app.
import * as React from "react"
import { Check, ExternalLink, KeyRound } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { call, changed, inChat } from "@/lib/api"
import { useNav } from "@/lib/router"
import * as bridge from "@/lib/bridge"
import { useFormat } from "@/lib/format"

/** Open a page outside the screen: in a chat app, through the chat app (its open-link request); else a new tab. */
export async function openLink(url: string) {
  if (inChat) {
    await bridge.openLink(new URL(url, window.location.href).href)
    return
  }
  window.open(url, "_blank", "noopener,noreferrer")
}

type Form = { id: string; title: string; form: string; host: string; hosts: string[]; from?: string; replaces?: boolean }
type Answer = Form | { waitingForApproval: true; title: string; message: string } | { asked: true; title: string; message: string }

export type KeyState = "idle" | "asking" | "open" | "saving" | "opened" | "saved" | "asked"

/** Where a key is added: its page in Settings, Accounts, with a way back to where the person was. */
export const keyPage = (account: string, from?: string) => `/settings/accounts/key?name=${encodeURIComponent(account)}${from ? `&from=${encodeURIComponent(from)}` : ""}`

/**
 * Add key on a plugin's screen: a button to the key's page in Settings, Accounts, which comes back here once saved.
 * account: the name the plugin's plugin.json gives it in "accounts" and "keys". The panel is kept for older screens.
 */
export function useAddKey({ account, replace, size, variant }: { account: string; onSaved?: (s: { title: string; ends?: string }) => void; replace?: boolean; size?: "sm" | "default"; variant?: "default" | "outline" }) {
  const f = useFormat()
  const nav = useNav()
  const from = nav.path + (nav.query.toString() ? `?${nav.query}` : "")
  const button = (
    <Button size={size} variant={variant} onClick={() => nav.go(keyPage(account, from))}>
      <KeyRound aria-hidden />
      {replace ? f.t("kit.key.replace") : f.t("kit.key.add")}
    </Button>
  )
  return { button, panel: null as React.ReactNode, state: "idle" as KeyState, open: async () => nav.go(keyPage(account, from)) }
}

/**
 * The key's field and Save, on its page in Settings, Accounts. account: its name in plugin.json's "accounts" and
 * "keys". onSaved: read again, or go back.
 */
export function useKeyForm({ account, onSaved, onCancel, replace, size, variant }: { account: string; onCancel?: () => void; onSaved?: (s: { title: string; ends?: string }) => void; replace?: boolean; size?: "sm" | "default"; variant?: "default" | "outline" }) {
  const f = useFormat()
  const [state, setState] = React.useState<KeyState>("idle")
  const [form, setForm] = React.useState<Form>()
  const [error, setError] = React.useState("")
  const [line, setLine] = React.useState("")
  const [trust, setTrust] = React.useState(false)
  const field = React.useRef<HTMLInputElement>(null)
  const saved = React.useRef(onSaved)
  saved.current = onSaved

  const start = async () => {
    setError("")
    setState("asking")
    try {
      const r = await call<Answer>("accounts.key", { name: account })
      if ("waitingForApproval" in r || "asked" in r) {
        setLine(f.t("kit.key.asked", { title: r.title }))
        setState("asked")
        return
      }
      setForm(r)
      setTrust(false)
      setState("open")
      requestAnimationFrame(() => field.current?.focus())
    } catch (e) {
      setError((e as Error).message)
      setState("idle")
    }
  }

  const done = (title: string, ends?: string) => {
    setLine(ends ? f.t("kit.key.savedEnds", { title, ends }) : f.t("kit.key.saved", { title }))
    setState("saved")
    setForm(undefined)
    changed()
    saved.current?.({ title, ...(ends ? { ends } : {}) })
  }

  const save = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!form) return
    const input = field.current
    const key = input?.value.trim() ?? ""
    if (!key) {
      setError(f.t("kit.key.paste"))
      return
    }
    setError("")
    setState("saving")
    // The web app posts to its own address (the vault's form behind it); a chat app's view to the site's.
    const to = inChat ? form.form : new URL(form.form).pathname
    const body = new URLSearchParams({ key, ...(trust ? { hosts: "yes" } : {}) })
    let res: Response
    try {
      res = await fetch(to, { method: "POST", headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" }, body, credentials: "omit", cache: "no-store" })
    } catch {
      // This chat app's view may not reach the site: the vault's own page, opened through the chat app.
      if (input) input.value = ""
      try {
        await openLink(form.form)
        setLine(f.t("kit.key.opened", { title: form.title }))
        setState("opened")
      } catch (e2) {
        setError((e2 as Error).message)
        setState("open")
      }
      return
    }
    const r = await res.json().catch(() => ({ ok: false, message: res.statusText }))
    if (!r.ok) {
      setError(r.message ?? res.statusText)
      // A form that ran out takes a new one.
      setState(res.status === 410 ? "idle" : "open")
      return
    }
    if (input) input.value = ""
    done(form.title, r.ends)
  }

  const cancel = () => {
    if (field.current) field.current.value = ""
    setForm(undefined)
    setError("")
    setState("idle")
    onCancel?.()
  }

  const busy = state === "asking"
  const button =
    state === "idle" || state === "asking" ? (
      <Button size={size} variant={variant} onClick={() => void start()} disabled={busy} aria-expanded={false}>
        {busy ? <Spinner /> : <KeyRound aria-hidden />}
        {replace ? f.t("kit.key.replace") : f.t("kit.key.add")}
      </Button>
    ) : state === "asked" ? (
      <Button size={size} variant="outline" disabled>
        <Check aria-hidden />
        {f.t("kit.key.askedDone")}
      </Button>
    ) : null

  const others = form ? form.hosts.filter((h) => h !== form.host) : []
  const panel =
    state === "open" || state === "saving" ? (
      <form onSubmit={(e) => void save(e)} className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground shadow-xs" autoComplete="off">
        <Field>
          <FieldLabel htmlFor={`key-${account}`}>{f.t("kit.key.field", { title: form!.title })}</FieldLabel>
          <Input
            ref={field}
            id={`key-${account}`}
            name="key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            data-1p-ignore
            data-lpignore="true"
            aria-invalid={error ? true : undefined}
            disabled={state === "saving"}
          />
          <FieldDescription>
            {f.t("kit.key.hint", { hosts: form!.hosts.join(", ") })}
            {form!.from && (
              <>
                {" "}
                <a href={form!.from} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-4">
                  {f.t("kit.key.get")}
                  <ExternalLink aria-hidden className="size-3.5" />
                </a>
              </>
            )}
          </FieldDescription>
          {error && <FieldError>{error}</FieldError>}
        </Field>
        {others.length > 0 && (
          <label className="flex items-start gap-2 text-base sm:text-sm">
            <Checkbox checked={trust} onCheckedChange={(v) => setTrust(!!v)} />
            <span>{f.t("kit.key.trust", { hosts: others.join(", ") })}</span>
          </label>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="ghost" onClick={cancel} disabled={state === "saving"}>
            {f.t("kit.key.cancel")}
          </Button>
          <Button type="submit" disabled={state === "saving" || (others.length > 0 && !trust)}>
            {state === "saving" && <Spinner />}
            {f.t("kit.key.save")}
          </Button>
        </div>
      </form>
    ) : state === "opened" ? (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 text-base text-card-foreground sm:text-sm">
        <span className="min-w-0 flex-1">{line}</span>
        <Button size="sm" onClick={() => (setState("idle"), changed(), saved.current?.({ title: form?.title ?? "" }))}>
          {f.t("kit.key.check")}
        </Button>
      </div>
    ) : state === "saved" || state === "asked" ? (
      <p role="status" className={cn("flex items-center gap-2 text-base sm:text-sm", state === "saved" ? "text-foreground" : "text-muted-foreground")}>
        {state === "saved" && <Check aria-hidden className="size-4 text-emerald-600 dark:text-emerald-400" />}
        {line}
      </p>
    ) : error ? (
      <p role="alert" className="text-base text-destructive sm:text-sm">
        {error}
      </p>
    ) : null

  return { button, panel, state, open: start }
}

/** Add key in one place: the button to the key's page in Settings, Accounts. */
export function AddKey(props: { account: string; onSaved?: (s: { title: string; ends?: string }) => void; replace?: boolean; size?: "sm" | "default"; variant?: "default" | "outline"; className?: string }) {
  const k = useAddKey(props)
  return <div className={cn("flex flex-col gap-3", props.className)}>{k.button}</div>
}

