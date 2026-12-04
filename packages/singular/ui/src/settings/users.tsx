// Settings, Users: the people the business serves (with an account on its Site), for the team. The list with search,
// one user's page (account, groups, consents, a copy of their data, block, erase), and Users' own settings. One
// user is a page of its own (/settings/users/user/<id>), erasing one a ConfirmCard on its own page: no pop-ups.
import * as React from "react"
import { ChevronRight, Download } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ConfirmCard, PageFooter, SubPage } from "@/components/ui/page"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Spinner } from "@/components/ui/spinner"
import { call, changed } from "@/lib/api"
import { format, useFormat, roleName } from "@/lib/format"
import { useTool } from "@/lib/hooks"
import { Link, useNav } from "@/lib/router"
import { ago } from "@/lib/time"
import { useFrame } from "@/frame/data"
import { Problem } from "@/screen"
import { Block, Facts } from "./parts"

type User = { id: string; name: string | null; email: string; state: string; language: string; made: string; lastSeen: string | null }
type List = { word: { one: string; many: string }; total: number; users: User[] }
type One = User & { consents: { what: string; version: string; how: string; at: string; withdrawn_at: string | null }[]; groups: { id: string; name: string; role: string }[]; passkeys: number; requests: { kind: string; state: string; due_at: string }[] }
type Settings = { signUp: "anyone" | "invited" | "nobody"; passwords: boolean; word: { one: string; many: string }; removeUnseenMonths: number | null; terms?: string; termsVersion?: string }

const BACK_TO = "/settings/users"
const back = () => ({ to: BACK_TO, label: format().t("section.users") })
const STATES: Record<string, string> = { active: "users.stateActive", invited: "users.stateInvited", blocked: "users.stateBlocked", erasing: "users.stateErasing" }
const state = (s: string) => (STATES[s] ? format().t(STATES[s]) : s)
const SIGN_UP: Record<Settings["signUp"], string> = { anyone: "users.signUpAnyone", invited: "users.signUpInvited", nobody: "users.signUpNobody" }

async function runTool(tool: string, input: unknown, said: (r: any) => string) {
  try {
    const r = await call(tool, input)
    toast.success(said(r))
    changed()
    return r ?? true
  } catch (e: any) {
    toast.error(e.message)
    return undefined
  }
}

export function Users() {
  const [search, setSearch] = React.useState("")
  const [query, setQuery] = React.useState("")
  React.useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 250)
    return () => clearTimeout(t)
  }, [search])
  const l = useTool<List>("users.list", query ? { search: query } : {})
  const f = useFormat()
  const v = l.data
  return (
    <>
      <Block title={v?.word.many ?? f.t("section.users")} hint={f.t("users.hint")}>
        <Input type="search" aria-label={f.t("users.search")} placeholder={f.t("users.search")} value={search} onChange={(e) => setSearch(e.target.value)} className="max-w-sm max-sm:text-base" />
        {l.error && <p className="text-base text-destructive sm:text-sm">{l.error.message}</p>}
        {v && (v.users.length ? (
          <ul className="divide-y divide-foreground/5">
            {v.users.map((u) => (
              <li key={u.id}>
                <Link to={`/settings/users/user/${encodeURIComponent(u.id)}`} className="flex items-center gap-3 rounded-md py-3 outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/50">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-base font-medium sm:text-sm">{u.name || u.email}</span>
                    <span className="truncate text-sm text-muted-foreground">{u.name ? `${u.email} · ` : ""}{u.lastSeen ? f.t("users.seen", { when: ago(u.lastSeen) }) : f.t("users.neverSeen")}</span>
                  </span>
                  {u.state !== "active" && <Badge variant={u.state === "blocked" ? "destructive" : "secondary"}>{state(u.state)}</Badge>}
                  <ChevronRight className="size-4 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{query ? f.t("users.noMatch", { query }) : f.t("users.none", { many: v.word.many.toLowerCase() })}</p>
        ))}
        {v && v.total > v.users.length && <p className="text-sm text-muted-foreground">{f.t("users.newest", { shown: v.users.length, total: v.total })}</p>}
      </Block>
      <UsersSettings />
    </>
  )
}

function UsersSettings() {
  const { frame } = useFrame()
  const admin = frame.me.role === "Owner" || frame.me.role === "Admin"
  const s = useTool<Settings>("users.settings")
  const f = useFormat()
  const [one, setOne] = React.useState("")
  const [many, setMany] = React.useState("")
  React.useEffect(() => {
    if (s.data) {
      setOne(s.data.word.one)
      setMany(s.data.word.many)
    }
  }, [s.data])
  const v = s.data
  if (!v) return null
  const set = (input: Partial<Settings>) => runTool("users.set", input, () => f.t("users.saved"))
  return (
    <Block title={f.t("users.settings")} hint={admin ? f.t("users.settingsHint") : f.t("users.settingsHintOthers")}>
      <Field>
        <FieldLabel htmlFor="users-sign-up">{f.t("users.signUp")}</FieldLabel>
        <Select items={Object.entries(SIGN_UP).map(([value, label]) => ({ value, label: f.t(label) }))} value={v.signUp} onValueChange={(x) => void set({ signUp: String(x) as Settings["signUp"] })} disabled={!admin}>
          <SelectTrigger id="users-sign-up" aria-label={f.t("users.signUp")} className="w-full sm:w-72">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(SIGN_UP).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {f.t(label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field orientation="horizontal">
        <Switch id="users-passwords" checked={v.passwords} disabled={!admin} onCheckedChange={(x) => void set({ passwords: x === true })} />
        <div className="flex flex-col gap-1">
          <FieldLabel htmlFor="users-passwords">{f.t("users.passwords")}</FieldLabel>
          <FieldDescription>{f.t("users.passwordsHint")}</FieldDescription>
        </div>
      </Field>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          void set({ word: { one: one.trim(), many: many.trim() } })
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2 sm:max-w-md">
          <Field>
            <FieldLabel htmlFor="users-word-one">{f.t("users.wordOne")}</FieldLabel>
            <Input id="users-word-one" value={one} onChange={(e) => setOne(e.target.value)} maxLength={30} disabled={!admin} className="max-sm:text-base" />
          </Field>
          <Field>
            <FieldLabel htmlFor="users-word-many">{f.t("users.wordMany")}</FieldLabel>
            <Input id="users-word-many" value={many} onChange={(e) => setMany(e.target.value)} maxLength={30} disabled={!admin} className="max-sm:text-base" />
          </Field>
        </div>
        {admin && (
          <div>
            <Button type="submit" variant="outline" size="sm" disabled={!one.trim() || !many.trim() || (one === v.word.one && many === v.word.many)}>
              {f.t("users.saveWords")}
            </Button>
          </div>
        )}
      </form>
    </Block>
  )
}

/** The pages of their own under Users: user/<id>, erase/<id>. */
export function UsersPage({ page, id }: { page: string; id?: string }) {
  const u = useTool<One>(id ? "users.get" : null, { user: id })
  const f = useFormat()
  if (!id) return <Problem title={f.t("users.noPage")} />
  if (u.error) return <Problem title={u.error.message} />
  if (!u.data) return null
  if (page === "user") return <UserPage u={u.data} />
  if (page === "erase") return <ErasePage u={u.data} />
  return <Problem title={f.t("users.noPage")} />
}

function UserPage({ u }: { u: One }) {
  const { frame } = useFrame()
  const { go } = useNav()
  const admin = frame.me.role === "Owner" || frame.me.role === "Admin"
  const f = useFormat()
  const [busy, setBusy] = React.useState(false)
  const download = async () => {
    setBusy(true)
    try {
      const data = await call("users.export", { user: u.id })
      const a = document.createElement("a")
      a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }))
      a.download = `${u.email.replace(/[^\w.-]+/g, "_")}-data.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <SubPage back={back()} title={u.name || u.email} description={u.name ? u.email : undefined} className="mx-0">
      <Block title={f.t("users.account")}>
        <Facts
          rows={[
            [f.t("users.state"), state(u.state)],
            [f.t("users.signedUp"), ago(u.made)],
            [f.t("users.lastSeen"), u.lastSeen ? ago(u.lastSeen) : f.t("users.never")],
            [f.t("users.language"), u.language],
            [f.t("users.passkeys"), String(u.passkeys)],
          ]}
        />
      </Block>
      <Block title={f.t("users.groups")}>{u.groups.length ? <p className="text-sm">{u.groups.map((g) => `${g.name} (${roleName(f, g.role)})`).join(", ")}</p> : <p className="text-sm text-muted-foreground">{f.t("users.noGroup")}</p>}</Block>
      <Block title={f.t("users.consents")}>
        {u.consents.length ? (
          <ul className="grid gap-1 text-sm">
            {u.consents.map((c, i) => (
              <li key={i}>
                {f.t("users.consent", { what: c.what, version: c.version, how: c.how, at: ago(c.at), withdrawn: c.withdrawn_at ? "yes" : "no", back: c.withdrawn_at ? ago(c.withdrawn_at) : "" })}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{f.t("users.noConsents")}</p>
        )}
      </Block>
      <Block title={f.t("users.theirData")} hint={f.t("users.theirDataHint")}>
        <div>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void download()}>
            {busy ? <Spinner /> : <Download />}
            {f.t("users.download")}
          </Button>
        </div>
      </Block>
      {admin && (
        <PageFooter>
          {u.state === "blocked" ? (
            <Button variant="outline" onClick={() => void runTool("users.unblock", { user: u.id }, () => f.t("users.unblocked"))}>
              {f.t("users.unblock")}
            </Button>
          ) : (
            <Button variant="outline" onClick={() => void runTool("users.block", { user: u.id }, () => f.t("users.blocked"))}>
              {f.t("users.block")}
            </Button>
          )}
          <Button variant="destructive" onClick={() => go(`/settings/users/erase/${encodeURIComponent(u.id)}`)}>
            {f.t("users.eraseMore")}
          </Button>
        </PageFooter>
      )}
    </SubPage>
  )
}

function ErasePage({ u }: { u: One }) {
  const { go } = useNav()
  const f = useFormat()
  const [busy, setBusy] = React.useState(false)
  const up = { to: `/settings/users/user/${encodeURIComponent(u.id)}`, label: u.name || u.email }
  return (
    <SubPage back={up} title={f.t("users.eraseName", { name: u.name || u.email })} description={u.email} className="mx-0">
      <ConfirmCard
        title={f.t("users.eraseTitle", { name: u.name || u.email })}
        description={f.t("users.eraseHint")}
        action={
          <>
            <Button variant="outline" onClick={() => go(up.to)}>
              {f.t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                const r = await runTool("users.erase", { user: u.id }, (x) => f.t("users.willErase", { name: x.user }))
                setBusy(false)
                if (r) go(BACK_TO)
              }}
            >
              {busy && <Spinner />}
              {f.t("users.erase")}
            </Button>
          </>
        }
      />
    </SubPage>
  )
}
