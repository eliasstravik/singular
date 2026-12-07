import { pipeline } from "node:stream/promises"
import type { StorageApi } from "../storage/index.ts"
import { serverText } from "../../src/i18n.ts"
// The Agent connection: one address for every agent app. An agent signs in once as its person with the standard
// sign-in for agents (OAuth 2.1 with PKCE, the app registering itself, as the Model Context Protocol asks: the
// sign-in engine's OAuth provider, in Members, with the "Let it in?" page here), and from then on it is that person: same role, same shares, same approvals. An agent sees three tools, the Code Mode way:
// search (tools as typed functions, skills, docs, screens), execute (a short JavaScript program, run in a sandbox,
// that calls the person's tools) and show. Everything else is a plugin's tool, called from a program (building a
// plugin too: the Plugins plugin's read_file, write_file, remove_file and save). The rest serve only Singular's own
// page in a chat (an MCP App), listed only to a chat app that says it shows such pages: call, screen, answer, opened,
// next and embed. An open screen's own tools (its app tools) reach an agent through search and execute too, as
// tools.screen.<name>, in every chat app: the screen says what it offers (opened) and picks up the calls (next).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import type http from "node:http"
import path from "node:path"
import { brand } from "../../src/brand.ts"
import { smallSecrets } from "../../src/vault.ts"
import { readConfig } from "../../src/config.ts"
import { type Db, type Person, plugin, type PluginCtx, Refusal, type Schema } from "../../src/index.ts"
import { readManifest, viewFiles } from "../../src/manifest.ts"
import { baseOf, type PageState, type PagesApi, readBody, redirect, sameOrigin, sendJson, sendState } from "../../src/page.ts"
import type { ApprovalsApi } from "../approvals/index.ts"
import type { AgentSignInApi, PeopleApi } from "../members/index.ts"
import type { UiApi } from "../ui/index.ts"
import { signStandard } from "../triggers/signature.ts"
import { LIMITS, runCode } from "./sandbox.ts"
import { programs, type SandboxApi } from "./programs.ts"
import { headerOf, pluginSkills, type Skill, skillFile, skillProblems } from "./skills.ts"
import { describe as describeScope, refused, type Scope, showsPage, showsPlugin, WHOLE } from "./scope.ts"
import { Screens } from "./screens.ts"
import { type Answers, ErrorCode, type Elicit, McpError, once, server as mcpServer, Sessions, type SkillEntry } from "./mcp.ts"
import { logActor } from "../../src/logline.ts"
import { claudeDomain, embedOrigin } from "../../src/embed.ts"
import { filesOrigin } from "../../src/filestore.ts"
import type { QueueApi } from "../../src/queue.ts"
/** The shared queue's names for background runs and event notices. */
const RUNS = "agent-runs"
const NOTICES = "agent-notices"

const ASKS = ["Send", "Spend", "Delete"]
const SKILL = path.join(import.meta.dirname, "skill.md")
const PKG = path.join(import.meta.dirname, "..", "..")
/** The one page a chat app shows Singular's screens in (an MCP App). */
const APP = "ui://singular/app"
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
  /**
   * Who a request's token (or key) is for, and what it reaches: an agent app's, a script's, or a client's (a phone,
   * a desktop, a station, a system). For the HTTP door and Live. `at` is the address it was sent to, for a device's
   * proof (DPoP).
   */
  who: (req: http.IncomingMessage, at?: string) => Promise<Who | undefined>
  /** Every agent link, what it reaches and who is signed in through it, for singular audit. */
  audit: () => Promise<{ id: string; name: string | null; madeBy: string; reaches: string; wide: boolean; signedIn: number; keys: number }[]>
}


/** Who a request's token is for: the person (a member, a user, or a device), what its link or client reaches, how its calls count. */
export type Who = { person: Person; scope: Scope; via: "person" | "agent"; client?: string; device?: { id: string; name: string; client: string; place: string | null } }

/** What base:clients offers the connection: the clients behind "client:<name>" and "device:<id>" sign-ins. */
export type ClientsApi = {
  resolve: (g: { member: string; link: string | null; client: string; key?: string; confirmation?: unknown }, req: http.IncomingMessage, at?: string) => Promise<Who | undefined>
  /** Is this a connector the owner let in (its own address, /agent/<name>)? */
  connector: (name: string) => Promise<{ name: string; title: string; words?: string; skills?: string[]; scope: Scope } | undefined>
  /** A Singular client (its client id), when this is one: its title and what it reaches, for the "Let it in?" page. */
  known: (clientId: string) => Promise<{ name: string; title: string; kind: string; reaches: string; approved: boolean } | undefined>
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

export default plugin({
  async stop() {
    halted = true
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
    type LinkRow = { as_person: boolean; id: string; name: string | null; made_by: string; plugins: string[] | null; read_only: boolean; tools: string[] | null; made_at: Date; ends_at: Date | null; runs_as: Record<string, string> | null }
    const scopeOf = (r: LinkRow): Scope => ({ asPerson: r.as_person, id: r.id, ...(r.name ? { name: r.name } : {}), ...(r.plugins ? { plugins: r.plugins } : {}), ...(r.read_only ? { readOnly: true } : {}), ...(r.tools ? { tools: r.tools } : {}), ...(r.runs_as ? { runsAs: r.runs_as } : {}) })
    const linkRow = async (id: unknown) => (typeof id === "string" && /^l_[A-Za-z0-9_-]{6,40}$/.test(id) ? db().one<LinkRow>("select * from links where id = $1 and (ends_at is null or ends_at > now())", [id]) : undefined)
    const newLink = async (by: string, o: { name?: string; ends?: Date; runsAs?: Record<string, string> }) => {
      const id = "l_" + randomBytes(12).toString("base64url")
      await db().query("insert into links (id, name, made_by, ends_at, runs_as, as_person) values ($1, $2, $3, $4, $5::jsonb, true)", [
        id, o.name ?? null, by, o.ends ?? null, o.runsAs ? JSON.stringify(o.runsAs) : null,
      ])
      return id
    }
    /** The link an agent app asks for: /agent/l/<id>, or ?link=<id>, in the address it connects to. */
    const linkIn = (u: string | undefined) => {
      if (!u) return undefined
      try {
        const x = new URL(u, "http://x")
        return /^\/agent\/l\/([A-Za-z0-9_-]+)$/.exec(x.pathname)?.[1] ?? x.searchParams.get("link") ?? undefined
      } catch {
        return undefined
      }
    }
    /** Each agent app signed in as this person, and each key: one row each, with its link and what that reaches. */
    const connectedWithLinks = async (member: string) => {
      const out = []
      for (const k of (await signIns()?.keys({ member })) ?? []) {
        const l = await db().one<LinkRow>("select * from links where id = $1", [k.link])
        out.push({ id: k.id, app: `Key: ${k.name}`, lastUsed: new Date(k.used_at ?? k.ends_at).toISOString(), link: l?.name ?? "a link that ended", reaches: l ? describeScope(scopeOf(l)) : "nothing", key: true, endsAt: new Date(k.ends_at).toISOString() })
      }
      for (const c of (await signIns()?.connections(member)) ?? []) {
        const l = c.link ? await db().one<LinkRow>("select * from links where id = $1", [c.link]) : undefined
        out.push({ id: c.id, app: c.name, lastUsed: new Date(c.last).toISOString(), link: l?.name ?? (l ? "made when it signed in" : "everything you can do"), reaches: describeScope(l ? scopeOf(l) : {}) })
      }
      return out
    }
    const linkAddress = (id: string) => `${ctx.address()}/agent/l/${id}`
    const admin = (p: Person) => p.role === "Owner" || p.role === "Admin"
    // ---------- events to agents ----------
    type Sub = { id: string; member: string; link: string | null; scope: Scope; address: string; secret: string; events: string[] | null; ends_at: Date; failures: number }
    /** What an agent can hear: an approval of its person's answered, a background run of theirs done, a plugin's event. */
    const EVENT_KINDS = [
      { name: "approval.answered", description: "An approval or question your person was asked is answered (and what it did)." },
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
      ctx.need<ApprovalsApi>("approvals")?.onAnswered((v) => void tell("approval.answered", { id: v.id, title: v.title, kind: v.kind, tool: v.tool, state: v.state, ...(v.outcome !== undefined ? { outcome: v.outcome } : {}) }, async (s) => s.member === v.asker && (!s.scope.plugins || showsPlugin(s.scope, v.tool.split(".")[0]!))))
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

    ctx.tool("connections", {
      does: "View",
      about: "Your agent apps (each sign-in, its link, what it reaches, last use) and the agent links made ahead of time (yours; owners and admins see all).",
      run: async (_i, c) => {
        const rows = await db().query<LinkRow>(`select * from links where name is not null and (ends_at is null or ends_at > now())${admin(c.person) ? "" : " and made_by = $1"} order by made_at`, admin(c.person) ? [] : [c.person.id])
        const ppl = people()
        const links = []
        for (const r of rows) links.push({ id: r.id, name: r.name, address: linkAddress(r.id), reaches: describeScope(scopeOf(r)), madeBy: (await ppl?.person(r.made_by))?.name ?? "someone who left", ...(r.ends_at ? { endsAt: new Date(r.ends_at).toISOString() } : {}) })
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
        },
        required: ["name"],
      },
      asks: true,
      activity: (i: any) => serverText("server.agent.madeTheAgentLink", { name: i.name }),
      run: async (i: any, c) => {
        if (c.person.role === "Guest") throw new Refusal("not_allowed", serverText("server.agent.guestsDoNotMakeAgentLinks"))
        const name = String(i?.name ?? "").trim().slice(0, 60)
        if (!name) throw new Refusal("bad_input", serverText("server.agent.giveTheLinkANameLike"))
        const days = i?.days === undefined ? undefined : Number(i.days)
        if (days !== undefined && !(days >= 1 && days <= 3650)) throw new Refusal("bad_input", serverText("server.agent.daysIsFromTo"))
        const runsAs: Record<string, string> = {}
        for (const [k, v] of Object.entries((i?.runsAs ?? {}) as Record<string, unknown>)) if (typeof v === "string" && v.trim()) runsAs[k] = v.trim()
        const id = await newLink(c.person.id, { name, runsAs, ...(days ? { ends: new Date(Date.now() + days * 86_400_000) } : {}) })
        const r = (await linkRow(id))!
        return { id, name, address: linkAddress(id), reaches: describeScope(scopeOf(r)), add: `Give your agent app this address; it signs in once in the browser and reaches only that.` }
      },
    })
    ctx.tool("make_key", {
      does: "Edit",
      about: "A key for a script, a CI job or a device that cannot sign in in a browser: tied to one agent link made ahead (link: its id), it acts as you through that link only. Shown once, kept only as a hash, ends after days (90 unless set, at most 365).",
      input: { type: "object", properties: { link: { type: "string", description: "The id of an agent link made ahead (make_link)." }, name: { type: "string", description: 'What uses it, like "CI" or "Phone".' }, days: { type: "integer" } }, required: ["link", "name"] },
      asks: true,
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
          'Run a short JavaScript program as the signed-in person: an async function that calls the business\'s tools and returns only what you need. Each tool is a typed function, as search shows it: `tools.<plugin>.<tool>(input)` (or `call("plugin.tool", input)`). One tool is one line: `async () => tools.notes.add({ text: "Hi" })`. Chain, loop and filter in the program; `console.log` goes to logs. A tool that sends, spends or deletes answers `{ waitingForApproval: true, id }` instead of running: the person says yes, then Singular runs it; `approval(id)` reads how it went. A tool that asks the person something answers `{ waitingForAnswer: true, id, question, fields }`: the person answers on the card or on Approvals, then Singular runs it with their answer; `approval(id)` reads that too. Return a file a tool gave (its { handle, name, type }) and it comes back as a picture or sound you can take in, or a link for other files. A refused call throws an error with `code`, `message` and `detail` (failed_check: `detail.lines`). It runs in a sandbox with no network, files or modules, for at most 5 minutes, 1,000 tool calls and 64 MB; an answer past 24,000 characters is cut. Longer work: send `background: true` to get `{ job }` at once, and read it later with `job(id)` in another program (its state, answer and logs); a background run goes on for up to an hour, also across a restart.',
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
          "Show a screen to the person, in the chat where it shows screens (an MCP App): Approvals, Plugins, a Settings section (members, accounts, system, activity), or one of a plugin's screens. Actions in it run as the person. Where a screen cannot be shown here, it answers with a short text and a link to open.",
        inputSchema: {
          type: "object",
          properties: { view: { type: "string", description: '"approvals", "plugins", "members", "settings"; or plugin.view, or just the plugin for its first screen, like "notes" or "notes.list". A wrong name answers with the list.' }, input: { type: "object", additionalProperties: true } },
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
          properties: { tool: { type: "string" }, input: { type: "object", additionalProperties: true }, id: { type: "string" } },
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
        name: "answer",
        title: serverText("server.agent.answerAnApproval"),
        description: "For the approval card in the chat only: the person's own Approve or Decline. It needs the card's own key, which agents never get.",
        inputSchema: { type: "object", properties: { id: { type: "string" }, yes: { type: "boolean" }, key: { type: "string" }, values: { type: "object", additionalProperties: { type: "string" } }, standing: { type: "object", properties: { perRun: { type: "number" }, perMonth: { type: "number" } }, required: ["perRun", "perMonth"] } }, required: ["id", "yes", "key"] },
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

    // The key approval cards are signed with: kept by the vault, which signs; never in the database or a backup.
    const small = smallSecrets(ctx.dataDir)
    let cardReady: Promise<void> | undefined
    const cardKey = async (approval: string, member: string) => {
      cardReady ??= (async () => {
        // One kept in the database by an older version moves to the vault, and leaves the table.
        const old = await db().one<{ value: string }>("select value from secrets where name = 'card'")
        if (old?.value && !(await small.has("card"))) await small.set("card", old.value)
        if (old) await db().query("delete from secrets where name = 'card'")
        await small.make("card", "key")
      })().catch((e) => {
        cardReady = undefined
        throw e
      })
      await cardReady
      return (await small.mac("card", Buffer.from(`${approval}:${member}`)))!.toString("base64url")
    }
    const ui = () => ctx.need<UiApi>("ui")

    // A user's own agent: its scope already holds it to the tools opened to users; Share is the team's.
    const mayUsePlugin = async (person: Person, plugin: string) => !(await ctx.need<{ isOff: (name: string) => Promise<boolean> }>("plugins")?.isOff(plugin)) && (person.kind === "user" ? true : ((await people()?.mayUse(person, plugin)) ?? true))

    /** Every skill and doc this person may read through this link: its name, one line, where its text is. */
    const skillsFor = async (person: Person, scope: Scope): Promise<Skill[]> => {
      const known: Skill[] = []
      const add = (name: string, file: string, about: string) => void (fs.existsSync(file) && known.push({ name, about, file }))
      add("using-singular", SKILL, `How to use ${brand.name} through this connection: search, execute (programs that call tools), show, approvals and refusals.`)
      // The whole skill (set up, build, use, look after) and the docs, from the version this Singular runs.
      add("singular", path.join(PKG, "skill", "SKILL.md"), `Set up, build, use and look after ${brand.name}: deploy, backups, restore, update.`)
      const docs = path.join(PKG, "docs")
      if (fs.existsSync(docs)) for (const f of fs.readdirSync(docs).sort()) if (f.endsWith(".md") && f !== "README.md") add(`docs/${f.replace(/\.md$/, "")}`, path.join(docs, f), `${brand.name}'s docs: ${fs.readFileSync(path.join(docs, f), "utf8").split("\n")[0]!.replace(/^#\s*/, "")}.`)
      // A user's agent reads how to use the connection, and nothing of how the business is built.
      if (person.kind === "user") return known.slice(0, 1)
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
        if (s > 0) tools.push({ s, tool: { name: t.name, use: signature(t.name, t.input), does: t.does, about: t.about, ...(ASKS.includes(t.does) || t.asks ? { asks: "The person says yes first, every time: it answers { waitingForApproval, id }." } : {}), input: t.input ?? { type: "object", properties: {} } } })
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
        if (k) return { skill: { name: k.name, about: k.about, text: fs.readFileSync(k.file, "utf8"), ...(k.files?.length ? { files: k.files } : {}) } }
        // One of a skill's other files: "<plugin>/<skill>/<path>".
        const owner = known.filter((x) => x.dir && name.startsWith(`${x.name}/`)).sort((a, b) => b.name.length - a.name.length)[0]
        const file = owner && skillFile(owner, name.slice(owner.name.length + 1))
        if (file) return { skill: { name, about: `A file of the skill ${owner!.name}.`, text: fs.readFileSync(file, "utf8") } }
        throw new Refusal("bad_input", serverText("server.agent.thereIsNoSkillOrDoc", { read, value: known.map((x) => x.name).join(", ") }))
      }
      // A skill or doc matches on its name and line first; on its text only when every word is in it.
      const skills = known
        .map((k) => {
          if (!want.length) return { s: 1, k }
          const head = score(k.name, k.about)
          const body = fs.readFileSync(k.file, "utf8").toLowerCase()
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
        tools: want.length ? tools.slice(0, 40).map((x) => x.tool) : tools.map((x) => ({ name: x.tool.name, does: x.tool.does, about: firstLine(x.tool.about), ...((x.tool as any).asks ? { asks: true } : {}) })),
        skills,
        screens,
        note: `Run tools with execute: async () => ${tools[0] ? tools[0].tool.use.replace(/\(input[^)]*\).*$/, "(…)") : "tools.<plugin>.<tool>(input)"}. Show a screen with show({ view }).${skills.length ? ` For a skill's or doc's whole text: search({ read: "${skills[0]!.name}" }).` : ""}`,
        web: link,
      }
    }

    /**
     * Run an agent's program in the sandbox, as the person. Each tool it calls goes through call below (every guard;
     * a send, spend or delete waits for the person's yes). The chat gets the first approval's card, or the screen of
     * the one tool a one-tool program called.
     */
    const execute = async (person: Person, args: any, link: string, scope: Scope, elicit?: Elicit): Promise<Out> => {
      if (args?.background) return { out: await background(person, String(args?.code ?? ""), link, scope) }
      const ran: Out[] = []
      const waiting: { id: string; tool: string; message: string }[] = []
      const r = await runCode(String(args?.code ?? ""), {
        call: async (tool, input) => {
          let o = await call(person, { tool, input }, link, scope)
          // A question mid-call, where the chat can ask it itself: asked there, and the call goes on with the answer.
          if ((o.out as any)?.waitingForAnswer && elicit) o = (await askInChat(person, o, elicit)) ?? o
          ran.push(o)
          const out = o.out as any
          if (out?.waitingForApproval || out?.waitingForAnswer) {
            waiting.push({ id: out.id, tool, message: out.message })
            return out
          }
          return out?.result
        },
        approval: async (id) => (await call(person, { id }, link, scope)).out,
        job: (id) => jobOf(person, id),
      })
      if (!r.ok) throw new Refusal(r.error.code as any, r.error.message, { ...((r.error.detail as object) ?? {}), ...(r.logs.length ? { logs: r.logs } : {}) })
      const out = { result: r.result, ...(r.logs.length ? { logs: r.logs } : {}), ...(waiting.length ? { waitingForApproval: waiting } : {}) }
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
      const meta = ran.find((o) => (o.out as any)?.waitingForApproval || (o.out as any)?.waitingForAnswer)?.meta ?? (ran.length === 1 ? ran[0]!.meta : undefined)
      return { out, ...(meta ? { meta } : {}), ...(keep.length ? { items: keep } : {}) }
    }

    /**
     * Ask a tool's question in the chat (MCP elicitation), one after another while it asks more. The person's answer
     * goes through Approvals as the card's would. Declined or closed: the card stays, as without the chat's question.
     */
    const askInChat = async (person: Person, o: Out, elicit: Elicit): Promise<Out | undefined> => {
      const approvals = ctx.need<ApprovalsApi>("approvals")
      if (!approvals) return undefined
      let q = o.out as { id: string; question: string; fields: { name: string; label: string; kind?: string; options?: string[]; required?: boolean }[] }
      const id = q.id
      for (let i = 0; i < 10; i++) {
        const fields = q.fields?.length ? q.fields : [{ name: "answer", label: q.question, kind: "text", required: true }]
        const properties = Object.fromEntries(
          fields.map((f) => [f.name, f.kind === "choice" && f.options?.length ? { type: "string", title: f.label, enum: f.options } : f.kind === "number" ? { type: "number", title: f.label } : { type: "string", title: f.label }]),
        )
        const required = fields.filter((f) => f.required !== false).map((f) => f.name)
        let got: Awaited<ReturnType<Elicit>>
        try {
          got = await elicit({ message: q.question, schema: { type: "object", properties, ...(required.length ? { required } : {}) } })
        } catch {
          return undefined
        }
        if (got.action !== "accept" || !got.content) return undefined
        const values = Object.fromEntries(Object.entries(got.content).map(([k, v]) => [k, String(v)]))
        const view = (await approvals.answer(id, person, true, "chat", values)) as any
        if (view.state === "waiting" && view.question) {
          q = { id, question: view.question.question, fields: view.question.fields ?? [] }
          continue
        }
        if (view.state === "done") return { out: { result: view.outcome?.result ?? view.outcome } }
        return { out: { result: view.outcome ?? view } }
      }
      return undefined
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
          "update runs set starts = starts + 1, claimed_at = now() where id = $1 and state = 'running' and (claimed_at is null or claimed_at < now() - interval '2 minutes') returning *",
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
        const recorded = [...(r.calls ?? [])]
        let at = 0
        const keep = async (rec: Recorded) => {
          if (halted) throw Object.assign(new Error("Singular is stopping: this run is picked up when it starts again."), { code: "not_running" })
          await db().query("update runs set calls = calls || $2::jsonb where id = $1", [id, JSON.stringify([rec])])
        }
        const ran = await runCode(r.code, {
          call: async (tool, input) => {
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
              const out = (await call(person, { tool, input }, r.link ?? "", r.scope)).out as any
              const value = out?.waitingForApproval || out?.waitingForAnswer ? out : out?.result
              await keep({ tool, input: key, value: value === undefined ? null : value })
              return value
            } catch (e: any) {
              const error = { code: typeof e?.code === "string" ? e.code : "failed", message: String(e?.message ?? e), ...(e?.detail !== undefined ? { detail: e.detail } : {}) }
              await keep({ tool, input: key, error })
              throw Object.assign(new Error(error.message), error)
            }
          },
          approval: async (aid) => (await call(person, { id: aid }, r.link ?? "", r.scope)).out,
          job: (jid) => jobOf(person, jid),
        }, { ...LIMITS, ms: LIMITS.backgroundMs })
        if (halted) return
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
      for (const r of await db().query<{ id: string }>("select id from runs where state = 'running' and (claimed_at is null or claimed_at < now() - interval '2 minutes') order by made_at")) await runLater(r.id)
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
          items.push({ type: "resource_link", uri: `${link}/agent/file/${token}`, name: got.name, mimeType: kind || "application/octet-stream", description: `${got.name}, ${got.size} bytes: a link for 15 minutes.` })
        }
      }
      return items
    }

    /** What `call` and `show` answer: what the agent reads, and for the chat's page only, what it draws (_meta). */
    type Out = { out: unknown; meta?: Record<string, unknown>; text?: string; items?: Item[] }

    /** A call a standing yes approved at once: its answer as if it had run straight away, or its refusal. */
    const ranUnderStanding = (card: { id: string; state: string; outcome?: unknown }) => {
      const o = card.outcome as any
      if (card.state === "done" && o?.ok) return { ok: true, result: o.result, approved: { id: card.id, standing: true } }
      throw new Refusal((o?.error as any) ?? "failed", String(o?.message ?? "It did not run."), o?.detail)
    }

    const call = async (person: Person, args: any, link: string, scope: Scope): Promise<Out> => {
      if (scope.grant || scope.id?.startsWith("l_")) {
        if (!(await liveGrant(person.id, scope))) throw new Refusal("not_allowed", "This connection has ended.")
        const current = scope.grant?.user ? await users()?.person(person.id) : await people()?.person(person.id)
        if (!current) throw new Refusal("not_allowed", "This person no longer has access.")
        person = current
      }
      if (args?.id && !args?.tool) {
        const a = await ctx.need<ApprovalsApi>("approvals")?.get(String(args.id), person)
        if (!a) throw new Refusal("bad_input", serverText("server.agent.thereIsNoApprovalOfYours", { id: args.id }))
        return { out: a.state === "waiting" ? { id: a.id, state: "waiting", message: serverText("server.agent.stillWaitingForToBeApproved", { tool: a.tool }) } : a }
      }
      const tool = String(args?.tool ?? "")
      const input = args?.input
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
      // What this agent link may reach: never admin; a narrow link only its plugins, tools, or views.
      if (known) {
        const no = refused(scope, tool, known.does)
        if (no) throw no
      }
      // Every check first (Share, the input), without running it.
      await ctx.call(tool, input, person, { dryRun: true, via: "agent", ...(scope.runsAs ? { as: scope.runsAs } : {}) })
      // A send, spend or delete asks; so does a tool that says it asks (a change to code, to who gets in, to where it runs).
      const asking = known?.asks ? await ctx.asking(tool, input, person) : undefined
      if (known && (ASKS.includes(known.does) || asking)) {
        const why = ASKS.includes(known.does) ? `${tool} ${known.does.toLowerCase()}s` : `${tool} changes something only the person decides`
        const approvals = ctx.need<ApprovalsApi>("approvals")
        if (!approvals) throw new Refusal("declined", serverText("server.agent.soThePersonSaysYesFirst", { why, config: brand.config }))
        const exact = asking?.input ?? input ?? {}
        const shown = input === undefined ? "" : ` ${JSON.stringify(input).slice(0, 300)}`
        const plain = known.about.replace(/\.$/, "")
        const id = await approvals.ask({ tool, input: exact, person, answeredBy: "self", via: "agent", kind: asking?.kind ?? (ASKS.includes(known.does) ? known.does : "Change"), title: asking?.title ?? shortTitle(known.about), about: asking?.about ?? `Your agent asks: ${plain} (${tool}${shown})`, ...(asking?.spend !== undefined ? { spend: asking.spend } : {}) })
        const card = await approvals.get(id, person)
        // Inside a standing yes of the person's: it ran at once, and this is its answer.
        if (card && card.state !== "waiting") return { out: ranUnderStanding(card) }
        return {
          out: {
            waitingForApproval: true,
            id,
            message: serverText("server.agent.thePersonSaysYesFirstWhere", { why, link, id }),
          },
          meta: { singular: { business: title(), approval: card, key: await cardKey(id, person.id), approvals: `${link}/approvals` } },
        }
      }
      let result: unknown
      try {
        result = await ctx.call(tool, input, person, { via: "agent", ...(scope.runsAs ? { as: scope.runsAs } : {}) })
      } catch (e: any) {
        // The tool asks the person something: the call waits for their answer, on the card or on Approvals.
        if (e?.code !== "needs_answer") throw e
        const approvals = ctx.need<ApprovalsApi>("approvals")
        if (!approvals) throw new Refusal("failed", serverText("server.agent.asksThePersonSomethingAndNothing", { tool, config: brand.config }))
        const out = await approvals.question(tool, input, person, "agent", e)
        const card = await approvals.get(out.id, person)
        return { out, meta: { singular: { business: title(), approval: card, key: await cardKey(out.id, person.id), approvals: `${link}/approvals` } } }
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

    /**
     * The card keys for what waits for this person's answer, for a screen in the chat (Approvals, a plugin's strip):
     * only that page gets them (in _meta, never the agent), so only the person's own click there answers.
     */
    const keysFor = async (person: Person) => {
      const approvals = ctx.need<ApprovalsApi>("approvals")
      const out: Record<string, string> = {}
      for (const a of (await approvals?.waiting(person)) ?? []) out[a.id] = await cardKey(a.id, person.id)
      return out
    }

    /** What show can put in front of this person: the frame's own pages, and each plugin's screens shared with them. */
    const showable = async (person: Person, scope: Scope) => {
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
      // The frame's own pages: "approvals", "plugins", "members", or "settings.members".
      const page = can.pages.find((x) => x.name === (name === "settings" && viewName ? viewName.replace(/^you$/, "settings") : name))
      if (page) {
        const url = `${link}${page.path}`
        const out = { text: `${page.title}: shown here where this chat shows screens; else open it at ${url}`, link: url, page: page.name, title: page.title, path: page.path }
        return { out, meta: ui() ? { singular: { business: title(), page, link: url, keys: await keysFor(person) } } : undefined, text: out.text }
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
        meta = { singular: { business: title(), screen: { ...sc, input: args?.input ?? {} }, link: url, keys: await keysFor(person) } }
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

    const answerCard = async (person: Person, args: any): Promise<Out> => {
      const id = String(args?.id ?? "")
      const want = await cardKey(id, person.id)
      const given = Buffer.from(String(args?.key ?? ""))
      if (given.length !== Buffer.from(want).length || !timingSafeEqual(given, Buffer.from(want))) throw new Refusal("not_allowed", serverText("server.agent.onlyThePersonSOwnClick"))
      const approvals = ctx.need<ApprovalsApi>("approvals")
      if (!approvals) throw new Refusal("no_such_tool", serverText("server.agent.nothingHereHoldsApprovalsAddBase", { config: brand.config }))
      const standing = args?.standing && typeof args.standing === "object" ? { perRun: Number(args.standing.perRun), perMonth: Number(args.standing.perMonth) } : undefined
      return { out: await approvals.answer(id, person, !!args?.yes, "chat", args?.values && typeof args.values === "object" ? args.values : undefined, standing) }
    }

    // ---------- the protocol ----------
    // The official MCP SDK answers every message (mcp.ts); here is what each one says, for a person through a link.
    const answersFor = (person: Person, link = ctx.address(), scope: Scope = WHOLE): Answers => ({
      name: `${title()} (${brand.name})`,
      version: readVersion(),
      instructions: `${title()}'s own app, built on ${brand.name}. You act as ${person.name} (${person.role})${scope.id ? `, through ${scope.name ? `the link "${scope.name}"` : "a link"} that reaches ${describeScope(scope)}` : ""}. Three tools: search finds tools (as typed functions), skills, docs and screens; execute runs a short JavaScript program that calls those tools as the person and returns only what you need (one tool: async () => tools.notes.add({ text: "Hi" })); show puts a screen in front of the person. A send, spend or delete waits for the person's yes.${scope.words ? ` ${scope.words}` : ""}`,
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
          const text = fs.readFileSync(k.file)
          const head = headerOf(text.toString("utf8"))
          if (!head.name || head.name !== k.name.split("/").at(-1) || !head.description) continue
          const at = (rel: string, data: Buffer) => ({ uri: `skill://${k.name}/${rel}`, digest: `sha256:${createHash("sha256").update(data).digest("hex")}`, size: data.length })
          const files = (k.files ?? []).flatMap((rel) => {
            const f = skillFile(k, rel)
            return f ? [at(rel, fs.readFileSync(f))] : []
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
        if (uri !== APP || !ui()) throw new McpError(-32002, `There is no resource "${uri}".`)
        return { contents: [{ uri: APP, mimeType: APP_TYPE, text: ui()!.chatPage(), _meta: { ui: appMeta() } }] }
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
              ? { out: await search(person, args.words, link, args.read, scope) }
              : name === "call"
                ? await call(person, args, link, scope)
                : name === "execute"
                  ? await execute(person, args, link, scope, o.elicit)
                  : name === "show"
                    ? await show(person, args, link, scope)
                    : name === "screen"
                      ? await screenFor(person, args, scope)
                      : name === "answer"
                        ? await answerCard(person, args)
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
          out.push({ id: l.id, name: l.name, madeBy: (await people()?.person(l.made_by))?.name ?? l.made_by, reaches: describeScope(scopeOf(l)), wide: !l.plugins && !l.tools && !l.read_only, signedIn, keys })
        }
        return out
      },
      who: (req, at) => bearer(req, at),
      rpc: (m, p, o) => rpc(m, p, ctx.address(), !!o?.apps, o?.scope ?? WHOLE),
      serve: (req, res, body, person) => sessions.handle(req, res, body, { person, address: ctx.address(), scope: WHOLE }),
      connected: connectedWithLinks,
      endFor,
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
    // went through, so a token carries what it may reach. This plugin is the protected resource: /agent, and each
    // link's own address /agent/l/<id>.
    signIns()?.onLinks(async (id) => (/^(client|connector):/.test(id) ? !!(await clients()?.connector(id.slice(id.indexOf(":") + 1))) : !!(await linkRow(id))))
    const resourceMeta = async (res: http.ServerResponse, resource: string) =>
      sendJson(res, 200, { resource, authorization_servers: [(await signIns()?.issuer()) ?? ctx.address()], scopes_supported: ["offline_access"], bearer_methods_supported: ["header"], resource_name: `${title()}'s Singular` }, cors)
    ctx.route("/.well-known/oauth-protected-resource", async (req, res, url) => {
      if (req.method !== "GET") return false
      const b = base(req)
      if (url.pathname === "/.well-known/oauth-protected-resource" || url.pathname === "/.well-known/oauth-protected-resource/agent") return resourceMeta(res, `${b}/agent`)
      const named = /^\/\.well-known\/oauth-protected-resource\/agent\/l\/([A-Za-z0-9_-]+)$/.exec(url.pathname)
      if (named) return resourceMeta(res, `${b}/agent/l/${named[1]}`)
      const conn = /^\/\.well-known\/oauth-protected-resource\/agent\/([a-z][a-z0-9-]{0,39})$/.exec(url.pathname)?.[1]
      if (conn && (await clients()?.connector(conn))) return resourceMeta(res, `${b}/agent/${conn}`)
      return false
    })

    ctx.route("/agent", async (req, res, url) => {
      const b = base(req)
      if (req.method === "OPTIONS") {
        res.writeHead(204, { ...cors, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id" })
        res.end()
        return true
      }
      // A file a tool answered with, by its short-lived link: only for 15 minutes, read as its plugin.
      const fm = /^\/agent\/file\/([A-Za-z0-9_-]{20,40})$/.exec(url.pathname)
      if (fm && req.method === "GET") {
        const l = await db().one<{ plugin: string; handle: string; member: string; kind: string; scope: Scope }>("select plugin, handle, member, kind, scope from file_links where token = $1 and ends_at > now()", [fm[1]!])
        const person = l?.kind === "user" ? await ctx.need<{ person: (id: string) => Promise<Person | undefined> }>("users")?.person(l.member) : l ? await people()?.person(l.member) : undefined
        const got = l && person && await liveGrant(person.id, l.scope) && await mayUsePlugin(person, l.plugin) ? await ctx.need<StorageApi>("storage")?.fileStream(l.plugin, l.handle, person) : undefined
        if (!got) return sendJson(res, 404, { error: "gone", message: serverText("server.agent.thatLinkHasEndedRunThe") })
        res.writeHead(200, { "content-type": got.type, "content-length": got.size, "content-disposition": `attachment; filename="${String(got.name).replace(/["\\\r\n]/g, "_")}"`, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "sandbox" })
        await pipeline(got.stream, res)
        return true
      }
      // The addresses agent apps were given before the sign-in engine took over: the same answers, from the engine.
      if (url.pathname === "/agent/authorize" && req.method === "GET") return redirect(res, `/sign-in/api/oauth2/authorize${url.search}`)
      if ((url.pathname === "/agent/token" || url.pathname === "/agent/register") && req.method === "POST") {
        const s = signIns()
        if (!s) return sendJson(res, 404, { error: "not_found", error_description: "Members is not on here." }, cors)
        return s.serve(req, res, url.pathname === "/agent/token" ? "/oauth2/token" : "/oauth2/register")
      }
      // The engine asks the person to sign in first: Members' sign-in, then back to the authorization.
      if (url.pathname === "/agent/sign-in" && req.method === "GET") return (await signIns()?.signInFirst(req, res, url.search)) ?? false
      if (url.pathname === "/agent/consent") return consentPage(req, res, url)
      if (url.pathname === "/agent/error" && req.method === "GET") {
        const why = url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? ""
        const unknown = url.searchParams.get("error") === "invalid_client"
        return sendState(res, { mark: title(), title: unknown ? serverText("server.agent.thisAppIsNotKnownHere") : serverText("server.agent.thatDidNotWork"), lead: serverText("server.agent.goBackToYourAgentApp", { value: why ? `${why.charAt(0).toUpperCase()}${why.slice(1).replace(/\.?$/, ".")} ` : "" }) }, 400, ctx.need<PagesApi>("pages"))
      }
      const viaLink = /^\/agent\/l\/([A-Za-z0-9_-]+)$/.exec(url.pathname)?.[1]
      // A named connector (clients/<name>/client.json, kind connector): its own address, its own reach and words.
      const named = !viaLink ? /^\/agent\/([a-z][a-z0-9-]{0,39})$/.exec(url.pathname)?.[1] : undefined
      const connector = named ? await clients()?.connector(named) : undefined
      if (named && !connector) return false
      if (url.pathname === "/agent" || viaLink || connector) {
        // An agent app's own requests carry no Origin; a browser page from another site does, and is refused.
        if (req.headers.origin && !sameOrigin(req)) return sendJson(res, 403, { error: serverText("server.agent.thisAddressAnswersAgentAppsNot") })
        const wanted = connector ? `client:${connector.name}` : (viaLink ?? url.searchParams.get("link") ?? undefined)
        const who = await bearer(req, `${b}${url.pathname}`)
        const meta = connector ? `${b}/.well-known/oauth-protected-resource/agent/${connector.name}` : wanted ? `${b}/.well-known/oauth-protected-resource/agent/l/${wanted}` : `${b}/.well-known/oauth-protected-resource/agent`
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
        .map((r) => /^https?:\/\/[^/]+\/agent\/([a-z][a-z0-9-]{0,39})$/.exec(r)?.[1])
        .find(Boolean)
      const connector = conn ? await clients()?.connector(conn) : undefined
      if (conn && !connector) return show({ title: serverText("server.agent.thatConnectorIsNotOpen"), lead: serverText("server.agent.askWhoeverGaveYouTheAddress") }, 404)
      if (own || connector) {
        if (own && !own.approved) return show({ title: serverText("server.agent.isWaitingForTheOwnerS", { title: own.title }), lead: serverText("server.agent.theOwnerLetsEachAppIn") }, 403)
        const what = own ? `${own.title} (${own.kind})` : name
        const reaches = own ? own.reaches : describeScope(connector!.scope)
        if (req.method === "GET")
          return show({
            title: connector ? serverText("agent.personConsent", { business: title() }) : serverText("server.agent.letInAsYou", { what }),
            lead: connector ? serverText("agent.personLead", { app: what, person: person.name, back: back ? ` ${back}` : "" }) : serverText("agent.clientLead", { person: person.name, business: title(), reaches }),
            form: { action: "/agent/consent", hidden: { oauth_query: query }, fields: [], buttons: [{ label: serverText("server.agent.cancel"), name: "answer", value: "cancel", outline: true }, { label: serverText("server.agent.allow"), name: "answer", value: "allow" }] },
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
            action: "/agent/consent",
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

/** An approval card's title from a tool's description: its first words as a short question, not the whole text. */
export function shortTitle(about: string): string {
  let t = String(about ?? "").split("\n")[0]!.trim()
  const cut = t.search(/[.:;,(]|\s[-–]\s/)
  if (cut > 0) t = t.slice(0, cut).trim()
  if (t.length > 60) t = t.slice(0, 60).replace(/\s+\S*$/, "") + "…"
  return `${t || "Go ahead"}?`
}
