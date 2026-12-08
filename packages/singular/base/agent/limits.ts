// A pass's limits: which services it reaches, which login each service's account uses (a lock: the agent cannot
// pick another), and which services it only views. Set when a pass is made and changed later on the same pass
// (tools.agent.limit_pass); kept on the link (links.limits). The same shape and checks serve any place a person
// narrows what an agent reaches, such as an agent app's sign-in page.
import { Refusal } from "../../src/types.ts"

export type Limits = {
  /**
   * Only these services, by key: a plugin's name ("notes", "skills") or an added service as "services.<name>"
   * ("services.gmail"). Left out: every service the person reaches.
   */
  services?: string[]
  /** Per account (by its name: "gmail", "google"), the one login its calls use, by the login's id. A lock. */
  logins?: Record<string, string>
  /** Services this pass only views (their View tools). */
  viewOnly?: string[]
}

/** Every pass reaches these, whatever it is limited to: reading skills, sending feedback, its own call history, who the person is. */
export const ALWAYS = ["agent.skills", "agent.feedback", "agent.calls", "members.me"]

/** The Services plugin's own tools (list, add, refresh, …): a service's tools are services.<service>_<tool>. */
const SERVICE_TOOL = /^services\.([a-z0-9]+)_/

/** The service a tool belongs to: its plugin, or "services.<name>" for an added service's tool. */
export function serviceOf(tool: string): string {
  const m = SERVICE_TOOL.exec(tool)
  return m ? `services.${m[1]}` : tool.split(".")[0]!
}

/** Why limits refuse this tool, or undefined when they let it run. `what` names the pass for the agent. */
export function limitRefusal(l: Limits, tool: string, does: string, what = "This pass"): Refusal | undefined {
  if (ALWAYS.includes(tool)) return undefined
  const key = serviceOf(tool)
  if (l.services && !l.services.includes(key)) return new Refusal("not_allowed", `${what} reaches only ${list(l.services)}, not ${key}.`)
  if (l.viewOnly?.includes(key) && does !== "View") return new Refusal("not_allowed", `${what} only views ${key}: ${tool} ${does.toLowerCase()}s.`)
  return undefined
}

/** Whether limits let a plugin's screens, events and skills show. */
export const limitsShow = (l: Limits | undefined, plugin: string) => !l?.services || l.services.includes(plugin)

/** A pass with no limits at all reaches everything its person reaches. */
export const isWide = (l: Limits | undefined | null) => !l || (!l.services && !Object.keys(l.logins ?? {}).length && !l.viewOnly?.length)

/** What the person may pick for a pass: each service with the accounts it uses, and each account's logins they hold. */
export type Choice = {
  key: string
  title: string
  /** "service" (added at runtime), "plugin" (the business's own) or "singular" (a part of Singular itself: Members, Accounts, …). */
  kind: "service" | "plugin" | "singular"
  /** Whether it has tools that change something (else view only is all it does anyway). */
  changes: boolean
  accounts: { name: string; title: string; logins: { id: string; label: string; title: string; whose: "yours" | "everyone"; state: string }[] }[]
}

/**
 * Limits as given (a tool's input), checked against what the person may pick: every service is one of theirs, every
 * login one they hold for an account that a picked service uses. Answers the limits to keep, or null for none.
 */
export function limitsFrom(input: unknown, choices: Choice[]): Limits | null {
  if (input === null || input === undefined) return null
  if (typeof input !== "object" || Array.isArray(input)) throw new Refusal("bad_input", "limits is { services, logins, viewOnly }, or null for none.")
  const i = input as Record<string, unknown>
  for (const k of Object.keys(i)) if (!["services", "logins", "viewOnly"].includes(k)) throw new Refusal("bad_input", `limits has no "${k}": it takes services, logins and viewOnly.`)
  const keys = new Map(choices.map((c) => [c.key, c]))
  const strings = (v: unknown, field: string) => {
    if (v === undefined || v === null) return undefined
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Refusal("bad_input", `limits.${field} is a list of services, like ["services.gmail", "notes"].`)
    const out = [...new Set(v.map((x) => String(x).trim()).filter(Boolean))]
    const unknown = out.filter((x) => !keys.has(x))
    if (unknown.length) throw new Refusal("bad_input", `limits.${field} names ${list(unknown)}, which you cannot pick. You can pick: ${list([...keys.keys()])}.`, { choices: [...keys.keys()] })
    return out
  }
  const services = strings(i.services, "services")
  const viewOnly = strings(i.viewOnly, "viewOnly")
  if (services && viewOnly) {
    const out = viewOnly.filter((v) => !services.includes(v))
    if (out.length) throw new Refusal("bad_input", `limits.viewOnly names ${list(out)}, which limits.services leaves out.`)
  }
  let logins: Record<string, string> | undefined
  if (i.logins !== undefined && i.logins !== null) {
    if (typeof i.logins !== "object" || Array.isArray(i.logins)) throw new Refusal("bad_input", 'limits.logins is { account: login }, like { "gmail": "work" } (a label or a login\'s id).')
    logins = {}
    const reached = choices.filter((c) => !services || services.includes(c.key))
    for (const [name, v] of Object.entries(i.logins as Record<string, unknown>)) {
      if (v === null || v === undefined || v === "") continue
      if (typeof v !== "string") throw new Refusal("bad_input", `limits.logins.${name} is a login: its label or its id.`)
      const acct = reached.flatMap((c) => c.accounts).find((a) => a.name === name)
      if (!acct) throw new Refusal("bad_input", `No service this pass reaches uses an account "${name}".`)
      const byId = acct.logins.find((x) => x.id === v)
      const byLabel = acct.logins.filter((x) => x.label === v)
      if (!byId && byLabel.length > 1) throw new Refusal("bad_input", `Both your own and everyone's ${name} login are labelled "${v}": give the login's id.`, { logins: byLabel.map((x) => ({ id: x.id, whose: x.whose })) })
      const hit = byId ?? byLabel[0]
      if (!hit) throw new Refusal("bad_input", `There is no ${name} login "${v}" you hold. There are: ${list(acct.logins.map((x) => x.label || "(no label)"))}.`, { logins: acct.logins.map((x) => ({ id: x.id, label: x.label, whose: x.whose })) })
      logins[name] = hit.id
    }
  }
  const l: Limits = { ...(services ? { services } : {}), ...(logins && Object.keys(logins).length ? { logins } : {}), ...(viewOnly?.length ? { viewOnly } : {}) }
  return isWide(l) ? null : l
}

/** In a few words, what the limits leave: for a pass's line in Settings and its description. */
export function describeLimits(l: Limits, choices?: Choice[]): string[] {
  const titleOf = (k: string) => choices?.find((c) => c.key === k)?.title ?? k
  const loginOf = (name: string, id: string) => {
    const x = choices?.flatMap((c) => c.accounts).find((a) => a.name === name)?.logins.find((y) => y.id === id)
    return x ? `${x.title}${x.label ? ` "${x.label}"` : ""}` : name
  }
  return [
    ...(l.services ? [l.services.length ? `only ${l.services.map(titleOf).join(", ")}` : "no services"] : []),
    ...(l.viewOnly?.length ? [`view only: ${l.viewOnly.map(titleOf).join(", ")}`] : []),
    ...Object.entries(l.logins ?? {}).map(([name, id]) => `only the login ${loginOf(name, id)}`),
  ]
}

const list = (xs: string[]) => (xs.length ? xs.join(", ") : "nothing")
