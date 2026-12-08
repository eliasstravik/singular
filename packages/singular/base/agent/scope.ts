import { Refusal } from "../../src/types.ts"
import { type Choice, describeLimits, type Limits, limitRefusal, limitsShow } from "./limits.ts"

export type Scope = {
  /** Reference to the current credential for outstanding work. Never the bearer secret. */
  grant?: { id: string; key?: boolean; user?: boolean }
  asPerson?: boolean
  /** The link's id; none for `singular mcp` on the machine itself. */
  id?: string
  /** A link made ahead of time has a name ("Office VM"). */
  name?: string
  /** Only these plugins' tools and screens. */
  plugins?: string[]
  /** Only tools that view. */
  readOnly?: boolean
  /** Only these tools, by their full name. */
  tools?: string[]
  /** Which labelled account of a kind its calls use: { google: "work" }. A default: a call may pick another. */
  runsAs?: Record<string, string>
  /** A pass's limits (limits.ts): its services, its locked logins, what it only views. */
  limits?: Limits
  /** A connector's own opening words for the agent (its client.json "words"). */
  words?: string
}

/** The person's own whole reach: the machine's own `singular mcp`. */
export const WHOLE: Scope = { asPerson: true }

/** Never through an agent: the person's own browser. */
const ADMIN_PLUGINS = ["members", "accounts", "hosting"]
const PERSONAL = ["members.me", "members.rename", "members.sign_out_everywhere"]
/** Groups and sharing through an agent: each change runs at once, as the person, within their role. */
const SHARING = ["members.groups", "members.group_make", "members.group_add", "members.group_remove", "members.group_rename", "members.group_delete", "members.share", "members.share_add", "members.share_remove", "members.share_group"]
/**
 * Accounts through an agent: it may see which exist and start adding one (or a new sign-in for one); the person then types the key or signs in on the vault's own page, which lists every address it
 * may go to. The agent never sees a key. accounts.key is a screen's Add key (a chat
 * app's view calls through the agent link too): it adds only a missing key, to where the plugin's plugin.json says.
 */
const ACCOUNTS = ["accounts.list", "accounts.check", "accounts.add", "accounts.again", "accounts.key", "accounts.mine"]
/**
 * Mail's mailbox holds what was caught instead of sent: reset links, invitations, users' sign-in codes. Read through
 * an agent, one would let it set a member's password; the events secret is a webhook secret like Triggers'.
 */
const ADMIN_TOOLS = ["services.remove", "services.label", "activity.delete", "triggers.set_secret", "triggers.secret_page", "ui.business", "agent.event_hosts", "mail.mailbox", "mail.events_secret"]
/** Building: changing a plugin's code, or which plugins run. */
const BUILD = ["hosting.update", "plugins.browse", "plugins.look", "plugins.read_file", "plugins.versions", "plugins.write_file", "plugins.remove_file", "plugins.discard", "plugins.save", "plugins.add", "plugins.switch", "plugins.remove", "plugins.roll_back"]
/** A client cannot delegate access or mint credentials, even when it acts as the owner. */
const DELEGATION = ["agent.make_link", "agent.make_key", "agent.make_pass", "agent.limit_pass", "clients.make_key", "clients.permit"]

/** The call history's own tool: every pass may read its own calls. */
const OWN_CALLS = "agent.calls"

export const isAdmin = (tool: string) => !PERSONAL.includes(tool) && !SHARING.includes(tool) && !ACCOUNTS.includes(tool) && (ADMIN_PLUGINS.includes(tool.split(".")[0]!) || ADMIN_TOOLS.includes(tool))

/** Why this link may not run this tool, or undefined when it may. */
export function refused(s: Scope, tool: string, does: string): Refusal | undefined {
  const plugin = tool.split(".")[0]!
  if ((!s.asPerson || s.id || s.grant) && DELEGATION.includes(tool)) return new Refusal("not_allowed", `${tool} must be done in the person's own browser.`)
  if (!s.asPerson && isAdmin(tool)) return new Refusal("not_allowed", `${tool} changes who gets in or where ${plugin === "accounts" ? "keys go" : "it runs"}: the person does that in their own browser, never through an agent.`)
  const what = s.id?.startsWith("client:") ? `The client "${s.name ?? s.id.slice(7)}"` : "This agent link"
  // Every pass reads its own calls (a narrow one only its own: agent/index.ts sees to it).
  if (tool === OWN_CALLS && !s.grant?.user) return undefined
  if (s.plugins && !s.plugins.includes(plugin)) return new Refusal("not_allowed", `${what} reaches only ${list(s.plugins)}, not ${plugin}.${s.name && !s.id?.startsWith("client:") ? ` (the link "${s.name}")` : ""}`)
  if (s.tools && !s.tools.includes(tool)) return new Refusal("not_allowed", `${what} reaches only the tools ${list(s.tools)}, not ${tool}.`)
  if (s.readOnly && does !== "View") return new Refusal("not_allowed", `${what} only views: ${tool} ${does.toLowerCase()}s.`)
  if (s.limits) {
    const no = limitRefusal(s.limits, tool, does, s.name ? `The pass "${s.name}"` : "This pass")
    if (no) return no
  }
  if (BUILD.includes(tool)) return new Refusal("not_allowed", `Plugin code is managed in the repository.`)
  return undefined
}

/** Whether this link may show this plugin's screens. */
export const showsPlugin = (s: Scope, plugin: string) => (!s.plugins || s.plugins.includes(plugin)) && limitsShow(s.limits, plugin)

/** The frame's own pages a narrow link may show: none. */
export const showsPage = (s: Scope, _page: string) => !s.plugins && !s.tools && !s.limits?.services

/** In a sentence: what it reaches. */
export function describe(s: Scope, choices?: Choice[]): string {
  const narrowed = s.limits ? describeLimits(s.limits, choices) : []
  const parts = [s.plugins ? `only ${list(s.plugins)}` : s.limits?.services ? undefined : "every plugin you use", ...narrowed, ...(s.tools ? [`only the tools ${list(s.tools)}`] : []), s.readOnly ? "view only" : s.limits ? undefined : "views and changes", "no building", ...Object.entries(s.runsAs ?? {}).map(([k, v]) => `runs as ${k} "${v}"`)]
  return parts.filter(Boolean).join(" · ")
}

const list = (xs: string[]) => (xs.length ? xs.join(", ") : "nothing")
