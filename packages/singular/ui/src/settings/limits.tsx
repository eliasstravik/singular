// A pass's limits, picked on its page: only some services, one locked login per account, view only per service.
// The same as tools.agent.pass_choices and the limits that make_pass, make_link and limit_pass take.
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useFormat } from "@/lib/format"

export type Choice = {
  key: string
  title: string
  kind: "service" | "plugin" | "singular"
  changes: boolean
  accounts: { name: string; title: string; logins: { id: string; label: string; title: string; whose: "yours" | "everyone"; state: string }[] }[]
}
export type Limits = { services?: string[]; logins?: Record<string, string>; viewOnly?: string[] }
/** What the page holds while the person picks. */
export type Picks = { only: boolean; services: string[]; logins: Record<string, string>; viewOnly: string[] }

const ANY = "_any"

export const picksOf = (l: Limits | null | undefined): Picks => ({ only: !!l?.services, services: l?.services ?? [], logins: { ...(l?.logins ?? {}) }, viewOnly: l?.viewOnly ?? [] })

/** The limits to send: null when it reaches everything. Locks and view only are kept only for the services picked. */
export function limitsOf(p: Picks, choices: Choice[]): Limits | null {
  if (!p.only) return null
  const picked = choices.filter((c) => p.services.includes(c.key))
  const names = new Set(picked.flatMap((c) => c.accounts.map((a) => a.name)))
  const logins = Object.fromEntries(Object.entries(p.logins).filter(([k, v]) => names.has(k) && v))
  const viewOnly = p.viewOnly.filter((k) => p.services.includes(k))
  return { services: picked.map((c) => c.key), ...(Object.keys(logins).length ? { logins } : {}), ...(viewOnly.length ? { viewOnly } : {}) }
}

export function LimitsPicker({ choices, value, onChange, id }: { choices: Choice[]; value: Picks; onChange: (p: Picks) => void; id: string }) {
  const f = useFormat()
  const set = (p: Partial<Picks>) => onChange({ ...value, ...p })
  const toggle = (list: string[], key: string, on: boolean) => (on ? [...new Set([...list, key])] : list.filter((x) => x !== key))
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Field orientation="horizontal">
        <Switch id={`${id}-only`} checked={value.only} onCheckedChange={(x) => set({ only: x === true })} />
        <div className="flex flex-col gap-1">
          <FieldLabel htmlFor={`${id}-only`}>{f.t("agents.limitOnly")}</FieldLabel>
          <FieldDescription>{f.t(value.only ? "agents.limitOnlyHint" : "agents.limitAllHint")}</FieldDescription>
        </div>
      </Field>
      {value.only &&
        (choices.length ? (
          <ul className="flex flex-col divide-y rounded-lg border">
            {choices.map((c) => {
              const on = value.services.includes(c.key)
              const accounts = c.accounts.filter((a) => a.logins.length)
              return (
                <li key={c.key} className="flex flex-col gap-3 p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox checked={on} onCheckedChange={(x) => set({ services: toggle(value.services, c.key, x === true) })} />
                    {c.title}
                    <span className="font-normal text-muted-foreground">{f.t(c.kind === "service" ? "agents.kindService" : c.kind === "plugin" ? "agents.kindPlugin" : "agents.kindSingular")}</span>
                  </label>
                  {on && (c.changes || accounts.length > 0) && (
                    <div className="flex flex-col gap-3 ps-6">
                      {c.changes && (
                        <label className="flex items-center gap-2 text-sm">
                          <Checkbox checked={value.viewOnly.includes(c.key)} onCheckedChange={(x) => set({ viewOnly: toggle(value.viewOnly, c.key, x === true) })} />
                          {f.t("agents.viewOnly")}
                        </label>
                      )}
                      {accounts.map((a) => {
                        const items = [{ value: ANY, label: f.t("agents.loginAny") }, ...a.logins.map((l) => ({ value: l.id, label: f.t(l.whose === "yours" ? "agents.loginYours" : "agents.loginEveryone", { title: l.title, label: l.label || f.t("agents.noLabel") }) }))]
                        const fid = `${id}-${c.key}-${a.name}`.replace(/[^A-Za-z0-9_-]/g, "-")
                        return (
                          <Field key={a.name}>
                            <FieldLabel htmlFor={fid}>{f.t("agents.loginFor", { account: a.title })}</FieldLabel>
                            <Select items={items} value={value.logins[a.name] ?? ANY} onValueChange={(x) => set({ logins: { ...value.logins, [a.name]: String(x) === ANY ? "" : String(x) } })}>
                              <SelectTrigger id={fid} className="w-full sm:w-80">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {items.map((i) => (
                                  <SelectItem key={i.value} value={i.value}>
                                    {i.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </Field>
                        )
                      })}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="text-base text-muted-foreground sm:text-sm">{f.t("agents.limitNothing")}</p>
        ))}
    </div>
  )
}
