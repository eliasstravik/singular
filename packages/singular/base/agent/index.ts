import { pipeline } from "node:stream/promises"
import type { StorageApi } from "../storage/index.ts"
import { serverText } from "../../src/i18n.ts"
// The Agent connection: one address for every agent app. An agent signs in once as its person with the standard
// sign-in for agents (OAuth 2.1 with PKCE, the app registering itself, as the Model Context Protocol asks: the
// sign-in engine's OAuth provider, in Members, with the "Let it in?" page here), and from then on it is that person: same role, same shares. An agent sees three tools, the Code Mode way:
// search (tools as typed functions, skills, docs, screens), execute (a short JavaScript program, run in a sandbox,
// that calls the person's tools) and show. Everything else is a plugin's tool, called from a program (building a
// plugin too: the Plugins plugin's read_file, write_file, remove_file and save). The rest serve only Singular's own
// page in a chat (an MCP App), listed only to a chat app that says it shows such pages: call, screen, opened,
// next and embed. An open screen's own tools (its app tools) reach an agent through search and execute too, as
// tools.screen.<name>, in every chat app: the screen says what it offers (opened) and picks up the calls (next).
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import type http from "node:http"
import path from "node:path"
import { brand } from "../../src/brand.ts"
import { readConfig } from "../../src/config.ts"
import { type Db, type Pass, type Person, plugin, type PluginCtx, Refusal, type Schema } from "../../src/index.ts"
import { readManifest, viewFiles } from "../../src/manifest.ts"
import { baseOf, type PageState, type PagesApi, readBody, redirect, sameOrigin, sendJson, sendState } from "../../src/page.ts"
import type { AgentSignInApi, PeopleApi } from "../members/index.ts"
import type { UiApi } from "../ui/index.ts"
import { signStandard } from "../triggers/signature.ts"
import { LIMITS, runCode } from "./sandbox.ts"
import { programs, type SandboxApi } from "./programs.ts"
import { fileOf, headerOf, pluginSkills, type Skill, skillProblems, textOf } from "./skills.ts"
import { type SkillsApi, skillText } from "../skills/index.ts"
import { describe as describeScope, refused, type Scope, showsPage, showsPlugin, WHOLE } from "./scope.ts"
import { ALWAYS, type Choice, type Limits, limitsFrom, serviceOf } from "./limits.ts"
import type { AccountsApi } from "../accounts/index.ts"
import { Screens } from "./screens.ts"
import { callHistory, type CallsQuery, isNarrow, KEEP_DAYS, PAGE as CALLS_PAGE, passIdOf } from "./calls.ts"
import { type Answers, ErrorCode, type Elicit, McpError, once, server as mcpServer, Sessions, type SkillEntry } from "./mcp.ts"
import { logActor } from "../../src/logline.ts"
import { claudeDomain, embedOrigin } from "../../src/embed.ts"
import { filesOrigin } from "../../src/filestore.ts"
import type { QueueApi } from "../../src/queue.ts"
/** The shared queue's names for background runs and event notices. */
const RUNS = "agent-runs"
const NOTICES = "agent-notices"

const SKILL = path.join(import.meta.dirname, "skill.md")
/** A pass's limits as a tool takes them (limits.ts). */
const LIMITS_INPUT: Schema = {
  type: "object",
  additionalProperties: false,
  description: 'What the pass is limited to (pass_choices lists what can be picked). Left out: all you reach.',
  properties: {
    services: { type: "array", items: { type: "string" }, description: 'Only these services: a plugin\'s name, or an added service as services.<name>, like ["services.gmail", "notes"].' },
    logins: { type: "object", additionalProperties: true, description: 'Per account, the one login its calls use (a lock: the agent cannot pick another), by label or id, like { "gmail": "work" }.' },
    viewOnly: { type: "array", items: { type: "string" }, description: "Services it only views." },
  },
}
const PKG = path.join(import.meta.dirname, "..", "..")
/**
 * The one page a chat app shows Singular's screens in (an MCP App). Its address carries the built web app's hash: a
 * chat app keeps a page by its address, so a new build is a new address and the page never lags behind the screens'
 * code (an old page lacks the kit's newer parts). The bare address still answers, with the page of now.
 */
const APP_BARE = "ui://singular/app"
const APP = (() => {
  try {
    const h = fs.readFileSync(path.join(import.meta.dirname, "..", "ui", "dist", "source.sha256"), "utf8").trim().slice(0, 12)
    return /^[0-9a-f]{12}$/.test(h) ? `${APP_BARE}/${h}` : APP_BARE
  } catch {
    return APP_BARE
  }
})()
const APP_TYPE = "text/html;profile=mcp-app"
const onScreen = { ui: { resourceUri: APP }, "ui/resourceUri": APP }
const appOnly = { ui: { resourceUri: APP, visibility: ["app"] } }

/** What the connection offers the other plugins' code, as need("connection"). */
export type ConnectionApi = {
  /** Answer one message of the agent connection as this person (for `singular mcp`); apps: it shows MCP Apps. */
  rpc: (message: any, person: Person, opts?: { apps?: boolean; scope?: Scope }) => Promise<any>
  /** Serve the agent connection over Streamable HTTP as this person, through no link (dev's local way in for `singular mcp`). */
  serve: (req: http.IncomingMessage, res: http.ServerResponse, body: unknown, person: Person) => Promise<void>
  /** The agent apps signed in as this person, each with its link. */
  connected: (member: string) => Promise<{ id: string; app: string; lastUsed: string; link: string; reaches: string }[]>
  /** End every agent connection of this person. */
  endFor: (member: string) => Promise<void>
  /** Cut a member off: every agent link they made goes, with every app signed in and every key through it, and every other sign-in of theirs. */
  cutOff: (member: string) => Promise<{ links: number }>
  /** The agent links this member made, each with the labelled logins its calls pick (runs as). */
  passes: (member: string) => Promise<{ id: string; name: string; runsAs: Record<string, string>; locks: Record<string, string> }[]>
  /**
   * What this person may limit a pass to: each service they reach through an agent, with the accounts it uses and
   * their logins. With limitsFrom (limits.ts) it checks a person's picks, wherever they make them.
   */
  passChoices: (person: Person) => Promise<Choice[]>
  /**
   * Run a saved program (base Triggers) to its end, as its person under the pass it was saved through, as a background
   * run with this id: its tool calls are kept, so a try again makes again only the call that failed and those after.
   * `ended`: its person or its pass is gone, and it will not run again.
   */
  runSaved: (o: SavedRun) => Promise<{ ok: true; result: unknown; logs: string[] } | { ok: false; error: { code: string; message: string; detail?: unknown }; logs: string[]; ended?: boolean }>
  /** A saved program's run, as job(id) reads it. */
  runOf: (id: string) => Promise<{ state: string; result?: unknown; error?: unknown; logs?: string[]; toolCalls: number; startedAt: string; endedAt?: string } | undefined>
  /** What a call's pass reaches, to keep with a saved program: the pass's own scope, else the person's whole reach. */
  scopeOf: (pass: Pass | undefined, via: string) => Scope
  /**
   * Who a request's token (or key) is for, and what it reaches: an agent app's, a script's, or a client's (a phone,
   * a desktop, a station, a system). For the HTTP door and Live. `at` is the address it was sent to, for a device's
   * proof (DPoP).
   */
  who: (req: http.IncomingMessage, at?: string) => Promise<Who | undefined>
  /** Every agent link, what it reaches and who is signed in through it, for singular audit. */
  audit: () => Promise<{ id: string; name: string | null; madeBy: string; reaches: string; wide: boolean; signedIn: number; keys: number }[]>
}


/** A saved program's run: whose, through which pass, its code and what its webhook brought. */
export type SavedRun = { run: string; saved: string; member: string; user?: boolean; link: string | null; scope: Scope; code: string; input: unknown }

/** Who a request's token is for: the person (a member, a user, or a device), what its link or client reaches, how its calls count. */
export type Who = { person: Person; scope: Scope; via: "person" | "agent"; client?: string; device?: { id: string; name: string; client: string; place: string | null } }

/** What base:clients offers the connection: the clients behind "client:<name>" and "device:<id>" sign-ins. */
export type ClientsApi = {
  resolve: (g: { member: string; link: string | null; client: string; key?: string; confirmation?: unknown }, req: http.IncomingMessage, at?: string) => Promise<Who | undefined>
  /** Is this a connector the owner let in (its own address, /mcp/<name>)? */
  connector: (name: string) => Promise<{ name: string; title: string; words?: string; skills?: string[]; scope: Scope } | undefined>
  /** A Singular client (its client id), when this is one: its title and what it reaches, for the "Let it in?" page. */
  known: (clientId: string) => Promise<{ name: string; title: string; kind: string; reaches: string } | undefined>
}

/** Did the agent app say, when it connected, that it shows MCP Apps (the io.modelcontextprotocol/ui extension)? */
export function showsApps(capabilities: any): boolean {
  const ui = capabilities?.extensions?.["io.modelcontextprotocol/ui"]
  if (!ui || typeof ui !== "object") return false
  return !Array.isArray(ui.mimeTypes) || ui.mimeTypes.includes(APP_TYPE)
}

/** Singular is stopping: background runs stay "running", to be picked up when it starts again. */
let halted = false
/** On a clean stop: let go of the runs this box holds, so the next start (or another box) takes them up at once. */
let letGo: (() => Promise<void>) | undefined
/** On a stop: end the plugins' program runs going here (each kept, to be taken up again). */
let endPrograms: (() => void) | undefined
let endCalls: (() => void) | undefined

export default plugin({
  async stop() {
    halted = true
    endCalls?.()
    endPrograms?.()
    endPrograms = undefined
    await letGo?.().catch(() => {})
    letGo = undefined
  },
  start(ctx) {
    halted = false
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const people = () => ctx.need<PeopleApi>("people")
    /** The sign-in engine's agent part (in Members): tokens, consents and keys are its. */
    const signIns = () => ctx.need<AgentSignInApi>("agent-sign-in")
    const title = () => {
      try {
        return readConfig(ctx.root).name
      } catch {
        return brand.name
      }
    }
    const base = (req: http.IncomingMessage) => baseOf(req, ctx.address(), ctx.mode)

    const endFor = async (member: string) => {
      await signIns()?.end({ member })
      await sessions.endFor(member)
    }
    /** The screens open in this person's chats, with the tools each offers (its app tools). */
    const onScreens = new Screens(db)
    people()?.onRemoved(endFor)

    // ---------- agent links ----------
    type LinkRow = { as_person: boolean; id: string; name: string | null; made_by: string; plugins: string[] | null; read_only: boolean; tools: string[] | null; made_at: Date; ends_at: Date | null; runs_as: Record<string, string> | null; limits: Limits | null }
    const scopeOf = (r: LinkRow): Scope => ({ asPerson: r.as_person, id: r.id, ...(r.name ? { name: r.name } : {}), ...(r.plugins ? { plugins: r.plugins } : {}), ...(r.read_only ? { readOnly: true } : {}), ...(r.tools ? { tools: r.tools } : {}), ...(r.runs_as ? { runsAs: r.runs_as } : {}), ...(r.limits ? { limits: r.limits } : {}) })
    const linkRow = async (id: unknown) => (typeof id === "string" && /^l_[A-Za-z0-9_-]{6,40}$/.test(id) ? db().one<LinkRow>("select * from links where id = $1 and (ends_at is null or ends_at > now())", [id]) : undefined)
    const newLink = async (by: string, o: { name?: string; ends?: Date; runsAs?: Record<string, string>; limits?: Limits | null }) => {
      const id = "l_" + randomBytes(12).toString("base64url")
      await db().query("insert into links (id, name, made_by, ends_at, runs_as, as_person, limits) values ($1, $2, $3, $4, $5::jsonb, true, $6::jsonb)", [
        id, o.name ?? null, by, o.ends ?? null, o.runsAs ? JSON.stringify(o.runsAs) : null, o.limits ? JSON.stringify(o.limits) : null,
      ])
      return id
    }
    /** The link an agent app asks for: /mcp/l/<id>, or ?link=<id>, in the address it connects to. */
    const linkIn = (u: string | undefined) => {
      if (!u) return undefined
      try {
        const x = new URL(u, "http://x")
        return /^\/mcp\/l\/([A-Za-z0-9_-]+)$/.exec(x.pathname)?.[1] ?? x.searchParams.get("link") ?? undefined
      } catch {
        return undefined
      }
    }
    /** Each agent app signed in as this person, and each key: one row each, with its link and what that reaches. */
    const connectedWithLinks = async (member: string) => {
      const out = []
      const me = await people()?.person(member)
      const choices = me ? await passChoices(me).catch(() => undefined) : undefined
      for (const k of (await signIns()?.keys({ member })) ?? []) {
        const l = await db().one<LinkRow>("select * from links where id = $1", [k.link])
        out.push({ id: k.id, app: `Key: ${k.name}`, lastUsed: new Date(k.used_at ?? k.ends_at).toISOString(), link: l?.name ?? "a link that ended", reaches: l ? describeScope(scopeOf(l), choices) : "nothing", key: true, endsAt: new Date(k.ends_at).toISOString() })
      }
      for (const c of (await signIns()?.connections(member)) ?? []) {
        const l = c.link ? await db().one<LinkRow>("select * from links where id = $1", [c.link]) : undefined
        out.push({ id: c.id, app: c.name, lastUsed: new Date(c.last).toISOString(), link: l?.name ?? (l ? "made when it signed in" : "everything you can do"), reaches: describeScope(l ? scopeOf(l) : {}, choices) })
      }
      return out
    }
    /**
     * The pass a call came through, as Accounts writes it beside each use of a login: the link's name, else the app
     * signed in through it, else the key's name. Looked up only when a login is used.
     */
    const passOf = (person: Person, scope: Scope): Pass => {
      let name: Promise<string> | undefined
      const look = async () => {
        if (scope.grant?.key) {
          const k = ((await signIns()?.keys({ member: person.id })) ?? []).find((x) => x.id === scope.grant!.id)
          return k ? `Key: ${k.name}` : "A key"
        }
        if (scope.name) return scope.name
        if (scope.id) return ((await signIns()?.connections(person.id)) ?? []).find((c) => c.link === scope.id)?.name ?? "An agent app"
        return scope.grant ? "An agent app" : "This machine's agent"
      }
      return { ...(scope.grant?.key ? { id: scope.grant.id } : scope.id ? { id: scope.id } : {}), name: () => (name ??= look().catch(() => "An agent")), scope }
    }
    const linkAddress = (id: string) => `${ctx.address()}/mcp/l/${id}`

    // ---------- the call history ----------
    const history = callHistory(db, { nameOf: async (m) => (await people()?.person(m))?.name ?? (await users()?.person(m))?.name, log: ctx.log })
    /** A pass's name, looked up once a few minutes for each person and pass. */
    const passNames = new Map<string, { name: Promise<string>; at: number }>()
    const passNameOf = (person: Person, scope: Scope) => {
      const key = `${person.id}|${passIdOf(scope) ?? ""}|${scope.name ?? ""}`
      const had = passNames.get(key)
      if (had && Date.now() - had.at < 300_000) return had.name
      if (passNames.size > 1000) passNames.clear()
      const name = passOf(person, scope).name()
      passNames.set(key, { name, at: Date.now() })
      return name
    }
    /** One call into the history, as this person through this pass. */
    const remember = async (person: Person, scope: Scope, c: { tool: string; ok: boolean; error?: unknown; started: number; logins?: string[]; job?: string }) =>
      history.record({ member: person.id, kind: person.kind ?? "member", pass: passIdOf(scope), passName: await passNameOf(person, scope), tool: c.tool, ok: c.ok, error: c.error, ms: Date.now() - c.started, ...(c.logins ? { logins: c.logins } : {}), ...(c.job ? { job: c.job } : {}) })
    /** Run one /mcp call and write it down, ok or failed. */
    const recorded = async <T>(person: Person, scope: Scope, tool: string, run: (logins: string[]) => Promise<T>, job?: string | ((out: T) => string | undefined)): Promise<T> => {
      const started = Date.now()
      const logins: string[] = []
      try {
        const out = await run(logins)
        const j = typeof job === "function" ? job(out) : job
        await remember(person, scope, { tool, ok: true, started, logins, ...(j ? { job: j } : {}) })
        return out
      } catch (e) {
        await remember(person, scope, { tool, ok: false, error: e, started, logins, ...(typeof job === "string" ? { job } : {}) })
        throw e
      }
    }
    ctx.tool("calls", {
      does: "View",
      activity: false,
      shown: (p) => p.kind !== "user",
      about: `Your calls through ${brand.name}'s agent connection, newest first, ${CALLS_PAGE} at a time: search, execute, show, each tool a program called and each background run, with the pass, the service, the logins used, ok or failed (with the error) and how long it took; never what went in or came out. Kept ${KEEP_DAYS} days. Filter by pass (its id or name), service, tool, failed only, and time (since, until); pass the last id as before for older ones. Owners and admins read everyone's with everyone: true, or one person's with member. A narrow pass reads only its own calls.`,
      input: {
        type: "object",
        properties: {
          pass: { type: "string", description: "Only calls through this pass: its id or its name." },
          service: { type: "string", description: "Only calls to this service (a service's name in Services, else a plugin's name)." },
          tool: { type: "string", description: "Only calls of this tool, like search, execute or notes.add." },
          failed: { type: "boolean", description: "Only calls that failed." },
          since: { type: "string", description: "Only calls from this date or time on, like 2026-01-31 or 2026-01-31T09:00:00Z." },
          until: { type: "string", description: "Only calls before this date or time." },
          before: { type: "integer", description: "Only calls older than this call's id (the next page)." },
          limit: { type: "integer", minimum: 1, maximum: 200, description: `How many at most (${CALLS_PAGE} unless set).` },
          everyone: { type: "boolean", description: "Everyone's calls (owners and admins)." },
          member: { type: "string", description: "One person's calls, by their member id (owners and admins)." },
        },
      },
      run: (i: CallsQuery, tc) => history.list(tc.person, i ?? {}),
    })
    let clearCalls: NodeJS.Timeout | undefined
    ctx.onStarted(() => {
      const clear = () => void history.clear().catch((e) => ctx.log(`Clearing old calls failed: ${e?.message ?? e}`))
      clear()
      clearInterval(clearCalls)
      clearCalls = setInterval(clear, 3600_000)
      clearCalls.unref()
    })
    endCalls = () => clearInterval(clearCalls)
    const admin = (p: Person) => p.role === "Owner" || p.role === "Admin"
    // ---------- events to agents ----------
    type Sub = { id: string; member: string; link: string | null; scope: Scope; address: string; secret: string; events: string[] | null; ends_at: Date; failures: number }
    /** What an agent can hear: a background run of theirs done, a plugin's event. */
    const EVENT_KINDS = [
      { name: "job.done", description: "A background run of yours ended: done or failed." },
    ]
    const eventHosts = async () => (await db().query<{ host: string }>("select host from event_hosts order by host")).map((r) => r.host)
    ctx.tool("event_hosts", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      about: "The hosts agents' event notices may go to (owners and admins; in the browser, never through an agent). With no hosts, it lists them.",
      input: { type: "object", properties: { add: { type: "array", items: { type: "string" } }, remove: { type: "array", items: { type: "string" } } } },
      activity: (i: any) => serverText("server.agent.changedTheHostsEventNoticesMay", { value: i?.add?.length ? `: added ${i.add.join(", ")}` : "" }),
      run: async (i: any, tc) => {
        if (tc.person.role !== "Owner" && tc.person.role !== "Admin") throw new Refusal("not_allowed", serverText("server.agent.onlyTheOwnerAndAdminsChoose"))
        for (const h of Array.isArray(i?.add) ? i.add : []) {
          const host = String(h).trim().toLowerCase()
          if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) throw new Refusal("bad_input", serverText("server.agent.isNotAHostLikeAgent", { h }))
          await db().query("insert into event_hosts (host, added_by) values ($1, $2) on conflict do nothing", [host, tc.person.id])
        }
        for (const h of Array.isArray(i?.remove) ? i.remove : []) await db().query("delete from event_hosts where host = $1", [String(h).trim().toLowerCase()])
        return { hosts: await eventHosts() }
      },
    })
    const users = () => ctx.need<import("../users/index.ts").UsersApi>("users")
    const liveGrant = async (member: string, scope: Scope) => {
      if (scope.asPerson && scope.id?.startsWith("client:") && !(await clients()?.connector(scope.id.slice(7)))) return false
      if (scope.id?.startsWith("l_") && !(await linkRow(scope.id))) return false
      if (scope.grant?.user) return !!(await users()?.grantLive(member, scope.grant.id))
      return !scope.grant || !!(await signIns()?.grantLive(member, scope.grant.id, !!scope.grant.key))
    }
    /** Whether this subscription may hear a plugin's event: its person may use the plugin, within the link. */
    const mayHear = async (s: Sub, plugin: string) => {
      const person = await people()?.person(s.member)
      return !!person && showsPlugin(s.scope, plugin) && (await mayUsePlugin(person, plugin))
    }
    const wants = (s: Sub, event: string) => !s.events?.length || s.events.some((w) => w === event || (w.endsWith(".*") && event.startsWith(w.slice(0, -1))))
    /**
     * Send one notice, signed the standard way: a job on the shared queue (pg-boss), so it survives a restart. It is
     * tried three times (at once, after a second, after five); a subscription that keeps failing ends.
     */
    const deliver = async (s: Sub, event: string, data: unknown) => {
      const id = "evt_" + randomBytes(12).toString("base64url")
      const n: Notice = { sub: s.id, id, body: JSON.stringify({ id, subscription: s.id, event, at: new Date().toISOString(), data }), attempt: 0 }
      const q = ctx.need<QueueApi>("queue")
      if (q) await q.send(NOTICES, n)
      else await sendNotice(n)
    }
    type Notice = { sub: string; id: string; body: string; attempt: number }
    const sendNotice = async (n: Notice) => {
      if (halted) return
      const s = await db().one<Sub>("select * from subscriptions where id = $1 and ends_at > now()", [n.sub])
      if (!s || !(await liveGrant(s.member, s.scope))) return
      try {
        const r = await fetch(s.address, { method: "POST", headers: { "content-type": "application/json", ...signStandard(s.secret, n.id, n.body) }, body: n.body, redirect: "manual", signal: AbortSignal.timeout(10_000) })
        if (r.ok) {
          if (s.failures) await db().query("update subscriptions set failures = 0 where id = $1", [s.id])
          return
        }
      } catch {}
      const wait = [1000, 5000][n.attempt]
      const q = ctx.need<QueueApi>("queue")
      if (wait !== undefined && q) return void (await q.send(NOTICES, { ...n, attempt: n.attempt + 1 }, { after: new Date(Date.now() + wait) }))
      if (wait !== undefined) {
        await new Promise((r) => setTimeout(r, wait).unref())
        return sendNotice({ ...n, attempt: n.attempt + 1 })
      }
      await db().query("update subscriptions set failures = failures + 1 where id = $1", [s.id])
      await db().query("delete from subscriptions where id = $1 and failures >= 10", [s.id])
    }
    /** Tell every live subscription that may hear it. */
    const tell = async (event: string, data: unknown, who: (s: Sub) => Promise<boolean>) => {
      try {
        if (halted) return
        const subs = await db().query<Sub>("select * from subscriptions where ends_at > now()").catch(() => [] as Sub[])
        for (const s of subs) if (wants(s, event) && (await who(s).catch(() => false))) void deliver(s, event, data).catch(() => {})
      } catch {}
    }
    ctx.onStarted(() => {
      ctx.need<{ onEvent: (fn: (p: string, e: string, d: unknown) => void) => void }>("triggers")?.onEvent((p, e, d) => void tell(e, d, (s) => mayHear(s, p)))
    })
    /** The protocol's events methods: list, subscribe, unsubscribe. */
    const events = async (method: string, params: any, person: Person, scope: Scope) => {
      if (method === "events/list") {
        const plugins = []
        for (const p of ctx.plugins()) if (p.from !== "base" && showsPlugin(scope, p.name) && (await mayUsePlugin(person, p.name))) plugins.push({ name: `${p.name}.*`, description: `What ${p.title} tells (its events).` })
        return { events: [...EVENT_KINDS, ...plugins] }
      }
      if (method === "events/subscribe") {
        let url: URL
        try {
          url = new URL(String(params?.address ?? ""))
        } catch {
          throw new Refusal("bad_input", serverText("server.agent.sendTheAddressNoticesGoTo"))
        }
        const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]"
        if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new Refusal("bad_input", serverText("server.agent.noticesGoOnlyToAnHttps"))
        const allowed = await eventHosts()
        if (!allowed.includes(url.host.toLowerCase()) && !allowed.includes(url.hostname.toLowerCase())) throw new Refusal("not_allowed", serverText("server.agent.isNotOnTheListOf", { host: url.host }))
        const secret = String(params?.secret ?? "")
        if (secret.length < 24) throw new Refusal("bad_input", serverText("server.agent.sendASecretOfAtLeast"))
        const evs = Array.isArray(params?.events) ? params.events.map(String).slice(0, 50) : null
        const ttl = Math.min(Math.max(Number(params?.ttlSeconds ?? 86_400) || 86_400, 60), 7 * 86_400)
        const id = "sub_" + randomBytes(12).toString("base64url")
        const ends = new Date(Date.now() + ttl * 1000)
        await db().query("delete from subscriptions where ends_at < now()")
        if (((await db().one<{ n: number }>("select count(*)::int as n from subscriptions where member = $1", [person.id]))?.n ?? 0) >= 20) throw new Refusal("too_many", serverText("server.agent.atMostSubscriptionsAtOnceEnd"))
        await db().query("insert into subscriptions (id, member, link, scope, address, secret, events, ends_at) values ($1, $2, $3, $4::jsonb, $5, $6, $7::jsonb, $8)", [id, person.id, scope.id ?? null, JSON.stringify(scope), url.href, secret, evs ? JSON.stringify(evs) : null, ends])
        return { id, expiresAt: ends.toISOString(), events: evs ?? ["*"] }
      }
      if (method === "events/unsubscribe") {
        const r = await db().query("delete from subscriptions where id = $1 and member = $2 returning id", [String(params?.id ?? ""), person.id])
        if (!r.length) throw new Refusal("bad_input", serverText("server.agent.thereIsNoSubscriptionOfYours", { id: params?.id }))
        return { id: params.id, ended: true }
      }
      return undefined
    }

    // ---------- feedback on Singular: handed to the person's agent, which files it ----------
    ctx.tool("feedback", {
      does: "Edit",
      about: `Feedback on ${brand.name} itself (a problem, an idea, what works well): answers the words to hand the person's agent, which files it as an issue in the repo the config names. Nothing is sent from here.`,
      input: { type: "object", properties: { text: { type: "string", description: "The feedback, in the person's own words." }, kind: { type: "string", enum: ["problem", "idea", "praise"], description: "What it is. Default: problem." } }, required: ["text"] },
      activity: (i: any) => serverText("server.agent.wroteFeedbackOn", { name: brand.name, value: String(i.text).trim().slice(0, 80) }),
      run: async (i: any, tc) => {
        const text = String(i.text ?? "").trim()
        if (!text) throw new Refusal("bad_input", serverText("server.agent.writeTheFeedbackFirst"))
        if (text.length > 5000) throw new Refusal("bad_input", serverText("server.agent.keepFeedbackUnderCharacters"))
        const kind = ["problem", "idea", "praise"].includes(i.kind) ? i.kind : "problem"
        let target: string = brand.feedback
        try {
          target = readConfig(ctx.root).feedback ?? brand.feedback
        } catch {}
        const version = readVersion()
        const title = `${kind === "idea" ? "Idea" : kind === "praise" ? "Works well" : "Problem"}: ${text.split("\n")[0]!.slice(0, 70)}`
        const body = `${text}\n\n---\n${brand.name} ${version} · ${ctx.mode === "dev" ? "dev" : "the real one"} · from ${tc.person.role === "Owner" ? "the owner" : `a ${tc.person.role.toLowerCase()}`}, ${tc.via === "agent" ? "through their agent" : "through Settings"}`
        const issue = `https://${brand.host}/${target}/issues/new?${new URLSearchParams({ title, body })}`
        const prompt = [
          `File this feedback on ${brand.name} as an issue in ${target} on ${brand.host}.`,
          `Use the code host's own tool (gh issue create --repo ${target} --title <title> --body <body>), signed in as me; if you can't, give me this link to file it myself: ${issue}`,
          `Keep it to what is below: no names, emails, keys or the business's own data. Ask me before you add anything.`,
          ``,
          `Title: ${title}`,
          ``,
          body,
        ].join("\n")
        return { target, title, body, prompt, issue, message: serverText("server.agent.handThePromptToTheAgent", { target }) }
      },
    })

    ctx.tool("skills", {
      does: "View",
      about: "Every skill you may read here (the plugins' skills, the business's own, Singular's), each by name and when to use it; read gives one whole. singular skills sync writes small pointer skills from this list into an agent app's own skills folder, so they start by themselves.",
      input: { type: "object", properties: { read: { type: "string", description: "A skill's name (or <name>/<path> for one of its files), for its whole text." } } },
      run: async (i: { read?: string }, c) => {
        if (i?.read) return ((await search(c.person, "", ctx.address(), String(i.read), WHOLE)) as any).skill
        const all = await skillsFor(c.person, WHOLE)
        return { business: title(), address: ctx.address(), skills: all.filter((k) => !k.name.startsWith("docs/")).map((k) => ({ name: k.name, about: k.about, ...(k.files?.length ? { files: k.files } : {}) })) }
      },
    })
    ctx.tool("connections", {
      does: "View",
      about: "Your agent apps (each sign-in, its link, what it reaches, last use) and the agent links made ahead of time (yours; owners and admins see all).",
      run: async (_i, c) => {
        const rows = await db().query<LinkRow>(`select * from links where name is not null and (ends_at is null or ends_at > now())${admin(c.person) ? "" : " and made_by = $1"} order by made_at`, admin(c.person) ? [] : [c.person.id])
        const ppl = people()
        const links = []
        const choices = await passChoices(c.person)
        for (const r of rows)
          links.push({ id: r.id, name: r.name, address: linkAddress(r.id), reaches: describeScope(scopeOf(r), r.made_by === c.person.id ? choices : undefined), madeBy: (await ppl?.person(r.made_by))?.name ?? "someone who left", mine: r.made_by === c.person.id, ...(r.limits ? { limits: r.limits } : {}), ...(r.ends_at ? { endsAt: new Date(r.ends_at).toISOString() } : {}) })
        return { connected: await connectedWithLinks(c.person.id), links }
      },
    })
    ctx.tool("make_link", {
      does: "Edit",
      about: "Make a named agent link ahead of time, like \"Office VM\": the person signs in to use the app as themselves.",
      input: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string", description: "What it is for, like \"Office VM\"." },
          days: { type: "integer", description: "It ends after this many days (leave out: it lasts until revoked)." },
          runsAs: { type: "object", additionalProperties: true, description: 'Which labelled account of a kind its calls use, like { "google": "work" }.' },
          limits: LIMITS_INPUT,
        },
        required: ["name"],
      },
      activity: (i: any) => serverText("server.agent.madeTheAgentLink", { name: i.name }),
      run: async (i: any, c) => {
        if (c.person.role === "Guest") throw new Refusal("not_allowed", serverText("server.agent.guestsDoNotMakeAgentLinks"))
        const name = String(i?.name ?? "").trim().slice(0, 60)
        if (!name) throw new Refusal("bad_input", serverText("server.agent.giveTheLinkANameLike"))
        const days = i?.days === undefined ? undefined : Number(i.days)
        if (days !== undefined && !(days >= 1 && days <= 3650)) throw new Refusal("bad_input", serverText("server.agent.daysIsFromTo"))
        const runsAs: Record<string, string> = {}
        for (const [k, v] of Object.entries((i?.runsAs ?? {}) as Record<string, unknown>)) if (typeof v === "string" && v.trim()) runsAs[k] = v.trim()
        const choices = await passChoices(c.person)
        const limits = limitsFrom(i?.limits, choices)
        const id = await newLink(c.person.id, { name, runsAs, limits, ...(days ? { ends: new Date(Date.now() + days * 86_400_000) } : {}) })
        const r = (await linkRow(id))!
        return { id, name, address: linkAddress(id), reaches: describeScope(scopeOf(r), choices), ...(limits ? { limits } : {}), add: `Give your agent app this address; it signs in once in the browser and reaches only that.` }
      },
    })
    ctx.tool("make_key", {
      does: "Edit",
      about: "A key for a script, a CI job or a device that cannot sign in in a browser: tied to one agent link made ahead (link: its id), it acts as you through that link only. Shown once, kept only as a hash, ends after days (90 unless set, at most 365).",
      input: { type: "object", properties: { link: { type: "string", description: "The id of an agent link made ahead (make_link)." }, name: { type: "string", description: 'What uses it, like "CI" or "Phone".' }, days: { type: "integer" } }, required: ["link", "name"] },
      activity: (i: any) => serverText("server.agent.madeTheKey", { name: i.name }),
      run: async (i: any, c) => {
        const l = await linkRow(i?.link)
        if (!l || !l.name) throw new Refusal("bad_input", serverText("server.agent.aKeyIsAlwaysTiedTo"))
        if (l.made_by !== c.person.id && !admin(c.person)) throw new Refusal("not_allowed", serverText("server.agent.theLinkIsNotYours", { name: l.name }))
        const name = String(i?.name ?? "").trim().slice(0, 60)
        if (!name) throw new Refusal("bad_input", serverText("server.agent.nameTheKeyAfterWhatUses"))
        const days = i?.days === undefined ? 90 : Number(i.days)
        if (!(days >= 1 && days <= 365)) throw new Refusal("bad_input", serverText("server.agent.aKeyLastsToDays"))
        const s = signIns()
        if (!s) throw new Refusal("failed", serverText("server.agent.membersIsNotOnSoThere"))
        const k = await s.makeKey(c.person.id, l.id, name, days)
        return { id: k.id, key: k.key, link: l.name, address: linkAddress(l.id), endsAt: k.endsAt, note: "Shown once: keep it in the script's own secret settings. Send it as Authorization: Bearer <key> to the address." }
      },
    })
    ctx.tool("make_pass", {
      does: "Edit",
      about: "A pass for one exe.dev VM, in one step: an agent link named after the VM and a key tied to it, with the exe.dev integration that keeps the key off the VM (the VM calls https://<integration>.int.exe.xyz/mcp and exe.dev adds the key). Shown once, kept only as a hash; revoke the link to end it. Ends after days (365 unless set, at most 365).",
      input: {
        type: "object",
        additionalProperties: false,
        properties: {
          vm: { type: "string", description: 'The exe.dev VM\'s name, like "office-vm".' },
          days: { type: "integer", description: "The key ends after this many days (365 unless set, at most 365)." },
          runsAs: { type: "object", additionalProperties: true, description: 'Which labelled account of a kind its calls use, like { "google": "work" }.' },
          limits: LIMITS_INPUT,
        },
        required: ["vm"],
      },
      activity: (i: any) => serverText("server.agent.madeThePass", { name: String(i?.vm ?? "") }),
      run: async (i: any, c) => {
        if (c.person.role === "Guest") throw new Refusal("not_allowed", serverText("server.agent.guestsDoNotMakeAgentLinks"))
        const vm = String(i?.vm ?? "").trim().toLowerCase()
        if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(vm)) throw new Refusal("bad_input", serverText("server.agent.vmNameIsNotOne"))
        const days = i?.days === undefined ? 365 : Number(i.days)
        if (!(days >= 1 && days <= 365)) throw new Refusal("bad_input", serverText("server.agent.aKeyLastsToDays"))
        const s = signIns()
        if (!s) throw new Refusal("failed", serverText("server.agent.membersIsNotOnSoThere"))
        const runsAs: Record<string, string> = {}
        for (const [k, v] of Object.entries((i?.runsAs ?? {}) as Record<string, unknown>)) if (typeof v === "string" && v.trim()) runsAs[k] = v.trim()
        const choices = await passChoices(c.person)
        const limits = limitsFrom(i?.limits, choices)
        const link = await newLink(c.person.id, { name: vm, runsAs, limits, ends: new Date(Date.now() + days * 86_400_000) })
        const k = await s.makeKey(c.person.id, link, vm, days)
        const app = ctx.address().replace(/\/+$/, "")
        const slug = title().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20).replace(/-+$/, "") || "singular"
        const integration = `${slug}-${vm}`.slice(0, 63).replace(/-+$/, "")
        const mcp = `https://${integration}.int.exe.xyz/mcp`
        return {
          link,
          key: k.key,
          keyId: k.id,
          endsAt: k.endsAt,
          integration,
          mcp,
          exe: `printf '%s' '${k.key}' | ssh exe.dev integrations add http-proxy --name ${integration} --target ${app} --bearer=- --attach vm:${vm}`,
          claude: `claude mcp add --transport http ${slug} ${mcp}`,
          mcpJson: { mcpServers: { [slug]: { type: "http", url: mcp } } },
          reaches: describeScope(scopeOf((await linkRow(link))!), choices),
          ...(limits ? { limits } : {}),
          note: "Shown once. Run the exe command on a computer that can reach exe.dev over ssh; the VM never holds the key. Revoke the link to end it.",
        }
      },
    })
    ctx.tool("pass_choices", {
      does: "View",
      about: "What a pass (an agent link) can be limited to: each service you reach (a plugin, or an added service as services.<name>), the accounts it uses with your logins for each (yours and everyone's), and whether it has tools that change things. With link, that pass's limits now.",
      input: { type: "object", properties: { link: { type: "string", description: "A pass's link id, for its limits now." } } },
      run: async (i: any, c) => {
        const choices = await passChoices(c.person)
        if (!i?.link) return { choices }
        const l = await linkRow(i.link)
        if (!l || !l.name || l.made_by !== c.person.id) throw new Refusal("bad_input", serverText("server.agent.thereIsNoAgentLinkOf", { link: String(i.link) }))
        return { choices, link: { id: l.id, name: l.name, limits: l.limits, reaches: describeScope(scopeOf(l), choices) } }
      },
    })
    ctx.tool("limit_pass", {
      does: "Edit",
      about: "Change what a pass (an agent link made ahead, with its keys and every agent signed in through it) reaches, at once: which services, which login each account uses (a lock: the agent cannot pick another), and which services it only views. limits: null gives it back everything you reach. Your own passes only, in your own browser.",
      input: { type: "object", additionalProperties: false, properties: { link: { type: "string", description: "The pass's link id." }, limits: { ...LIMITS_INPUT, type: ["object", "null"] } }, required: ["link", "limits"] },
      activity: (i: any) => serverText("server.agent.limitedThePass", { link: String(i?.link ?? "") }),
      run: async (i: any, c) => {
        const l = await linkRow(i?.link)
        // A pass acts as the one who made it: only they choose its logins and what it reaches.
        if (!l || !l.name || l.made_by !== c.person.id) throw new Refusal("bad_input", serverText("server.agent.thereIsNoAgentLinkOf", { link: String(i?.link ?? "") }))
        const choices = await passChoices(c.person)
        const limits = limitsFrom(i.limits, choices)
        await db().query("update links set limits = $2::jsonb where id = $1", [l.id, limits ? JSON.stringify(limits) : null])
        const r = (await linkRow(l.id))!
        return { id: l.id, name: l.name, limits, reaches: describeScope(scopeOf(r), choices) }
      },
    })
    ctx.tool("revoke", {
      does: "Delete",
      about: "End one agent app's sign-in or key at once (connection: its id from connections), or a link made ahead (link: its id), with every agent and key through it.",
      input: { type: "object", properties: { connection: { type: "string" }, link: { type: "string" } } },
      activity: (i: any) => (i.link ? serverText("server.agent.revokedAnAgentLink") : serverText("server.agent.endedAnAgentAppSSign")),
      run: async (i: any, c) => {
        if (i?.link) {
          const r = await db().one<LinkRow>("select * from links where id = $1", [String(i.link)])
          if (!r || (r.made_by !== c.person.id && !admin(c.person))) throw new Refusal("bad_input", serverText("server.agent.thereIsNoAgentLinkOf", { link: i.link }))
          await db().query("delete from links where id = $1", [r.id])
          await signIns()?.end({ link: r.id })
          return { revoked: r.name ?? r.id }
        }
        if (i?.connection) {
          const id = String(i.connection)
          if (await signIns()?.removeKey(id, admin(c.person) ? null : c.person.id)) return { ended: id }
          if (!(await signIns()?.end({ connection: id, member: c.person.id }))) throw new Refusal("bad_input", serverText("server.agent.thereIsNoAgentSignIn", { id }))
          return { ended: id }
        }
        throw new Refusal("bad_input", serverText("server.agent.sayWhichConnectionOrLink"))
      },
    })

    // ---------- the tools an agent sees ----------
    const TOOLS = [
      {
        name: "search",
        title: serverText("server.agent.search"),
        description: `Find what you can use in ${title()}'s Singular: its tools (with their exact inputs and whether each views, edits, sends, spends or deletes), and the skills and docs that match, by name and one line. Empty words list every tool and every skill. read gives one skill's or doc's whole text.`,
        inputSchema: {
          type: "object",
          properties: { words: { type: "string", description: "What you are looking for, in a few words." }, read: { type: "string", description: 'A skill\'s or doc\'s name from a search, like "building-plugins", for its whole text.' } },
        },
        annotations: { readOnlyHint: true },
      },
      {
        name: "execute",
        title: serverText("server.agent.runAProgram"),
        description:
          'Run a short JavaScript program as the signed-in person: an async function that calls the business\'s tools and returns only what you need. Each tool is a typed function, as search shows it: `tools.<plugin>.<tool>(input)` (or `call("plugin.tool", input)`). One tool is one line: `async () => tools.notes.add({ text: "Hi" })`. Chain, loop and filter in the program; `console.log` goes to logs. Every tool runs at once, as the person: nothing waits for a yes, so check with the person before a send, spend or delete they did not ask for. A tool that asks the person something throws `needs_answer` with `detail.question` (`{ key, question, fields }`): where the chat can ask, Singular asks there and the call goes on by itself; else ask your person and call it again with their answer, `tools.<plugin>.<tool>(input, { answers: { [key]: { field: value } } })`. Return a file a tool gave (its { handle, name, type }) and it comes back as a picture or sound you can take in, or a link for other files. A refused call throws an error with `code`, `message` and `detail` (failed_check: `detail.lines`). It runs in a sandbox with no network, files or modules, for at most 5 minutes, 1,000 tool calls and 64 MB; an answer past 24,000 characters is cut. Longer work: send `background: true` to get `{ job }` at once, and read it later with `job(id)` in another program (its state, answer and logs); a background run goes on for up to an hour, also across a restart.',
        inputSchema: {
          type: "object",
          properties: {
            code: { type: "string", description: 'A JavaScript async arrow function, like async () => { const open = await tools.suggestions.list(); return open.length }' },
            background: { type: "boolean", description: "Run it in the background: answers { job } at once; job(id) in a later program reads how it went." },
          },
          required: ["code"],
        },
        _meta: onScreen,
      },
      {
        name: "show",
        title: serverText("server.agent.showAScreen"),
        description:
          "Show a screen to the person, in the chat where it shows screens (an MCP App): Plugins, a Settings section (members, accounts, system, activity), or one of a plugin's screens. Actions in it run as the person. Where a screen cannot be shown here, it answers with a short text and a link to open.",
        inputSchema: {
          type: "object",
          properties: { view: { type: "string", description: '"plugins", "members", "settings"; or plugin.view, or just the plugin for its first screen, like "notes" or "notes.list". A wrong name answers with the list.' }, input: { type: "object", additionalProperties: true } },
          required: ["view"],
        },
        annotations: { readOnlyHint: true },
        _meta: onScreen,
      },
      {
        name: "call",
        title: serverText("server.agent.callATool"),
        description: "For Singular's own page in the chat: one tool, from the person's click. Agents use execute.",
        inputSchema: {
          type: "object",
          properties: { tool: { type: "string" }, input: { type: "object", additionalProperties: true }, answers: { type: "object", additionalProperties: true } },
        },
        _meta: appOnly,
      },
      {
        name: "screen",
        title: serverText("server.agent.aScreenSCode"),
        description: "For Singular's own page in the chat: one plugin screen, built, with its plugin's words; with others, the code of the plugin's other screens, to load ahead. Agents use show instead.",
        inputSchema: { type: "object", properties: { view: { type: "string" }, others: { type: "boolean" } }, required: ["view"] },
        annotations: { readOnlyHint: true },
        _meta: appOnly,
      },
      {
        name: "opened",
        title: serverText("server.agent.aScreenIsOpen"),
        description: "For Singular's own page in the chat: which screen it shows and the tools it offers there (or that it closed). Agents use search.",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" }, title: { type: "string" }, plugin: { type: "string" }, view: { type: "string" }, tools: { type: "array", items: { type: "object", additionalProperties: true } }, closed: { type: "boolean" } },
          required: ["id"],
        },
        _meta: appOnly,
      },
      {
        name: "next",
        title: serverText("server.agent.whatTheScreenShouldDoNext"),
        description: "For Singular's own page in the chat: waits a little for an agent's call to one of its tools, or a change to show; hands back the answers of the last ones.",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" }, replies: { type: "array", items: { type: "object", additionalProperties: true } }, wait: { type: "number" } },
          required: ["id"],
        },
        _meta: appOnly,
      },
      {
        name: "embed",
        title: serverText("server.agent.openTheSiteHere"),
        description: "For Singular's own page in the chat: whether the whole site can open inside it, and a one-time sign-in for it. Agents never need it.",
        inputSchema: { type: "object", properties: { path: { type: "string" } } },
        _meta: appOnly,
      },
    ]

    const ui = () => ctx.need<UiApi>("ui")

    // A user's own agent: its scope already holds it to the tools opened to users; Share is the team's.
    /** What this person may limit a pass to (limits.ts): every service a pass of theirs reaches, with its accounts and their logins. */
    const passChoices = async (person: Person): Promise<Choice[]> => {
      const records = (await ctx.need<AccountsApi>("accounts")?.records().catch(() => [])) ?? []
      const held = records.filter((r) => r.forMember === "" || r.forMember === person.id)
      const accountsOf = (plugin: string) => {
        const p = ctx.plugins().find((x) => x.name === plugin)
        try {
          return p ? (readManifest(p.dir, { base: p.from === "base" }).accounts ?? []) : []
        } catch {
          return []
        }
      }
      const out = new Map<string, Choice>()
      const full: Scope = { asPerson: true, id: "l_choices" }
      for (const t of ctx.tools(person)) {
        if (ALWAYS.includes(t.name) || refused(full, t.name, t.does)) continue
        const key = serviceOf(t.name)
        let c = out.get(key)
        if (!c) {
          if (key === t.plugin && !(await mayUsePlugin(person, t.plugin))) continue
          const svc = key.startsWith("services.") ? key.slice(9) : undefined
          const names = svc ? [svc] : accountsOf(t.plugin)
          const title = svc ? (held.find((r) => r.name === svc)?.title ?? svc) : (ctx.plugins().find((p) => p.name === key)?.title ?? key)
          const accounts = names.map((name) => {
            const logins = held.filter((r) => r.name === name).map((r) => ({ id: r.id, label: r.label, title: r.title, whose: r.forMember ? ("yours" as const) : ("everyone" as const), state: r.state }))
            return { name, title: logins[0]?.title ?? name, logins }
          })
          const kind = svc ? "service" : ctx.plugins().find((p) => p.name === key)?.from === "base" ? "singular" : "plugin"
          c = { key, title, kind, changes: false, accounts }
          out.set(key, c)
        }
        if (t.does !== "View") c.changes = true
      }
      const order = { service: 0, plugin: 1, singular: 2 }
      return [...out.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.title.localeCompare(b.title))
    }
    const mayUsePlugin = async (person: Person, plugin: string) => !(await ctx.need<{ isOff: (name: string) => Promise<boolean> }>("plugins")?.isOff(plugin)) && (person.kind === "user" ? true : ((await people()?.mayUse(person, plugin)) ?? true))

    /** Every skill and doc this person may read through this link: its name, one line, where its text is. */
    const skillsFor = async (person: Person, scope: Scope): Promise<Skill[]> => {
      const known: Skill[] = []
      const add = (name: string, file: string, about: string) => void (fs.existsSync(file) && known.push({ name, about, file }))
      add("using-singular", SKILL, `How to use ${brand.name} through this connection: search, execute (programs that call tools), show, questions and refusals.`)
      // The whole skill (set up, build, use, look after) and the docs, from the version this Singular runs.
      add("singular", path.join(PKG, "skill", "SKILL.md"), `Set up, build, use and look after ${brand.name}: deploy, backups, restore, update.`)
      const docs = path.join(PKG, "docs")
      if (fs.existsSync(docs)) for (const f of fs.readdirSync(docs).sort()) if (f.endsWith(".md") && f !== "README.md") add(`docs/${f.replace(/\.md$/, "")}`, path.join(docs, f), `${brand.name}'s docs: ${fs.readFileSync(path.join(docs, f), "utf8").split("\n")[0]!.replace(/^#\s*/, "")}.`)
      // A user's agent reads how to use the connection, and nothing of how the business is built.
      if (person.kind === "user") return known.slice(0, 1)
      // The business's own skills, kept in the app (base Skills): by their own names, for members (not guests) through every
      // link that reaches Skills.
      const own = ctx.need<SkillsApi>("skills")
      if (own && person.role !== "Guest" && showsPlugin(scope, "skills") && (await mayUsePlugin(person, "skills")))
        for (const s of await own.all()) known.push({ name: s.name, about: s.description, text: skillText(s), own: s.files, files: Object.keys(s.files) })
      for (const p of ctx.plugins()) {
        if (p.from === "base" || !(await mayUsePlugin(person, p.name)) || !showsPlugin(scope, p.name)) continue
        known.push(...pluginSkills(p))
      }
      return known
    }

    /**
     * Tools whose name or words match, best first (empty words: every tool); skills and docs that match, as a name and
     * one line each; and one skill's or doc's whole text when asked for by its name (read).
     */
    const search = async (person: Person, words: string, link: string, read: string | undefined, scope: Scope) => {
      scope = await current(scope)
      const want = String(words ?? "")
        .toLowerCase()
        .split(/[^a-z0-9_.-]+/)
        .filter(Boolean)
      const score = (...texts: string[]) => {
        if (!want.length) return 1
        const t = texts.join(" ").toLowerCase()
        return want.filter((w) => t.includes(w)).length
      }
      const tools = []
      for (const t of ctx.tools(person)) {
        if (!(await mayUsePlugin(person, t.plugin)) || refused(scope, t.name, t.does)) continue
        const s = score(t.name, t.about)
        if (s > 0) tools.push({ s, tool: { name: t.name, use: signature(t.name, t.input), does: t.does, about: t.about, input: t.input ?? { type: "object", properties: {} } } })
      }
      // The tools of the screens open in the person's chats: run in the screen, as the person, through every guard.
      for (const o of await onScreens.list(screenOwner(person, scope)))
        for (const t of o.tools) {
          if (o.plugin && (!showsPlugin(scope, o.plugin) || !(await mayUsePlugin(person, o.plugin)))) continue
          if (t.tool && !ctx.tools(person).some((x) => x.name === t.tool && x.plugin === o.plugin && !refused(scope, x.name, x.does))) continue
          const s = score(`screen.${t.name}`, t.description ?? "", o.title)
          if (s > 0) tools.push({ s: s + 0.5, tool: { name: `screen.${t.name}`, use: signature(`screen.${t.name}`, t.inputSchema), does: "Screen", about: `${(t.description ?? t.title ?? t.name).split("\n")[0]} (on the open screen ${o.title}: it runs there, as the person, and the screen shows it)`, ...(t.tool ? { same: `tools.${t.tool}` } : {}), input: t.inputSchema } as any })
        }
      tools.sort((a, b) => b.s - a.s)
      const known = await skillsFor(person, scope)
      if (read) {
        const name = String(read).trim()
        const k = known.find((x) => x.name === name)
        if (k) return { skill: { name: k.name, about: k.about, text: textOf(k).toString("utf8"), ...(k.files?.length ? { files: k.files } : {}) } }
        // One of a skill's other files: "<plugin>/<skill>/<path>", or "<skill>/<path>" for one kept in the app.
        const owner = known.filter((x) => (x.dir || x.own) && name.startsWith(`${x.name}/`)).sort((a, b) => b.name.length - a.name.length)[0]
        const file = owner && fileOf(owner, name.slice(owner.name.length + 1))
        if (file) return { skill: { name, about: `A file of the skill ${owner!.name}.`, text: file.toString("utf8") } }
        throw new Refusal("bad_input", serverText("server.agent.thereIsNoSkillOrDoc", { read, value: known.map((x) => x.name).join(", ") }))
      }
      // A skill or doc matches on its name and line first; on its text only when every word is in it.
      const skills = known
        .map((k) => {
          if (!want.length) return { s: 1, k }
          const head = score(k.name, k.about)
          const body = textOf(k).toString("utf8").toLowerCase()
          return { s: head * 10 + (want.every((w) => body.includes(w)) ? 1 : 0), k }
        })
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, want.length ? 5 : known.length)
        .map((x) => ({ name: x.k.name, about: x.k.about, ...(x.k.files?.length ? { files: x.k.files } : {}) }))
      // The screens show can put in front of the person, that match.
      const can = await showable(person, scope)
      const screens = [...can.pages.map((x) => ({ view: x.name, title: x.title })), ...can.plugins.flatMap((p) => p.views.map((v, i) => ({ view: i === 0 ? p.name : `${p.name}.${v}`, title: i === 0 ? p.title : `${p.title}, ${v}` })))].filter((x) => !want.length || want.some((w) => `${x.view} ${x.title}`.toLowerCase().includes(w)))
      return {
        // No words: every tool, by name and one line (search one by its words for its input). With words: the best 40.
        tools: want.length ? tools.slice(0, 40).map((x) => x.tool) : tools.map((x) => ({ name: x.tool.name, does: x.tool.does, about: firstLine(x.tool.about) })),
        skills,
        screens,
        note: `Run tools with execute: async () => ${tools[0] ? tools[0].tool.use.replace(/\(input[^)]*\).*$/, "(…)") : "tools.<plugin>.<tool>(input)"}. Show a screen with show({ view }).${skills.length ? ` For a skill's or doc's whole text: search({ read: "${skills[0]!.name}" }).` : ""}`,
        web: link,
      }
    }

    /**
     * Run an agent's program in the sandbox, as the person. Each tool it calls goes through call below (every guard).
     * The chat gets the screen of the one tool a one-tool program called.
     */
    const execute = async (person: Person, args: any, link: string, scope: Scope, elicit?: Elicit): Promise<Out> => {
      if (args?.background) return { out: await background(person, String(args?.code ?? ""), link, scope) }
      const ran: Out[] = []
      const r = await runCode(String(args?.code ?? ""), {
        call: async (tool, input, answers) => {
          const o = await call(person, { tool, input, ...(answers ? { answers } : {}) }, link, scope, elicit)
          ran.push(o)
          return (o.out as any)?.result
        },
        job: (id) => jobOf(person, id),
      })
      if (!r.ok) throw new Refusal(r.error.code as any, r.error.message, { ...((r.error.detail as object) ?? {}), ...(r.logs.length ? { logs: r.logs } : {}) })
      const out = { result: r.result, ...(r.logs.length ? { logs: r.logs } : {}) }
      // The files its answer names, as pictures, sounds or links: only those of a tool it called.
      const named = new Set(filesIn(r.result).map((f) => f.handle))
      const items: Item[] = []
      const seen = new Set<string>()
      for (const o of ran)
        for (const it of o.items ?? []) {
          const key = it.type === "resource_link" ? it.name + it.uri : it.data.slice(0, 64)
          if (!seen.has(key)) seen.add(key), items.push(it)
        }
      const keep = named.size ? items : []
      const meta = ran.length === 1 ? ran[0]!.meta : undefined
      return { out, ...(meta ? { meta } : {}), ...(keep.length ? { items: keep } : {}) }
    }

    /**
     * Ask a tool's question in the chat (MCP elicitation): the person's answer, by field, or undefined when they
     * declined, closed it, or the chat cannot ask.
     */
    const askInChat = async (q: { question: string; fields?: { name: string; label: string; kind?: string; options?: string[]; required?: boolean }[] }, elicit: Elicit): Promise<Record<string, string> | undefined> => {
      const fields = q.fields?.length ? q.fields : [{ name: "answer", label: q.question, kind: "text", required: true }]
      const properties = Object.fromEntries(
        fields.map((f) => [f.name, f.kind === "choice" && f.options?.length ? { type: "string", title: f.label, enum: f.options } : f.kind === "number" ? { type: "number", title: f.label } : { type: "string", title: f.label }]),
      )
      const required = fields.filter((f) => f.required !== false).map((f) => f.name)
      try {
        const got = await elicit({ message: q.question, schema: { type: "object", properties, ...(required.length ? { required } : {}) } })
        if (got.action !== "accept" || !got.content) return undefined
        return Object.fromEntries(Object.entries(got.content).map(([k, v]) => [k, String(v)]))
      } catch {
        return undefined
      }
    }

    // ---------- background runs ----------
    type RunRow = { id: string; member: string; link: string | null; scope: Scope; code: string; state: "running" | "done" | "failed"; answer: unknown; error: any; logs: string[] | null; calls: Recorded[]; made_at: Date; ended_at: Date | null }
    /** One tool call's answer as the program got it: kept, so a run picked up after a restart calls no tool twice. */
    type Recorded = { tool: string; input: string; value?: unknown; error?: { code: string; message: string; detail?: unknown } }
    const going = new Set<string>()
    letGo = async () => {
      const held = [...going]
      if (held.length) await db().query("update runs set claimed_at = null where id = any($1) and state = 'running'", [held])
      await ctx.need<QueueApi>("queue")?.off(RUNS)
    }
    const background = async (person: Person, code: string, link: string, scope: Scope) => {
      if (!code.trim()) throw new Refusal("bad_input", serverText("server.agent.sendCodeAnAsyncFunctionLike"))
      const id = "job_" + randomBytes(9).toString("base64url")
      await db().query("insert into runs (id, member, link, scope, code) values ($1, $2, $3, $4::jsonb, $5)", [id, person.id, link || null, JSON.stringify(scope), code])
      await runLater(id)
      return { job: id, state: "running", message: serverText("server.agent.itRunsInTheBackgroundRead", { id }) }
    }
    /**
     * A background run's program, to its end, as the person under this scope: each tool call it made before comes back
     * from its record, and each new one is written down as it is answered.
     */
    const perform = (r: RunRow, person: Person, scope: Scope, input?: unknown) => {
      const id = r.id
      const recorded = [...(r.calls ?? [])]
      let at = 0
      const keep = async (rec: Recorded) => {
        if (halted) throw Object.assign(new Error("Singular is stopping: this run is picked up when it starts again."), { code: "not_running" })
        await db().query("update runs set calls = calls || $2::jsonb where id = $1", [id, JSON.stringify([rec])])
      }
      return runCode(r.code, {
        call: async (tool, input, answers) => {
          const key = JSON.stringify(input ?? null)
          const before = recorded[at]
          if (before) {
            at++
            if (before.tool !== tool || before.input !== key) throw Object.assign(new Error(`Picked up after a restart, it called ${tool} where it called ${before.tool} before: it was stopped rather than call a tool twice.`), { code: "failed" })
            if (before.error) throw Object.assign(new Error(before.error.message), before.error)
            return before.value
          }
          at++
          try {
            const out = (await call(person, { tool, input, ...(answers ? { answers } : {}) }, r.link ?? "", scope, undefined, id)).out as any
            const value = out?.result
            await keep({ tool, input: key, value: value === undefined ? null : value })
            return value
          } catch (e: any) {
            const error = { code: typeof e?.code === "string" ? e.code : "failed", message: String(e?.message ?? e), ...(e?.detail !== undefined ? { detail: e.detail } : {}) }
            await keep({ tool, input: key, error })
            throw Object.assign(new Error(error.message), error)
          }
        },
        job: (jid) => jobOf(person, jid),
      }, { ...LIMITS, ms: LIMITS.backgroundMs }, input)
    }
    /** Run (or pick up) a background run to its end: each tool call it made before comes back from its record. */
    const goOn = async (id: string) => {
      if (halted || going.has(id)) return
      going.add(id)
      let renew: NodeJS.Timeout | undefined
      try {
        // Marked started before it runs: a run that was going when Singular stopped is taken up again at most three
        // times, so one that stops Singular cannot stop it from starting.
        // Held by this box while it runs (renewed every 30 seconds): another box takes it up only once that stops.
        const r = await db().one<RunRow & { starts: number }>(
          "update runs set starts = starts + 1, claimed_at = now() where id = $1 and state = 'running' and saved is null and (claimed_at is null or claimed_at < now() - interval '2 minutes') returning *",
          [id],
        )
        if (!r) return
        renew = setInterval(() => void db().query("update runs set claimed_at = now() where id = $1 and state = 'running'", [id]).catch(() => {}), 30_000)
        renew.unref()
        if (r.starts > 3) {
          await db().query("update runs set state = 'failed', error = $2::jsonb, ended_at = now() where id = $1", [id, JSON.stringify({ code: "failed", message: serverText("server.agent.itWasGoingThreeTimesWhen") })])
          return
        }
        const person = r.scope.grant?.user ? await users()?.person(r.member) : await people()?.person(r.member)
        if (!person) {
          await db().query("update runs set state = 'failed', error = $2::jsonb, ended_at = now() where id = $1", [id, JSON.stringify({ code: "not_allowed", message: serverText("server.agent.itsPersonIsNoLongerA") })])
          return
        }
        const ran = await perform(r, person, r.scope)
        if (halted) return
        await remember(person, r.scope, { tool: "background run", ok: ran.ok, ...(ran.ok ? {} : { error: ran.error }), started: new Date(r.made_at).getTime(), job: id })
        void tell("job.done", { job: id, state: ran.ok ? "done" : "failed", ...(ran.ok ? { result: ran.result ?? null } : { error: ran.error }) }, async (s) => s.member === r.member)
        if (ran.ok) await db().query("update runs set state = 'done', answer = $2::jsonb, logs = $3::jsonb, ended_at = now() where id = $1 and state = 'running'", [id, JSON.stringify(ran.result ?? null), JSON.stringify(ran.logs)])
        else await db().query("update runs set state = 'failed', error = $2::jsonb, logs = $3::jsonb, ended_at = now() where id = $1 and state = 'running'", [id, JSON.stringify(ran.error), JSON.stringify(ran.logs)])
      } catch (e: any) {
        // Singular stopping mid-run: it stays running, and is picked up when Singular starts again.
        ctx.log(`The background run ${id} stopped: ${e?.message ?? e}`)
      } finally {
        if (renew) clearInterval(renew)
        // Stopped mid-run: let go of it, so the next start takes it up at once.
        if (halted) await db().query("update runs set claimed_at = null where id = $1 and state = 'running'", [id]).catch(() => {})
        going.delete(id)
      }
    }
    /**
     * A saved program's run (base Triggers drives it: its clock, its retries): a background run with the trigger job's
     * own id, as its person, under the pass it was saved through as that pass is now. Tried again after it failed, it
     * keeps the calls answered before the first that failed and makes the rest again.
     */
    const runSaved = async (o: SavedRun): Promise<Awaited<ReturnType<ConnectionApi["runSaved"]>>> => {
      if (halted) throw new Refusal("not_running", "Singular is stopping: the run is taken up again once it has started.")
      const ended = (message: string) => ({ ok: false as const, ended: true, error: { code: "not_allowed", message }, logs: [] })
      const person = o.user ? await users()?.person(o.member) : await people()?.person(o.member)
      if (!person) return ended("Its person is no longer a member.")
      let scope = o.scope
      if (o.link?.startsWith("l_")) {
        // Under the pass as it is now: a pass changed since applies, one that ended stops it.
        const l = await linkRow(o.link)
        if (!l) return ended("The pass it was saved through has ended.")
        scope = scopeOf(l)
      } else if (!(await liveGrant(person.id, scope))) return ended("The connection it was saved through has ended.")
      await db().query("insert into runs (id, member, link, scope, code, saved, input) values ($1, $2, $3, $4::jsonb, $5, $6, $7::jsonb) on conflict (id) do nothing", [o.run, person.id, o.link, JSON.stringify(scope), o.code, o.saved, JSON.stringify(o.input ?? null)])
      const had = await db().one<RunRow>("select * from runs where id = $1 and saved = $2", [o.run, o.saved])
      if (!had) throw new Refusal("failed", `The run ${o.run} could not be kept.`)
      if (had.state === "done") return { ok: true, result: had.answer, logs: had.logs ?? [] }
      if (had.state === "failed") {
        const calls = had.calls ?? []
        const first = calls.findIndex((c) => c.error)
        await db().query("update runs set state = 'running', error = null, ended_at = null, calls = $2::jsonb where id = $1", [o.run, JSON.stringify(first < 0 ? calls : calls.slice(0, first))])
      }
      const r = await db().one<RunRow>("update runs set starts = starts + 1, claimed_at = now(), scope = $2::jsonb where id = $1 and state = 'running' and (claimed_at is null or claimed_at < now() - interval '2 minutes') returning *", [o.run, JSON.stringify(scope)])
      if (!r) throw new Refusal("failed", `The run ${o.run} is going already.`)
      going.add(o.run)
      const renew = setInterval(() => void db().query("update runs set claimed_at = now() where id = $1 and state = 'running'", [o.run]).catch(() => {}), 30_000)
      renew.unref()
      try {
        const ran = await perform(r, person, scope, o.input ?? null)
        if (halted) throw new Refusal("not_running", "Singular is stopping: the run is taken up again once it has started.")
        if (ran.ok) await db().query("update runs set state = 'done', answer = $2::jsonb, logs = $3::jsonb, ended_at = now(), claimed_at = null where id = $1", [o.run, JSON.stringify(ran.result ?? null), JSON.stringify(ran.logs)])
        else await db().query("update runs set state = 'failed', error = $2::jsonb, logs = $3::jsonb, ended_at = now(), claimed_at = null where id = $1", [o.run, JSON.stringify(ran.error), JSON.stringify(ran.logs)])
        await remember(person, scope, { tool: "saved program", ok: ran.ok, ...(ran.ok ? {} : { error: ran.error }), started: new Date(r.made_at).getTime(), job: o.run })
        void tell("job.done", { job: o.run, saved: o.saved, state: ran.ok ? "done" : "failed", ...(ran.ok ? { result: ran.result ?? null } : { error: ran.error }) }, async (s) => s.member === person.id)
        return ran.ok ? { ok: true, result: ran.result ?? null, logs: ran.logs } : { ok: false, error: ran.error, logs: ran.logs }
      } finally {
        clearInterval(renew)
        going.delete(o.run)
        if (halted) await db().query("update runs set claimed_at = null where id = $1 and state = 'running'", [o.run]).catch(() => {})
      }
    }
    /** A background run goes on the shared queue (pg-boss): one box runs it, at once. */
    const runLater = async (id: string) => {
      const q = ctx.need<QueueApi>("queue")
      if (q) await q.send(RUNS, { id })
      else void goOn(id)
    }
    /** A background run of this person's: how it went. */
    const jobOf = async (person: Person, id: string) => {
      const r = await db().one<RunRow>("select * from runs where id = $1 and member = $2", [String(id), person.id])
      if (!r) throw new Refusal("bad_input", serverText("server.agent.thereIsNoBackgroundRunOf", { id }))
      return {
        job: r.id,
        state: r.state,
        ...(r.state === "done" ? { result: r.answer } : {}),
        ...(r.state === "failed" ? { error: r.error } : {}),
        toolCalls: (r.calls ?? []).length,
        ...(r.logs?.length ? { logs: r.logs } : {}),
        startedAt: new Date(r.made_at).toISOString(),
        ...(r.ended_at ? { endedAt: new Date(r.ended_at).toISOString() } : {}),
      }
    }
    /** Pick up every run that was going when a box stopped: sent to the queue again; the box that takes it claims it first. */
    const pickUp = async () => {
      for (const r of await db().query<{ id: string }>("select id from runs where state = 'running' and saved is null and (claimed_at is null or claimed_at < now() - interval '2 minutes') order by made_at")) await runLater(r.id)
    }
    // ---------- the sandbox, for plugins ----------
    // ctx.sandbox: a plugin runs a program it keeps with only the functions it gives it (base/agent/programs.ts).
    const sandbox = programs(db, { halted: () => halted, log: ctx.log })
    endPrograms = () => sandbox.stopAll()
    ctx.give("sandbox", (p) => sandbox.forPlugin(p.name))
    ctx.provide("sandbox", { for: (name: string) => sandbox.forPlugin(name) } satisfies SandboxApi)

    // A skill's folder holds its SKILL.md, whose header names it and says when to use it.
    ctx.onCheck((p) => (p.from === "base" ? [] : skillProblems(p)))

    // Once every plugin has loaded, so each tool a run calls is there.
    ctx.onStarted(() => {
      if (halted) return
      const q = ctx.need<QueueApi>("queue")
      void (async () => {
        await q?.work(RUNS, ({ id }) => goOn(String(id)), { atOnce: 4 })
        await q?.work(NOTICES, (n) => sendNotice(n))
        await pickUp()
        await sandbox.tidy()
      })().catch((e) => ctx.log(`Background runs were not picked up: ${e?.message ?? e}`))
    })

    // ---------- files back to the agent ----------
    /** A content item beside the text: a picture or a sound it can take in, or a short-lived link to a file. */
    type Item = { type: "image" | "audio"; data: string; mimeType: string } | { type: "resource_link"; uri: string; name: string; mimeType: string; description?: string }
    /** Up to this size a picture or a sound goes to the agent itself; past it, and any other file, as a link. */
    const INLINE = 1024 * 1024
    const isFile = (v: any): v is { handle: string; name: string; type: string; size: number } => !!v && typeof v === "object" && typeof v.handle === "string" && /^f_[A-Za-z0-9_-]{10,}$/.test(v.handle) && typeof v.type === "string" && typeof v.size === "number"
    /** The files a tool's answer names (its files' info, as files.save gives it), a few levels down, at most 10. */
    const filesIn = (v: unknown, depth = 0, out: { handle: string; name: string; type: string; size: number }[] = []) => {
      if (out.length >= 10 || depth > 4 || !v || typeof v !== "object") return out
      if (isFile(v)) out.push(v)
      else for (const x of Array.isArray(v) ? v.slice(0, 50) : Object.values(v).slice(0, 50)) filesIn(x, depth + 1, out)
      return out
    }
    /** Each file a plugin's tool answered with, as the agent can take it: read as that plugin, as the person. */
    const itemsFor = async (plugin: string, result: unknown, person: Person, link: string, scope: Scope): Promise<Item[]> => {
      const items: Item[] = []
      for (const f of filesIn(result)) {
        const files = (ctx.toolCtx(plugin, person) as any).files
        const got = await files?.info(f.handle).catch(() => undefined)
        if (!got) continue
        const kind = got.type.split(";")[0]!.trim().toLowerCase()
        if ((kind.startsWith("image/") || kind.startsWith("audio/")) && got.size <= INLINE) {
          const data = await files.read(f.handle).catch(() => undefined)
          if (data) items.push({ type: kind.startsWith("image/") ? "image" : "audio", data: data.data.toString("base64"), mimeType: kind })
        } else {
          const token = randomBytes(18).toString("base64url")
          await db().query("insert into file_links (token, plugin, handle, member, kind, scope) values ($1, $2, $3, $4, $5, $6::jsonb)", [token, plugin, f.handle, person.id, person.kind ?? "member", JSON.stringify(scope)])
          if (Math.random() < 0.02) await db().query("delete from file_links where ends_at <= now()")
          items.push({ type: "resource_link", uri: `${link}/mcp/file/${token}`, name: got.name, mimeType: kind || "application/octet-stream", description: `${got.name}, ${got.size} bytes: a link for 15 minutes.` })
        }
      }
      return items
    }

    /** What `call` and `show` answer: what the agent reads, and for the chat's page only, what it draws (_meta). */
    type Out = { out: unknown; meta?: Record<string, unknown>; text?: string; items?: Item[] }

    /**
     * One tool call as the person, through every guard. A tool that asks the person something (needs_answer): where the
     * chat can ask (elicit), it is asked there and the call runs again with the answer; else the refusal carries the
     * question, and the caller calls again with `answers`.
     */
    const call = (person: Person, args: any, link: string, scope: Scope, elicit?: Elicit, job?: string): Promise<Out> =>
      recorded(person, scope, String(args?.tool ?? ""), (logins) => callOnce(person, args, link, scope, logins, elicit), job)
    const callOnce = async (person: Person, args: any, link: string, scope: Scope, logins: string[], elicit?: Elicit): Promise<Out> => {
      if (scope.grant || scope.id?.startsWith("l_")) {
        if (!(await liveGrant(person.id, scope))) throw new Refusal("not_allowed", "This connection has ended.")
        const current = scope.grant?.user ? await users()?.person(person.id) : await people()?.person(person.id)
        if (!current) throw new Refusal("not_allowed", "This person no longer has access.")
        person = current
      }
      const tool = String(args?.tool ?? "")
      let input = args?.input
      // A narrow pass reads only its own calls in the history.
      if (tool === "agent.calls" && isNarrow(await current(scope))) input = { ...(input && typeof input === "object" ? input : {}), pass: passIdOf(scope) ?? "", everyone: false, member: undefined }
      // One of an open screen's own tools: the screen runs it (its calls go through every guard below) and answers.
      if (tool.startsWith("screen.")) {
        const owner = screenOwner(person, scope)
        const name = tool.slice(7)
        const open = await onScreens.list(owner)
        const screen = open.find((o) => o.tools.some((t) => t.name === name))
        if (!screen) throw new Refusal("no_such_tool", open.length ? "No open screen offers this action." : "No screen is open in a chat now: show one first, then search for its tools.")
        if (screen.plugin && (!showsPlugin(scope, screen.plugin) || !(await mayUsePlugin(person, screen.plugin)))) throw new Refusal("not_shared", "This screen is no longer shared with you.")
        const bound = screen?.tools.find((t) => t.name === name)?.tool
        if (bound) {
          const t = ctx.tools(person).find((x) => x.name === bound)
          if (!t || t.plugin !== screen.plugin || refused(scope, t.name, t.does) || !(await mayUsePlugin(person, t.plugin))) throw new Refusal("not_allowed", "This action is unavailable.")
        }
        return { out: { ok: true, result: await onScreens.call(owner, name, input, screen.id) } }
      }
      const known = ctx.tools().find((t) => t.name === tool)
      // A pass's limits as they are now: a change made since it signed in (or since a background run began) holds at once.
      const now = await current(scope)
      // What this agent link may reach: never admin; a narrow link only its plugins, tools, or views.
      if (known) {
        const no = refused(now, tool, known.does)
        if (no) throw no
      }
      let result: unknown
      const answers: Record<string, Record<string, string>> = args?.answers && typeof args.answers === "object" && !Array.isArray(args.answers) ? { ...args.answers } : {}
      for (let i = 0; ; i++) {
        try {
          result = await ctx.call(tool, input, person, { via: "agent", pass: { ...passOf(person, scope), used: (l) => void (logins.includes(l) || logins.push(l)) }, ...(now.runsAs ? { as: now.runsAs } : {}), ...(now.limits?.logins ? { lock: now.limits.logins } : {}), ...(Object.keys(answers).length ? { answers } : {}) })
          break
        } catch (e: any) {
          // The tool asks the person something: in a chat that can ask, asked there, and the call runs again with the answer.
          const q = e?.code === "needs_answer" ? e.detail?.question : undefined
          const got = q && elicit && i < 10 ? await askInChat(q, elicit) : undefined
          if (!got) {
            if (q) throw new Refusal("needs_answer", serverText("server.agent.asksAQuestion", { tool, question: q.question, key: q.key }), e.detail)
            throw e
          }
          answers[q.key ?? q.question] = got
        }
      }
      // The person's open screens show it: they read again.
      if (known?.does !== "View") await onScreens.changed(screenOwner(person, scope))
      const items = known ? await itemsFor(known.plugin, result, person, link, scope) : []
      // A tool whose plugin names a screen for its answer shows it in the chat.
      const view = ui()?.chatView(tool)
      if (view && person.kind !== "user") {
        try {
          const sc = await scopedScreen(person, tool.split(".")[0]!, view, scope)
          return { out: { ok: true, result }, meta: { singular: { business: title(), screen: { ...sc, input: { result } }, link: `${link}/${sc.plugin}` } } }
        } catch {}
      }
      return { out: { ok: true, result }, ...(items.length ? { items } : {}) }
    }

    /** A link's scope with its limits and runs-as read again: they may have changed since the agent signed in. */
    const current = async (scope: Scope): Promise<Scope> => {
      if (!scope.id?.startsWith("l_")) return scope
      const l = await linkRow(scope.id)
      if (!l) throw new Refusal("not_allowed", "This connection has ended.")
      const { limits: _l, runsAs: _r, ...rest } = scope
      return { ...rest, ...(l.runs_as ? { runsAs: l.runs_as } : {}), ...(l.limits ? { limits: l.limits } : {}) }
    }

    /** What show can put in front of this person: the frame's own pages, and each plugin's screens shared with them. */
    const showable = async (person: Person, scope: Scope) => {
      scope = await current(scope)
      if (person.kind === "user") return { pages: [], plugins: [] }
      const pages = ((await ui()?.pages(person)) ?? []).filter((x) => showsPage(scope, x.name))
      const plugins: { name: string; title: string; views: string[] }[] = []
      for (const p of ctx.plugins()) {
        if (p.from === "base" || p.state !== "running" || !(await mayUsePlugin(person, p.name)) || !showsPlugin(scope, p.name)) continue
        const files = viewFiles(p.dir).map((f) => f.replace(/\.[^.]+$/, ""))
        // Its first screen first: the one its page opens on.
        const first = ui()?.firstView(p.name) ?? files[0]
        const views = first ? [first, ...files.filter((v) => v !== first)] : files
        if (views.length) plugins.push({ name: p.name, title: p.title, views })
      }
      return { pages, plugins }
    }

    const show = async (person: Person, args: any, link: string, scope: Scope): Promise<Out> => {
      const asked = String(args?.view ?? "").trim().replace(/^\//, "")
      const [name, viewName] = asked.split(/[./]/)
      const can = await showable(person, scope)
      const list = () => [...can.pages.map((x) => x.name), ...can.plugins.flatMap((p) => p.views.map((v, i) => (i === 0 ? p.name : `${p.name}.${v}`)))].join(", ")
      // The frame's own pages: "plugins", "members", or "settings.members".
      const page = can.pages.find((x) => x.name === (name === "settings" && viewName ? viewName.replace(/^you$/, "settings") : name))
      if (page) {
        const url = `${link}${page.path}`
        const out = { text: `${page.title}: shown here where this chat shows screens; else open it at ${url}`, link: url, page: page.name, title: page.title, path: page.path }
        return { out, meta: ui() ? { singular: { business: title(), page, link: url } } : undefined, text: out.text }
      }
      const p = ctx.plugins().find((x) => x.name === name)
      if (person.kind === "user" || !p || p.from === "base" || !showsPlugin(scope, p.name)) throw new Refusal("no_such_tool", serverText("server.agent.thereIsNothingCalledToShow", { asked, value: list() || "nothing yet" }), { showable: list().split(", ") })
      if (!(await mayUsePlugin(person, p.name))) throw new Refusal("not_shared", serverText("server.agent.isNotSharedWithYouAsk", { title: p.title }))
      const views = viewFiles(p.dir).map((f) => f.replace(/\.[^.]+$/, ""))
      // The same first screen as its page in the web app (/<plugin>).
      const first = ui()?.firstView(p.name) ?? views[0]
      const v = viewName ?? first
      if (!v || !views.includes(v)) throw new Refusal("no_such_tool", serverText("server.agent.hasNoScreenItHas", { title: p.title, viewName, value: views.join(", ") || "none" }))
      const url = `${link}/${p.name}${v === first ? "" : `/${v}`}`
      const out = { text: `${p.title}, ${v}: shown here where this chat shows screens; else open it at ${url}`, link: url, plugin: p.name, view: v, title: p.title }
      let meta: Record<string, unknown> | undefined
      const u = ui()
      if (u) {
        const sc = await scopedScreen(person, p.name, v, scope)
        meta = { singular: { business: title(), screen: { ...sc, input: args?.input ?? {} }, link: url } }
      }
      return { out, meta, text: out.text }
    }

    const scopedScreen = async (person: Person, plugin: string, view: string | undefined, scope: Scope) => {
      const screen = await ui()!.screen(person, plugin, view)
      return { ...screen, tools: screen.tools.filter((t) => !refused(scope, t.name, t.does)) }
    }

    const screenOwner = (person: Person, scope: Scope) => JSON.stringify([person.kind ?? "member", person.id, scope])
    const screenFor = async (person: Person, args: any, scope: Scope): Promise<Out> => {
      const u = ui()
      if (!u) throw new Refusal("no_such_tool", serverText("server.agent.screensNeedBaseUiIn", { config: brand.config }))
      const [name, v] = String(args?.view ?? "").split(".")
      const allowed = await showable(person, scope)
      if (!allowed.plugins.some((p) => p.name === name && (!v || p.views.includes(v))) && !allowed.pages.some((p) => p.name === name)) throw new Refusal("not_allowed", `This agent link does not reach ${name}.`)
      // The plugin's other screens, ahead of a move to them: only those this link reaches.
      if (args?.others === true) {
        const reach = allowed.plugins.find((p) => p.name === name)?.views ?? []
        return { out: { plugin: name, screens: (await u.others(person, name!, v ?? "")).filter((x) => reach.includes(x.view)) } }
      }
      return { out: await scopedScreen(person, name!, v, scope) }
    }

    /**
     * The page's settings for the chat app: a border, and on a deployed Singular with a real address, its own site
     * as the one frame it may hold, on the sandbox host this connection's address names (Claude's way).
     */
    const appMeta = () => {
      const site = embedOrigin(ctx.mode, ctx.address())
      // Files in object storage: the screen fetches pictures, video and sound from there, and sends uploads there.
      const files = filesOrigin()
      // Its own site too: a screen's Add key posts the key straight to the vault's form there.
      const connect = [...(files ? [files] : []), ...(site ? [site] : [])]
      const csp = { ...(site ? { frameDomains: [site] } : {}), ...(files ? { resourceDomains: [files] } : {}), ...(connect.length ? { connectDomains: connect } : {}) }
      return { prefersBorder: true, ...(site ? { domain: claudeDomain(ctx.address()) } : {}), ...(Object.keys(csp).length ? { csp } : {}) }
    }

    /**
     * Whether the whole site can open inside the chat's page, and a one-time sign-in for it (in _meta, for the page
     * only, never the agent): only on a deployed Singular with a real address.
     */
    const embedFor = (): Out => ({ out: { available: false, message: "Screens use the signed-in connection." } })

    // ---------- the protocol ----------
    // The official MCP SDK answers every message (mcp.ts); here is what each one says, for a person through a link.
    const answersFor = (person: Person, link = ctx.address(), scope: Scope = WHOLE): Answers => ({
      name: `${title()} (${brand.name})`,
      version: readVersion(),
      instructions: `${title()}'s own app, built on ${brand.name}. You act as ${person.name} (${person.role})${scope.id ? `, through ${scope.name ? `the link "${scope.name}"` : "a link"} that reaches ${describeScope(scope)}` : ""}. Three tools: search finds tools (as typed functions), skills, docs and screens; execute runs a short JavaScript program that calls those tools as the person and returns only what you need (one tool: async () => tools.notes.add({ text: "Hi" })); show puts a screen in front of the person. Every tool runs at once, as the person: check with them before a send, spend or delete they did not ask for.${scope.words ? ` ${scope.words}` : ""}`,
      // The page's own tools (visibility ["app"]) only for a chat app that shows the page; an agent sees three.
      tools: (apps) => (apps ? TOOLS : TOOLS.filter((t) => !(t._meta?.ui as any)?.visibility || (t._meta!.ui as any).visibility.includes("model"))),
      resources: async () => {
        // The screens' page, and every skill this link may read, the way agent apps list skills.
        const skills = (await skillsFor(person, scope)).map((k) => ({ uri: `skill://${k.name}`, name: k.name, description: k.about, mimeType: "text/markdown" }))
        return [...(ui() ? [{ uri: APP, name: `${title()}'s Singular`, description: "Singular's screens in the chat.", mimeType: APP_TYPE }] : []), ...skills]
      },
      skills: async () => {
        const out: SkillEntry[] = []
        for (const k of await skillsFor(person, scope)) {
          // Only a skill in the shared format: a header whose name is the last part of its address.
          const text = textOf(k)
          const head = headerOf(text.toString("utf8"))
          if (!head.name || head.name !== k.name.split("/").at(-1) || !head.description) continue
          const at = (rel: string, data: Buffer) => ({ uri: `skill://${k.name}/${rel}`, digest: `sha256:${createHash("sha256").update(data).digest("hex")}`, size: data.length })
          const files = (k.files ?? []).flatMap((rel) => {
            const f = fileOf(k, rel)
            return f ? [at(rel, f)] : []
          })
          out.push({ uri: `skill://${k.name}/SKILL.md`, frontmatter: head, resources: [at("SKILL.md", text), ...files] })
        }
        return out
      },
      read: async (uri) => {
        if (uri.startsWith("skill://")) {
          try {
            // skill://<name> (and skill://<name>/SKILL.md, the skills extension's address) is the skill itself.
            const got = (await search(person, "", link, uri.slice(8).replace(/\/SKILL\.md$/, ""), scope)) as any
            return { contents: [{ uri, mimeType: "text/markdown", text: got.skill.text }] }
          } catch {
            throw new McpError(-32002, `There is no resource "${uri}".`)
          }
        }
        if ((uri !== APP && uri !== APP_BARE) || !ui()) throw new McpError(-32002, `There is no resource "${uri}".`)
        return { contents: [{ uri, mimeType: APP_TYPE, text: ui()!.chatPage(), _meta: { ui: appMeta() } }] }
      },
      events: async (method, params) => {
        try {
          return await events(method, params, person, scope)
        } catch (e: any) {
          throw new McpError(ErrorCode.InvalidParams, String(e?.message ?? e), { error: e?.code ?? serverText("server.agent.failed") })
        }
      },
      call: async (name, args, o) => {
        try {
          const r: Out | undefined =
            name === "search"
              ? await recorded(person, scope, "search", async () => ({ out: await search(person, args.words, link, args.read, scope) }))
              : name === "call"
                ? await call(person, args, link, scope)
                : name === "execute"
                  ? await recorded(person, scope, "execute", () => execute(person, args, link, scope, o.elicit), (r) => (args?.background ? (r.out as { job?: string })?.job : undefined))
                  : name === "show"
                    ? await recorded(person, scope, "show", () => show(person, args, link, scope))
                    : name === "screen"
                      ? await screenFor(person, args, scope)
                      : name === "opened"
                          ? { out: await onScreens.opened(screenOwner(person, scope), args) }
                          : name === "next"
                            ? { out: await onScreens.next(screenOwner(person, scope), args) }
                            : name === "embed"
                              ? embedFor()
                              : undefined
          if (r === undefined)
            throw new McpError(
              ErrorCode.InvalidParams,
              `There is no tool "${name}" here: there are search, execute and show. Every other tool is a plugin's, called from a program in execute; search finds it.`,
            )
          const structured = r.out !== null && typeof r.out === "object" && !Array.isArray(r.out) ? r.out : { result: r.out ?? null }
          return { content: [{ type: "text", text: r.text ?? JSON.stringify(r.out, null, 2) }, ...(r.items ?? [])], structuredContent: structured, isError: false, ...(r.meta ? { _meta: r.meta } : {}) }
        } catch (e: any) {
          if (e instanceof McpError) throw e
          const refusal = e?.name === "Refusal" ? { ok: false, error: e.code, message: e.message, ...(e.detail ? { detail: e.detail } : {}) } : { ok: false, error: "failed", message: String(e?.message ?? e) }
          // The lines that say what failed (a check's name and its error, say) go in the text too: it is what the agent reads.
          const lines = Array.isArray((refusal as any).detail?.lines) ? ((refusal as any).detail.lines as unknown[]).map(String) : []
          const text = `${refusal.error}: ${refusal.message}${lines.length ? `\n${lines.join("\n")}` : ""}`
          return { content: [{ type: "text", text }], structuredContent: refusal, isError: true }
        }
      },
    })
    /** One message, answered here (tests, and dev's own connection when it has the message in hand). */
    const rpc = (msg: any, person: Person, link = ctx.address(), apps = false, scope: Scope = WHOLE): Promise<any> => once(mcpServer(answersFor(person, link, scope), showsApps, apps), msg)
    /** The agent apps connected over the web: a session each, bound to the person and the link that signed in. */
    const sessions = new Sessions<{ person: Person; link?: string; address: string; scope: Scope }>((w) => answersFor(w.person, w.address, w.scope), showsApps, db)

    ctx.provide("connection", {
      audit: async () => {
        const links = await db().query<LinkRow>("select * from links where ends_at is null or ends_at > now() order by made_at")
        const all = (await signIns()?.connections()) ?? []
        const out = []
        for (const l of links) {
          const signedIn = all.filter((c) => c.link === l.id).length
          const keys = ((await signIns()?.keys({ link: l.id })) ?? []).length
          if (!l.name && !signedIn) continue
          out.push({ id: l.id, name: l.name, madeBy: (await people()?.person(l.made_by))?.name ?? l.made_by, reaches: describeScope(scopeOf(l)), wide: !l.plugins && !l.tools && !l.read_only && !l.limits?.services, signedIn, keys })
        }
        return out
      },
      who: (req, at) => bearer(req, at),
      rpc: (m, p, o) => rpc(m, p, ctx.address(), !!o?.apps, o?.scope ?? WHOLE),
      serve: (req, res, body, person) => sessions.handle(req, res, body, { person, address: ctx.address(), scope: WHOLE }),
      connected: connectedWithLinks,
      endFor,
      cutOff: async (member) => {
        const links = await db().query<{ id: string }>("delete from links where made_by = $1 returning id", [member])
        for (const l of links) await signIns()?.end({ link: l.id })
        await endFor(member)
        return { links: links.length }
      },
      runSaved,
      runOf: async (id) => {
        const r = await db().one<RunRow>("select * from runs where id = $1", [String(id)])
        if (!r) return undefined
        return {
          state: r.state,
          ...(r.state === "done" ? { result: r.answer } : {}),
          ...(r.state === "failed" ? { error: r.error } : {}),
          ...(r.logs?.length ? { logs: r.logs } : {}),
          toolCalls: (r.calls ?? []).length,
          startedAt: new Date(r.made_at).toISOString(),
          ...(r.ended_at ? { endedAt: new Date(r.ended_at).toISOString() } : {}),
        }
      },
      // A call from the person's own browser reaches what they do; an agent's, what its pass reaches (never more:
      // without one, no admin tools, as an agent app signed in with no link).
      scopeOf: (pass, via) => (via === "person" && !pass ? WHOLE : ((pass?.scope as Scope | undefined) ?? {})),
      passes: async (member) =>
        (await db().query<LinkRow>("select * from links where made_by = $1 and name is not null and (ends_at is null or ends_at > now()) order by made_at", [member])).map((l) => ({ id: l.id, name: l.name!, runsAs: l.runs_as ?? {}, locks: l.limits?.logins ?? {} })),
      passChoices: (person) => passChoices(person),
    } satisfies ConnectionApi)

    /** The tools a plugin opens to users (places.users, and what anyone may use: places.public), by full name. */
    const userTools = () => {
      const out: string[] = []
      for (const p of ctx.plugins()) {
        if (p.state !== "running" || !p.dir) continue
        let places: any = {}
        try {
          places = readManifest(p.dir, { base: p.from === "base" }).places ?? {}
        } catch {}
        for (const t of [...(places.users?.tools ?? []), ...(places.public?.tools ?? [])]) out.push(`${p.name}.${t}`)
      }
      return [...new Set(out)]
    }
    // A user's own agent, through the Site's agent door (Users checks its pass): search, execute and show, as them.
    ctx.provide("user-agent", {
      serveUser: (req: http.IncomingMessage, res: http.ServerResponse, body: unknown, person: Person, address: string, grantId: string) => {
        const tools = userTools()
        const scope: Scope = { grant: { id: grantId, user: true }, name: "Your agent", tools, plugins: [...new Set(tools.map((t) => t.split(".")[0]!))] }
        return sessions.handle(req, res, body, { person, address, scope })
      },
    })

    // ---------- the standard sign-in for agents ----------
    // The sign-in engine (Members) is the authorization server: its OAuth provider registers apps, reads client ID
    // documents, asks the person ("Let it in?", below) and gives tokens. Each token's consent names the agent link it
    // went through, so a token carries what it may reach. This plugin is the protected resource: /mcp, and each
    // link's own address /mcp/l/<id>.
    signIns()?.onLinks(async (id) => (/^(client|connector):/.test(id) ? !!(await clients()?.connector(id.slice(id.indexOf(":") + 1))) : !!(await linkRow(id))))
    const resourceMeta = async (res: http.ServerResponse, resource: string) =>
      sendJson(res, 200, { resource, authorization_servers: [(await signIns()?.issuer()) ?? ctx.address()], scopes_supported: ["offline_access"], bearer_methods_supported: ["header"], resource_name: `${title()}'s Singular` }, cors)
    ctx.route("/.well-known/oauth-protected-resource", async (req, res, url) => {
      if (req.method !== "GET") return false
      const b = base(req)
      if (url.pathname === "/.well-known/oauth-protected-resource" || url.pathname === "/.well-known/oauth-protected-resource/mcp") return resourceMeta(res, `${b}/mcp`)
      const named = /^\/\.well-known\/oauth-protected-resource\/mcp\/l\/([A-Za-z0-9_-]+)$/.exec(url.pathname)
      if (named) return resourceMeta(res, `${b}/mcp/l/${named[1]}`)
      const conn = /^\/\.well-known\/oauth-protected-resource\/mcp\/([a-z][a-z0-9-]{0,39})$/.exec(url.pathname)?.[1]
      if (conn && (await clients()?.connector(conn))) return resourceMeta(res, `${b}/mcp/${conn}`)
      return false
    })

    ctx.route("/mcp", async (req, res, url) => {
      const b = base(req)
      if (req.method === "OPTIONS") {
        res.writeHead(204, { ...cors, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id" })
        res.end()
        return true
      }
      // A file a tool answered with, by its short-lived link: only for 15 minutes, read as its plugin.
      const fm = /^\/mcp\/file\/([A-Za-z0-9_-]{20,40})$/.exec(url.pathname)
      if (fm && req.method === "GET") {
        const l = await db().one<{ plugin: string; handle: string; member: string; kind: string; scope: Scope }>("select plugin, handle, member, kind, scope from file_links where token = $1 and ends_at > now()", [fm[1]!])
        const person = l?.kind === "user" ? await ctx.need<{ person: (id: string) => Promise<Person | undefined> }>("users")?.person(l.member) : l ? await people()?.person(l.member) : undefined
        const got = l && person && await liveGrant(person.id, l.scope) && await mayUsePlugin(person, l.plugin) ? await ctx.need<StorageApi>("storage")?.fileStream(l.plugin, l.handle, person) : undefined
        if (!got) return sendJson(res, 404, { error: "gone", message: serverText("server.agent.thatLinkHasEndedRunThe") })
        res.writeHead(200, { "content-type": got.type, "content-length": got.size, "content-disposition": `attachment; filename="${String(got.name).replace(/["\\\r\n]/g, "_")}"`, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" })
        await pipeline(got.stream, res)
        return true
      }
      // The engine asks the person to sign in first: Members' sign-in, then back to the authorization.
      if (url.pathname === "/mcp/sign-in" && req.method === "GET") return (await signIns()?.signInFirst(req, res, url.search)) ?? false
      if (url.pathname === "/mcp/consent") return consentPage(req, res, url)
      if (url.pathname === "/mcp/error" && req.method === "GET") {
        const why = url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? ""
        const unknown = url.searchParams.get("error") === "invalid_client"
        return sendState(res, { mark: title(), title: unknown ? serverText("server.agent.thisAppIsNotKnownHere") : serverText("server.agent.thatDidNotWork"), lead: serverText("server.agent.goBackToYourAgentApp", { value: why ? `${why.charAt(0).toUpperCase()}${why.slice(1).replace(/\.?$/, ".")} ` : "" }) }, 400, ctx.need<PagesApi>("pages"))
      }
      const viaLink = /^\/mcp\/l\/([A-Za-z0-9_-]+)$/.exec(url.pathname)?.[1]
      // A named connector (clients/<name>/client.json, kind connector): its own address, its own reach and words.
      const named = !viaLink ? /^\/mcp\/([a-z][a-z0-9-]{0,39})$/.exec(url.pathname)?.[1] : undefined
      const connector = named ? await clients()?.connector(named) : undefined
      if (named && !connector) return false
      if (url.pathname === "/mcp" || viaLink || connector) {
        // An agent app's own requests carry no Origin; a browser page from another site does, and is refused.
        if (req.headers.origin && !sameOrigin(req)) return sendJson(res, 403, { error: serverText("server.agent.thisAddressAnswersAgentAppsNot") })
        const wanted = connector ? `client:${connector.name}` : (viaLink ?? url.searchParams.get("link") ?? undefined)
        const who = await bearer(req, `${b}${url.pathname}`)
        const meta = connector ? `${b}/.well-known/oauth-protected-resource/mcp/${connector.name}` : wanted ? `${b}/.well-known/oauth-protected-resource/mcp/l/${wanted}` : `${b}/.well-known/oauth-protected-resource/mcp`
        // A sign-in through another link than this address names: sign in again, through this one. A client's token
        // (an app's, a station's) opens only its own door: never the agent connection, unless it is this connector's.
        if (!who || (wanted && who.scope.id !== wanted) || (!connector && who.client)) return sendJson(res, 401, { error: "invalid_token", error_description: "Sign in first." }, { ...cors, "www-authenticate": `Bearer resource_metadata="${meta}"` })
        const { person, scope } = who
        if (!["POST", "GET", "DELETE"].includes(req.method ?? "")) {
          res.writeHead(405, { allow: "POST, GET, DELETE", ...cors })
          res.end()
          return true
        }
        let msg: any
        if (req.method === "POST")
          try {
            msg = await readBody(req, 1024 * 1024)
          } catch {
            return sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: serverText("server.agent.theBodyMustBeJson") } }, cors)
          }
        // The SDK's Streamable HTTP transport, a session per connection (it remembers what the agent app can show).
        logActor(person.id)
        await sessions.handle(req, res, msg, { person, link: scope.id, address: b, scope }, cors)
        return true
      }
      return false
    })

    /** Whose token this is, and what its link (or client) reaches. A link that ended ends its tokens. */
    const clients = () => ctx.need<ClientsApi>("clients")
    const bearer = async (req: http.IncomingMessage, at?: string): Promise<Who | undefined> => {
      // A device's token comes as "DPoP <token>" with a proof made with its own key; everyone else's as "Bearer <token>".
      const m = /^(?:Bearer|DPoP)\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""))
      if (!m) return undefined
      const g = await signIns()?.grant(m[1]!)
      if (!g) return undefined
      // A key for a script: always through its one link (or its system client).
      if (g.key && !g.link) return undefined
      // A client's sign-in (a phone, a desktop, a station, a system, a connector): base:clients says who and what.
      if (g.link && /^(client|connector|device):/.test(g.link)) {
        const who = await clients()?.resolve(g, req, at)
        if (who && (g.tokenId || g.key)) who.scope.grant = { id: (g.tokenId ?? g.key)!, ...(g.key ? { key: true } : {}) }
        return who
      }
      if (g.link === "unpaired" || (!g.link && (await signIns()?.clients.isClient(g.client)))) return undefined
      let scope: Scope = {}
      if (g.link) {
        const l = await linkRow(g.link)
        if (!l) return undefined
        scope = scopeOf(l)
      }
      if (g.tokenId || g.key) scope.grant = { id: (g.tokenId ?? g.key)!, ...(g.key ? { key: true } : {}) }
      const person = await people()?.person(g.member)
      return person ? { person, scope, via: "agent" } : undefined
    }

    /**
     * "Let it in?": the engine's consent page. The person sees the app (by the name it registered, or its client ID
     * document's name and host) and, unless it came through a link made ahead, picks what it may reach. Their yes makes
     * that link; the engine records the consent with it, and every token it gives carries it.
     */
    const consentPage = async (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => {
      const s = signIns()
      const show = (state: PageState, status = 200) => sendState(res, { mark: title(), ...state }, status, ctx.need<PagesApi>("pages"))
      if (!s) return show({ title: serverText("server.agent.agentsCannotSignInHere"), lead: serverText("server.agent.membersIsNotOn") }, 404)
      const f = req.method === "POST" ? (sameOrigin(req) ? await readBody(req) : undefined) : { oauth_query: url.search.slice(1) }
      if (!f) return show({ title: serverText("server.agent.thatDidNotComeFromThis"), lead: serverText("server.agent.goBackToYourAgentApp2") }, 403)
      const query = String(f.oauth_query ?? "")
      const q = new URLSearchParams(query)
      const person = await s.member(req)
      if (!person) return s.signInFirst(req, res, `?${query}`)
      const clientId = q.get("client_id") ?? ""
      const known = await s.clientName(clientId)
      const doc = /^https:\/\//.test(clientId) ? ` (${new URL(clientId).host})` : ""
      const name = `${known ?? "An agent app"}${doc}`
      // Where the sign-in goes back to: said for every app not on this computer, with a warning when the app named
      // itself (it registered on its own), since a name is easy to borrow and the address is not.
      const back = (() => {
        try {
          const to = new URL(q.get("redirect_uri") ?? "")
          if (["localhost", "127.0.0.1", "[::1]"].includes(to.hostname)) return undefined
          const self = !doc
          return `After you allow it, you go back to ${to.host}.${self ? " The app gave itself its name: allow it only if you started this from an app you trust at that address." : ""}`
        } catch {
          return undefined
        }
      })()
      // One of the business's own clients (an app from clients/<name>/), or an agent app through a named connector:
      // it gets exactly what the owner let that client reach, and the person only says yes or no.
      const own = await clients()?.known(clientId)
      const conn = q
        .getAll("resource")
        .map((r) => /^https?:\/\/[^/]+\/mcp\/([a-z][a-z0-9-]{0,39})$/.exec(r)?.[1])
        .find(Boolean)
      const connector = conn ? await clients()?.connector(conn) : undefined
      if (conn && !connector) return show({ title: serverText("server.agent.thatConnectorIsNotOpen"), lead: serverText("server.agent.askWhoeverGaveYouTheAddress") }, 404)
      if (own || connector) {
        const what = own ? `${own.title} (${own.kind})` : name
        const reaches = own ? own.reaches : describeScope(connector!.scope)
        if (req.method === "GET")
          return show({
            title: connector ? serverText("agent.personConsent", { business: title() }) : serverText("server.agent.letInAsYou", { what }),
            lead: connector ? serverText("agent.personLead", { app: what, person: person.name, back: back ? ` ${back}` : "" }) : serverText("agent.clientLead", { person: person.name, business: title(), reaches }),
            form: { action: "/mcp/consent", hidden: { oauth_query: query }, fields: [], buttons: [{ label: serverText("server.agent.cancel"), name: "answer", value: "cancel", outline: true }, { label: serverText("server.agent.allow"), name: "answer", value: "allow" }] },
            foot: serverText("server.agent.youCanEndItAnyTime"),
          })
        const allow = f.answer === "allow"
        const r = await s.consent(req, { accept: allow, query, ...(allow ? { link: own ? `client:${own.name}` : `connector:${connector!.name}` } : {}) })
        if (!r.to) return show({ title: serverText("server.agent.thatDidNotWork"), lead: r.why ?? serverText("server.agent.startAgainFromTheApp") }, 400)
        return redirect(res, r.to)
      }
      // A link made ahead ("Office VM"): the agent gets exactly it. Else the person picks what it reaches.
      const linkId = q.getAll("resource").map(linkIn).find(Boolean)
      const named = linkId ? await linkRow(linkId) : undefined
      if (linkId && !named) return show({ title: serverText("server.agent.thatAgentLinkHasEnded"), lead: serverText("server.agent.askWhoeverGaveYouTheAddress2") }, 404)
      if (req.method === "GET")
        return show({
          title: serverText("agent.personConsent", { business: title() }),
          lead: serverText("agent.personLead", { app: name, person: person.name, back: back ? ` ${back}` : "" }),
          form: {
            action: "/mcp/consent",
            hidden: { oauth_query: query },
            fields: [],
            buttons: [
              { label: serverText("server.agent.cancel"), name: "answer", value: "cancel", outline: true },
              { label: serverText("server.agent.allow"), name: "answer", value: "allow" },
            ],
          },
          foot: serverText("server.agent.youCanEndItAnyTime2"),
        })
      const allow = f.answer === "allow"
      if (allow && (f.read_only === "yes" || Object.keys(f).some((k) => k.startsWith("p_") && f[k] === "yes")))
        return show({ title: serverText("agent.reconnect"), lead: serverText("agent.changedForm") }, 400)
      const link = !allow ? undefined : named ? named.id : await newLink(person.id, {})
      const r = await s.consent(req, { accept: allow, query, ...(link ? { link } : {}) })
      if (!r.to) return show({ title: serverText("server.agent.thatDidNotWork"), lead: r.why ?? serverText("server.agent.startAgainFromTheAgentApp") }, 400)
      return redirect(res, r.to)
    }
  },
})

const cors = { "access-control-allow-origin": "*", "access-control-expose-headers": "www-authenticate" }

function readVersion(): string {
  try {
    return JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "..", "package.json"), "utf8")).version
  } catch {
    return "0"
  }
}

export type { PluginCtx }

/** A tool as the function a program calls, with its input as a TypeScript type: tools.crm.add(input: { name: string }). */
export function signature(name: string, input: Schema | undefined): string {
  const dot = name.indexOf(".")
  const [p, t] = [name.slice(0, dot), name.slice(dot + 1)]
  const id = (x: string) => (/^[A-Za-z_$][\w$]*$/.test(x) ? `.${x}` : `[${JSON.stringify(x)}]`)
  const fn = `tools${id(p)}${id(t)}`
  if (!input || (input.type === "object" && !Object.keys(input.properties ?? {}).length)) return `${fn}()`
  const required = !!input.required?.length
  return `${fn}(input${required ? "" : "?"}: ${typeOf(input)})`
}

function typeOf(s: Schema | undefined): string {
  if (!s) return "unknown"
  if (s.enum) return s.enum.map((e) => JSON.stringify(e)).join(" | ")
  const one = (t: string): string => {
    switch (t) {
      case "object": {
        const props = Object.entries(s.properties ?? {})
        if (!props.length) return "Record<string, unknown>"
        const req = new Set(s.required ?? [])
        return `{ ${props.map(([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}${req.has(k) ? "" : "?"}: ${typeOf(v)}`).join("; ")} }`
      }
      case "array":
        return `${typeOf(s.items)}[]`
      case "integer":
        return "number"
      default:
        return t
    }
  }
  if (Array.isArray(s.type)) return s.type.map(one).join(" | ")
  return s.type ? one(s.type) : "unknown"
}

/** A tool's whole first sentence, for a list: up to its first full stop, never cut at a colon. */
function firstLine(about: string): string {
  const t = String(about ?? "").split("\n")[0]!
  const i = t.search(/\.(\s|$)/)
  const s = i > 0 ? t.slice(0, i + 1) : t
  return s.length > 400 ? s.slice(0, 400).replace(/\s+\S*$/, "") + "…" : s
}

