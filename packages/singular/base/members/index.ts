// Members: the people of this business and who may use what. It signs people in through the sign-in engine
// (base/members/auth.ts: email and password with a second step for owners and admins, passkeys, a reset by mail; or a
// work account: Google, Microsoft or a company login), keeps invitation links, and checks Share before every tool call.
// Its pages are plain data, drawn with the kit by the UI plugin.
import type http from "node:http"
import qrcode from "qrcode-generator"
import { readConfig } from "../../src/config.ts"
import { type Format, serverPerson, serverText } from "../../src/i18n.ts"
import { logActor } from "../../src/logline.ts"
import { readManifest } from "../../src/manifest.ts"
import { smallSecrets, vaultClient } from "../../src/vault.ts"
import { type Db, type Person, plugin, type PluginCtx, Refusal, type Schema, type ToolDef } from "../../src/index.ts"
import { passkeyScript, withIp } from "../../src/auth-setup.ts"
import { cookies, ipOf, type PageState, type PagesApi, readBody, redirect, safeNext, sameOrigin, sendState } from "../../src/page.ts"
import { type AgentConnection, type AgentGrant, device, membersEngine, type MemberSession } from "./auth.ts"
import { DEV_OWNER_ID, GENERAL_WORDS, type Member, People, personOf, setupSecret } from "./people.ts"
import { Limiter, newId, otpauth, passwordProblem } from "./secrets.ts"

/** What Members offers the other plugins' code, as need("people"). */
export type PeopleApi = {
  /** Who is asking, from the browser's session; in dev a browser with none is the owner. */
  who: (req: http.IncomingMessage) => Promise<Person | undefined>
  person: (id: string) => Promise<Person | undefined>
  admins: () => Promise<Person[]>
  mayUse: (person: Person, plugin: string) => Promise<boolean>
  setMaker: (plugin: string, member: string) => Promise<void>
  onRemoved: (fn: (id: string) => Promise<void> | void) => void
  ownerLink: () => Promise<{ link: string; endsAt: string }>
  hasOwner: () => Promise<boolean>
  /** Whether this browser holds a session (in dev a browser without one is the owner, and has nothing to sign out of). */
  signedIn: (req: http.IncomingMessage) => Promise<boolean>
  /** Who made a plugin (for a plugin added from outside: who added it). */
  makerOf: (plugin: string) => Promise<Person | undefined>
  /** Whether the owner lets plugins be shared with anyone who has the link. */
  sharingOutside: () => Promise<boolean>
  /** A plugin's Share as plain data, for the code of other plugins (the Plugins page's rows): no rights checked. */
  shareOf: (plugin: string) => Promise<{ maker?: Person; general: "invited" | "business" | "link"; people: Person[] }>
  /** A member's email, for signing a commit with their name. */
  emailOf: (id: string) => Promise<string | undefined>
  /** Are a plugin's public pages open to anyone (Anyone with the link, and Sharing outside on)? */
  isPublic: (plugin: string) => Promise<boolean>
  /**
   * A session for the site inside a chat's page (an embedded site), from a one-time sign-in the chat's page handed it:
   * its Set-Cookie, a cookie of that chat only (Partitioned, SameSite=None, Secure), for a day.
   */
  embeddedSession: (member: string) => Promise<string | undefined>
  /** Set-Cookie lines that move a browser signed in before the sign-in engine to it, on the first page it opens. */
  carry?: (req: http.IncomingMessage) => Promise<string[]>
}

/** What Members offers the Agent connection, as need("agent-sign-in"): the engine's OAuth provider and keys. */
export type AgentSignInApi = {
  /** The engine's address as an authorization server (its issuer). */
  issuer: () => Promise<string>
  /** Whose an agent app's token, or a script's key, is, and the link it goes through. */
  grantLive: (member: string, id: string, key: boolean) => Promise<boolean>
  grant: (bearer: string) => Promise<AgentGrant | undefined>
  /** Serve one of the engine's agent addresses (the token, registering) for an address agent apps knew before. */
  serve: (req: http.IncomingMessage, res: http.ServerResponse, path: "/oauth2/token" | "/oauth2/register") => Promise<boolean>
  /** The engine asks the person to sign in: on to the sign-in (or the second step), then back to the authorization. */
  signInFirst: (req: http.IncomingMessage, res: http.ServerResponse, authorize: string) => Promise<boolean>
  /** The person on the "Let it in?" page, when signed in all the way. */
  member: (req: http.IncomingMessage) => Promise<Person | undefined>
  /** Their yes (with the link it goes through) or no: where the browser goes next, or why not. */
  consent: (req: http.IncomingMessage, i: { accept: boolean; query: string; link?: string }) => Promise<{ to?: string; why?: string }>
  /** An agent app's name, as it registered or as its client ID document says. */
  clientName: (clientId: string) => Promise<string | undefined>
  connections: (member?: string) => Promise<AgentConnection[]>
  end: (w: { connection?: string; member?: string; link?: string }) => Promise<number>
  makeKey: (member: string, link: string, name: string, days: number) => Promise<{ id: string; key: string; endsAt: string }>
  keys: (w: { link?: string; member?: string }) => Promise<{ id: string; name: string; member: string; link: string; ends_at: string; used_at: string | null }[]>
  removeKey: (id: string, member: string | null) => Promise<boolean>
  /** Sign-ins from before the move, carried over. */
  /** The Agent connection tells which agent links are live. */
  onLinks: (f: (id: string) => Promise<boolean>) => void
  /** Singular's own clients, as the engine knows them (base:clients keeps them in step with clients/<name>/client.json). */
  clients: {
    register: (c: { name: string; title: string; returns: string[]; browser: boolean; code: boolean; dpop: boolean }) => Promise<void>
    unregister: (name: string) => Promise<void>
    isClient: (id: string) => Promise<boolean>
    /** A code shown on a device, still waiting: which client asked. */
    pairLookup: (code: string) => Promise<{ id: string; client: string; ends: Date } | undefined>
    /** The person's yes or no to a code, with who its tokens are for ("device:<id>" or "client:<name>"). */
    pairAnswer: (req: http.IncomingMessage, code: string, accept: boolean, reference?: string) => Promise<{ ok: boolean; status: number; body: any }>
    /** End every sign-in through a reference ("client:<name>", "device:<id>"). */
    endReference: (reference: string) => Promise<void>
    /** A device's token must come with a fresh proof made with its own key: undefined when it holds, else why not. */
    checkDpop: (req: http.IncomingMessage, url: string, confirmation: unknown) => Promise<string | undefined>
  }
}

/** Agent apps call the engine's token and registration addresses from anywhere, without cookies. */
const AGENT_CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version", "access-control-expose-headers": "www-authenticate" }

/** Someone outside, on a plugin's public page: no member's rights. */
export const STRANGER: Person = { id: "outside", name: "Someone outside", role: "Guest" }

/** The work-account services the owner can switch on. */
export const WORK = {
  google: { title: "Google", service: "https://accounts.google.com" },
  microsoft: { title: "Microsoft", service: "https://login.microsoftonline.com/{directory}/v2.0" },
  company: { title: serverText("server.members.companyLogin"), service: "" },
} as const
export type WorkService = keyof typeof WORK

const WORK_COOKIE = "singular_work"
const TOO_MANY = () => serverText("server.members.tooManyTriesWaitMinutesOr")

export default plugin({
  async start(ctx) {
    const title = () => {
      try {
        return readConfig(ctx.root).name
      } catch {
        return "this Singular"
      }
    }
    // The sign-in limits, counted in this plugin's own table: they hold across a restart and across boxes.
    const limitsDb = lazyDb(ctx)
    // Wrong passwords: a hard stop per email and address together (10 in 15 minutes) and per address (50); per email
    // alone only a growing wait, so nobody can lock someone else out from another address.
    const byEmailAndIp = new Limiter(10, 15 * 60 * 1000, "email-ip", limitsDb)
    const byEmail = new Limiter(1_000_000, 15 * 60 * 1000, "email", limitsDb)
    const byIp = new Limiter(50, 15 * 60 * 1000, "ip", limitsDb)
    const byReset = new Limiter(10, 15 * 60 * 1000, "reset", limitsDb)
    const byCode = new Limiter(5, 10 * 60 * 1000, "code", limitsDb)
    const small = smallSecrets(ctx.dataDir)
    const p = new People(lazyDb(ctx), ctx.mode, { title, plugins: ctx.plugins, address: ctx.address, need: ctx.need }, small)
    const secure = () => ctx.address().startsWith("https:")
    /** A passkey belongs to a site's name: on a bare address (127.0.0.1) browsers refuse to make or use one. */
    const passkeysHere = () => {
      try {
        const h = new URL(ctx.address()).hostname
        return !/^\d+\.\d+\.\d+\.\d+$/.test(h) && !h.startsWith("[")
      } catch {
        return false
      }
    }
    const engine = membersEngine({
      db: limitsDb,
      liveDb: () => ctx.from<Db>("db"),
      small,
      address: () => ctx.address(),
      title,
      newId,
      prepareSecond: (id) => p.prepareSecond(id),
      mail: () => ctx.need<{ send: (to: string, m: { kind: "needed"; subject: string; text: string }) => Promise<{ queued: boolean }> }>("mail"),
      mode: ctx.mode,
    })
    p.engine = engine
    p.codesLeft = engine.recoveryCodesLeft

    /** This browser's session, and its member. */
    const sessionOf = async (req: http.IncomingMessage): Promise<(MemberSession & { member: Member }) | undefined> => {
      await p.start()
      const s = await engine.session(req)
      const member = s ? await p.get(s.userId) : undefined
      if (!s || !member) return undefined
      const lang = ctx.need<{ format: (o: { person: Person; accept?: string }) => Promise<Format> }>("language")
      if (lang) await serverPerson(member.id, (accept) => lang.format({ person: personOf(member), accept }))
      // A member whose role now needs the second step, signed in without it by a password: asked next time.
      return { ...s, member }
    }
    const installed = new Set<string>()
    const seen = new Map<string, number>()
    const who = async (req: http.IncomingMessage): Promise<Person | undefined> => {
      const s = await sessionOf(req)
      // The installed app says so on its calls: "Where you are signed in" then reads "…, installed app".
      if (s?.stage === "in" && !s.old && req.headers["x-singular-app"] === "installed" && !installed.has(s.id)) {
        installed.add(s.id)
        await limitsDb.query(`update "session" set device = device || ', installed app' where id = $1 and device not like '%, installed app'`, [s.id])
      }
      if (s?.stage === "in") {
        if (!s.old && Date.now() - (seen.get(s.id) ?? 0) > 60_000) {
          seen.set(s.id, Date.now())
          if (seen.size > 10_000) seen.clear()
          await limitsDb.query(`update "session" set "updatedAt" = now() where id = $1`, [s.id])
          await limitsDb.query("update members set seen_at = now() where id = $1", [s.member.id])
        }
        const person = personOf(s.member)
        logActor(person.id)
        return person
      }
      // In dev the person at the computer is the owner without signing in.
      if (ctx.mode === "dev" && !s) return p.person(DEV_OWNER_ID)
      return undefined
    }

    ctx.provide("places", {
      of: (member: string) => p.placesOf(member),
      // A station's place is a place of the business (a group marked as a place), not a member's.
      all: () => p.allPlaces(),
    })
    ctx.provide("people", {
      who,
      person: (id) => p.person(id),
      admins: async () => (await p.admins()).map(personOf),
      mayUse: (person, name) => p.mayUse(person, name),
      setMaker: (name, member) => p.setMaker(name, member),
      onRemoved: (fn) => p.onRemoved(fn),
      ownerLink: () => p.ownerLink(),
      hasOwner: async () => !!(await p.owner()),
      signedIn: async (req) => (await sessionOf(req))?.stage === "in",
      makerOf: async (name) => p.person((await p.share(name)).maker),
      sharingOutside: () => p.sharingOutside(),
      shareOf: async (name) => {
        const s = await p.share(name)
        const named = await p.named(name)
        return { maker: await p.person(s.maker), general: s.general, people: named.map(personOf) }
      },
      emailOf: async (id) => (await p.get(id))?.email || undefined,
      isPublic: (name) => p.isPublic(name),
      embeddedSession: async (id) => {
        const m = await p.get(id)
        if (!m || !secure()) return undefined
        return engine.signInAs(m.id, { device: "In a chat app", days: 1, embedded: true })
      },
      carry: (req) => engine.carry(req),
    } satisfies PeopleApi)

    // ---------- agents: the engine's OAuth provider, with the Agent connection's pages around it ----------
    /** One of the engine's agent addresses: called from anywhere, never with a browser's cookies. */
    const agentDoor = async (req: http.IncomingMessage, res: http.ServerResponse, path: string) => {
      for (const [k, v] of Object.entries(AGENT_CORS)) res.setHeader(k, v)
      if (req.method === "OPTIONS") {
        res.writeHead(204)
        res.end()
        return true
      }
      delete req.headers.cookie
      delete req.headers.origin
      req.url = `/sign-in/api${path}`
      await engine.handler(req, res)
      return true
    }
    const backTo = (authorize: string) => {
      const q = new URLSearchParams(authorize.split("?")[1] ?? "")
      for (const k of ["sig", "exp", "ba_iat", "ba_pl", "ba_param"]) q.delete(k)
      return `/sign-in/api/oauth2/authorize?${q}`
    }
    ctx.provide("agent-sign-in", {
      issuer: async () => String((await (await engine.authOf()).$context).baseURL).replace(/\/$/, ""),
      grantLive: async (member, id, key) => !!(await limitsDb.one(key
        ? `select 1 from apikey where id = $1 and "referenceId" = $2 and enabled and ("expiresAt" is null or "expiresAt" > now())`
        : `select 1 from "oauthAccessToken" a left join "oauthRefreshToken" r on r.id = a."refreshId"
           where a.id = $1 and a."userId" = $2 and a.revoked is null and a."expiresAt" > now()
           and (a."refreshId" is null or (r.id is not null and r.revoked is null))`, [id, member])),
      grant: (bearer) => engine.agentGrant(bearer),
      serve: (req, res, path) => agentDoor(req, res, path),
      signInFirst: async (req, res, authorize) => {
        const to = backTo(authorize)
        const s = await sessionOf(req)
        if (s && s.stage !== "in") return redirect(res, `/sign-in/${s.stage === "setup" ? "setup" : "second"}?next=${encodeURIComponent(to)}`)
        if (s) return redirect(res, to)
        // In dev the person at the computer is the owner without signing in: the engine gets a session for them.
        if (ctx.mode === "dev") return redirect(res, to, { "set-cookie": await engine.signInAs(DEV_OWNER_ID, { device: device(req.headers["user-agent"]) }) })
        return redirect(res, `/sign-in?next=${encodeURIComponent(to)}`)
      },
      member: async (req) => {
        const s = await sessionOf(req)
        return s?.stage === "in" ? personOf(s.member) : undefined
      },
      consent: async (req, i) => {
        const s = await sessionOf(req)
        if (!s || s.stage !== "in") return { why: "Sign in first, then connect again from the agent app." }
        const r = await engine.agentConsent(req, s, i)
        const to = r.body?.url ?? r.body?.redirect_uri ?? r.body?.redirectURI
        return r.ok && typeof to === "string" ? { to } : { why: String(r.body?.error_description ?? r.body?.message ?? "Start again from the agent app.") }
      },
      clientName: async (id) => (await limitsDb.one<{ name: string | null }>('select name from "oauthClient" where "clientId" = $1', [id]))?.name ?? undefined,
      connections: (member) => engine.agentConnections(member),
      end: (w) => engine.endAgents(w),
      makeKey: (member, link, name, days) => engine.makeKey(member, link, name, days),
      keys: (w) => engine.keys(w),
      removeKey: (id, member) => engine.removeKey(id, member),
      onLinks: (f) => engine.onLinks(f),
      clients: {
        register: (c) => engine.registerClient(c),
        unregister: (n) => engine.unregisterClient(n),
        isClient: (id) => engine.isClient(id),
        pairLookup: async (code) => (await engine.pairLookup(code)) ?? undefined,
        pairAnswer: async (req, code, accept, ref) => {
          // The person's own session answers; in dev the person at the computer is the owner without signing in.
          const s = await sessionOf(req)
          let cookie = String(req.headers.cookie ?? "")
          if (!s && ctx.mode === "dev") cookie = (await engine.signInAs(DEV_OWNER_ID, { device: "This computer" })).split(";")[0]!
          else if (!s || s.stage !== "in") return { ok: false, status: 401, body: { message: serverText("server.members.signInFirst") } }
          return engine.pairAnswer(cookie, ipOf(req), code, accept, ref)
        },
        endReference: (r) => engine.endReference(r),
        checkDpop: (req, url, c) => engine.checkDpop(req, url, c),
      },
    } satisfies AgentSignInApi)
    // Where an agent app finds how to sign in: the engine, as an authorization server (RFC 8414). At the root too, for
    // apps that look there.
    ctx.route("/.well-known/oauth-authorization-server", async (req, res, url) => {
      if (req.method !== "GET" || !["/.well-known/oauth-authorization-server", "/.well-known/oauth-authorization-server/sign-in/api", "/.well-known/oauth-authorization-server/agent"].includes(url.pathname)) return false
      return agentDoor(req, res, "/.well-known/oauth-authorization-server")
    })

    // Share, on every tool call: a plugin's tools answer only those it is shared with. Someone outside, on a public
    // page, reaches only the tools its manifest names for public pages, and only while those pages are open.
    ctx.guard(async (c) => {
      // Closed unless opened: a user (someone the business serves) runs only the tools a plugin's manifest names for
      // them (places.users), and never as anyone with a role.
      const kind = c.person.kind ?? "member"
      // A station on site acts as itself: only the tools a plugin opens to devices (places.devices).
      if (kind === "device" && c.via !== "public") {
        let tools: unknown[] = []
        try {
          tools = ((readManifest(c.plugin.dir, { base: c.plugin.from === "base" }).places ?? {}) as any).devices?.tools ?? []
        } catch {}
        if (!Array.isArray(tools) || !tools.includes(c.tool.slice(c.plugin.name.length + 1)))
          throw new Refusal("not_shared", serverText("server.members.isNotOpenToDevicesIts", { tool: c.tool }))
        if (c.plugin.from !== "base" && (await ctx.need<{ isOff?: (n: string) => Promise<boolean> }>("plugins")?.isOff?.(c.plugin.name))) throw new Refusal("not_shared", serverText("server.members.thisIsNotAvailable"))
        return
      }
      if (kind !== "member" && c.via !== "public") {
        let tools: unknown[] = []
        try {
          const places = (readManifest(c.plugin.dir, { base: c.plugin.from === "base" }).places ?? {}) as any
          // A user also reaches what is open to anyone (places.public.tools): signing in never takes a right away.
          tools = [...(Array.isArray(places.users?.tools) ? places.users.tools : []), ...(Array.isArray(places.public?.tools) ? places.public.tools : [])]
        } catch {}
        if (!tools.includes(c.tool.slice(c.plugin.name.length + 1)))
          throw new Refusal("not_shared", serverText("server.members.isNotOpenToUsersIts", { tool: c.tool }))
        if (c.plugin.from !== "base" && (await ctx.need<{ isOff?: (n: string) => Promise<boolean> }>("plugins")?.isOff?.(c.plugin.name))) throw new Refusal("not_shared", serverText("server.members.thisIsNotAvailable"))
        return
      }
      if (c.via === "public") {
        const gone = new Refusal("not_shared", serverText("server.members.thisPageIsNotAvailable"))
        if (c.plugin.from === "base" || !(await p.isPublic(c.plugin.name))) throw gone
        let tools: unknown
        try {
          tools = (readManifest(c.plugin.dir).places?.public as any)?.tools
        } catch {}
        if (!Array.isArray(tools) || !tools.includes(c.tool.slice(c.plugin.name.length + 1))) throw new Refusal("not_shared", serverText("server.members.isNotOpenToPeopleOutside", { tool: c.tool }))
        return
      }
      if (c.plugin.from === "base") return
      if (!(await p.mayUse(c.person, c.plugin))) throw await p.notShared(c.person, c.plugin)
    })

    for (const [name, def] of Object.entries(tools(p))) ctx.tool(name, def)

    // ---------- work accounts ----------
    // The business's own app entry at each service is kept by the vault, which sends people there and takes the
    // answer back: Singular only learns the email of who signed in.
    let workCache: { at: number; on: { service: WorkService; title: string; state: string; issuer: string }[] } | undefined
    const workOn = async (fresh = false) => {
      if (!fresh && workCache && Date.now() - workCache.at < 10_000) return workCache.on
      const v = vaultClient()
      let on: { service: WorkService; title: string; state: string; issuer: string }[] = []
      try {
        on = v
          ? (await v.keys())
              .filter((k) => k.kind === "work" && k.handle.startsWith("work-") && k.handle.slice(5) in WORK)
              .map((k) => ({ service: k.handle.slice(5) as WorkService, title: k.title, state: k.state, issuer: k.service }))
          : []
      } catch {}
      workCache = { at: Date.now(), on }
      return on
    }
    const backAddress = () => `${ctx.address()}/sign-in/work/back`
    const ownerOnly = (c: Person) => {
      if (c.role !== "Owner") throw new Refusal("not_allowed", serverText("server.members.onlyTheOwnerCanChangeThis"))
    }
    ctx.tool("work_accounts", {
      roles: ["Owner", "Admin"],
      does: "View",
      about: "Work accounts: which of Google, Microsoft and a company login people may sign in with, and the address each service sends people back to. Owners and admins.",
      run: async (_i, c) => {
        if (c.person.role !== "Owner" && c.person.role !== "Admin") throw new Refusal("not_allowed", serverText("server.members.workAccountsAreForTheOwner"))
        const on = await workOn(true)
        return {
          services: (Object.keys(WORK) as WorkService[]).map((s) => {
            const k = on.find((x) => x.service === s)
            return { service: s, title: k?.title ?? WORK[s].title, state: !k ? "Off" : k.state === "connected" ? "On" : "Waiting for its app entry", ...(k ? { issuer: k.issuer } : {}) }
          }),
          backAddress: backAddress(),
          mayChange: c.person.role === "Owner",
          vault: !!vaultClient(),
        }
      },
    })
    ctx.tool("work_setup", {
      roles: ["Owner"],
      does: "Edit", asks: true, activity: (i: any) => serverText("server.members.setUpSignInWith", { value: i.service ?? i.kind ?? "a work account" }),
      about:
        "Switch on a work account (owner only): gives a link, single use for 30 minutes, to open in the browser and type the business's own app entry there (it goes to the vault). service: google, microsoft (with directory: the directory's own ID) or company (with issuer: the company login's address, and a title).",
      input: obj({ service: { type: "string", enum: Object.keys(WORK) }, directory: { type: "string" }, issuer: { type: "string" }, title: { type: "string" } }, ["service"]),
      run: async (i, c) => {
        ownerOnly(c.person)
        const v = vaultClient()
        if (!v) throw new Refusal("failed", serverText("server.members.theVaultIsNotRunningSo"))
        const s = i.service as WorkService
        let service: string = WORK[s].service
        let name: string = WORK[s].title
        if (s === "microsoft") {
          const d = String(i.directory ?? "").trim().toLowerCase()
          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(d)) throw new Refusal("bad_input", serverText("server.members.microsoftNeedsYourDirectorySOwn"))
          service = service.replace("{directory}", d)
        }
        if (s === "company") {
          let u: URL
          try {
            u = new URL(String(i.issuer ?? "").trim())
          } catch {
            throw new Refusal("bad_input", serverText("server.members.sayTheCompanyLoginSAddress"))
          }
          const local = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname)
          if (u.protocol !== "https:" && !(local && u.protocol === "http:")) throw new Refusal("bad_input", serverText("server.members.theCompanyLoginSAddressStarts"))
          service = u.href.replace(/\/$/, "")
          name = String(i.title ?? "").trim().slice(0, 40) || name
        }
        const link = await v.link({ handle: `work-${s}`, kind: "work", title: name, service, allow: [new URL(service).host], mark: title(), address: ctx.address() })
        workCache = undefined
        return { link: link.link, endsAt: link.endsAt, backAddress: backAddress(), note: `Open the link in the browser and type the app entry there. At ${name}, the address to send people back to is ${backAddress()}.` }
      },
    })
    ctx.tool("work_off", {
      roles: ["Owner"],
      does: "Edit", activity: (i: any) => serverText("server.members.switchedSignInWithOff", { value: i.service ?? i.kind ?? "a work account" }),
      about: "Switch a work account off (owner only): its button leaves the sign-in page and the vault forgets its app entry.",
      input: obj({ service: { type: "string", enum: Object.keys(WORK) } }),
      run: async (i, c) => {
        ownerOnly(c.person)
        const v = vaultClient()
        if (!v) throw new Refusal("failed", serverText("server.members.theVaultIsNotRunning"))
        await v.remove(`work-${i.service}`)
        workCache = undefined
        return { service: i.service, state: "Off" }
      },
    })

    // ---------- pages ----------
    const pages = () => ctx.need<PagesApi>("pages")
    const show = (res: http.ServerResponse, state: PageState, status = 200, headers: Record<string, string | string[]> = {}) => sendState(res, { mark: title(), ...state }, status, pages(), headers)
    const next = (u: URL | Record<string, any>) => {
      return safeNext(u instanceof URL ? u.searchParams.get("next") : u.next, "/")
    }
    const nextField = (n: string): Record<string, string> => (n !== "/" ? { next: n } : {})
    const afterSignIn = (res: http.ServerResponse, s: { cookies: string[]; stage: string }, to: string) =>
      redirect(res, s.stage === "in" ? to : `/sign-in/${s.stage === "second" ? "second" : "setup"}${to !== "/" ? `?next=${encodeURIComponent(to)}` : ""}`, { "set-cookie": s.cookies })

    const signInPage = async (res: http.ServerResponse, to: string, error?: string, status = 200, headers: Record<string, string | string[]> = {}) => {
      const owner = ctx.mode === "real" && !(await p.owner())
      return show(
        res,
        {
          title: serverText("server.members.signInTo", { title: title() }),
          lead: owner ? serverText("server.members.thisSingularHasNoOwnerYet") : undefined,
          error,
          form: {
            action: "/sign-in",
            hidden: nextField(to),
            fields: [
              { name: "email", type: "email", label: serverText("server.members.email"), autocomplete: "username", required: true },
              { name: "password", type: "password", label: serverText("server.members.password"), autocomplete: "current-password", required: true },
            ],
            buttons: [{ label: serverText("server.members.signIn") }],
          },
          foot: serverText("server.members.forgotItGetAResetLink", { title: title() }),
          alt: [...(passkeysHere() ? [{ href: `/sign-in/passkey${to !== "/" ? `?next=${encodeURIComponent(to)}` : ""}`, label: serverText("server.members.useAPasskey") }] : []), ...(await workOn())
            .filter((w) => w.state === "connected")
            .map((w) => ({ href: `/sign-in/work/${w.service}${to !== "/" ? `?next=${encodeURIComponent(to)}` : ""}`, label: serverText("server.members.continueWith", { title: w.service === "company" ? w.title.replace(/^Company login$/, "your company login") : w.title }) }))],
        },
        status,
        headers,
      )
    }

    const SECOND_FOOT = () => serverText("server.members.ownersAndAdminsDoThisStep")
    const SETUP_FOOT = () => serverText("server.members.nextMakeYourRecoveryCodesIn")

    const secondPage = async (res: http.ServerResponse, m: Member, setup: boolean, to: string, error?: string) => {
      let qr: PageState["qr"]
      const secret = setup && m.second_secret ? await setupSecret(small, m.id) : undefined
      if (secret) {
        const q = qrcode(0, "M")
        q.addData(otpauth(secret, m.email, title()))
        q.make()
        qr = { svg: q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }), key: secret.replace(/(.{4})/g, "$1 ").trim() }
      }
      return show(
        res,
        {
          title: setup ? serverText("server.members.setUpYourSecondStep") : serverText("server.members.oneMoreStep"),
          lead: setup ? serverText("server.members.ownersAndAdminsSignInWith") : serverText("server.members.enterTheDigitsFromYourCode"),
          error,
          qr,
          form: {
            action: `/sign-in/${setup ? "setup" : "second"}`,
            hidden: nextField(to),
            fields: [setup ? { name: "code", label: serverText("server.members.code"), code: true, autocomplete: "one-time-code", required: true, autofocus: true } : { name: "code", label: serverText("server.members.code"), autocomplete: "one-time-code", required: true, autofocus: true }],
            buttons: [{ label: setup ? serverText("server.members.turnItOn") : serverText("server.members.continue") }],
          },
          foot: setup ? SETUP_FOOT() : SECOND_FOOT(),
        },
        error ? 400 : 200,
      )
    }

    const expired = (res: http.ServerResponse) =>
      show(
        res,
        {
          title: serverText("server.members.thisLinkNoLongerWorks"),
          lead: serverText("server.members.itWasUsedAlreadyOrIs"),
          link: { href: "/sign-in", label: serverText("server.members.goToSignIn") },
        },
        410,
      )

    const linkPage = async (res: http.ServerResponse, t: string, l: Record<string, any>, error?: string, given: Record<string, any> = {}) => {
      const pw = { name: "password", type: "password", label: serverText("server.members.chooseAPassword"), autocomplete: "new-password", minlength: 12, required: true }
      const status = error ? 400 : 200
      const action = `/join/${t}`
      if (l.kind === "invite")
        return show(
          res,
          {
            title: serverText("server.members.invitedYouTo", { value: cap(l.madeBy ?? "an admin"), title: title() }),
            lead: serverText("server.members.chooseYourNameAndAPassword", { value: l.role === "Admin" ? "an Admin" : `a ${l.role}`, value1: l.madeBy ?? "they" }),
            error,
            form: {
              action,
              fields: [
                { name: "name", label: serverText("server.members.yourName"), autocomplete: "name", value: given.name ?? "", required: true },
                { name: "email", type: "email", label: serverText("server.members.email"), value: l.email, readonly: true, autocomplete: "username" },
                pw,
              ],
              buttons: [{ label: serverText("server.members.join", { title: title() }) }],
            },
          },
          status,
        )
      if (l.kind === "owner")
        return show(
          res,
          {
            title: serverText("server.members.youAreTheOwnerOf", { title: title() }),
            lead: serverText("server.members.chooseAPasswordThisLinkWorks"),
            error,
            form: { action, fields: [{ name: "email", type: "email", label: serverText("server.members.email"), autocomplete: "username", value: given.email ?? l.memberEmail ?? "", required: true }, pw], buttons: [{ label: serverText("server.members.open", { title: title() }) }] },
            foot: serverText("server.members.nextYouSetUpTheSecond"),
          },
          status,
        )
      return show(
        res,
        {
          title: serverText("server.members.chooseANewPassword"),
          lead: serverText("server.members.forThisLinkWorksOnce", { memberEmail: l.memberEmail }),
          error,
          form: { action, fields: [{ name: "email", type: "email", label: serverText("server.members.email"), value: l.memberEmail ?? "", readonly: true, autocomplete: "username" }, pw], buttons: [{ label: serverText("server.members.saveAndSignIn") }] },
        },
        status,
      )
    }

    const refused = (res: http.ServerResponse) => show(res, { title: serverText("server.members.thatDidNotComeFromThis"), lead: serverText("server.members.goBackAndTryAgain") }, 403)

    const withNext = (path: string, to: string) => `${path}${to !== "/" ? `?next=${encodeURIComponent(to)}` : ""}`
    const recoveryPage = (res: http.ServerResponse, codes: string[], to: string, cookies: string[] = []) =>
      show(
        res,
        {
          title: serverText("server.members.keepYourRecoveryCodes"),
          lead: serverText("server.members.eachOneSignsYouInOnce"),
          sections: [{ title: serverText("server.members.recoveryCodes"), rows: codes.map((c) => ({ title: c })) }],
          link: { href: to, label: serverText("server.members.iHaveKeptThem") },
        },
        200,
        cookies.length ? { "set-cookie": cookies } : {},
      )

    ctx.route("/sign-in", async (req, res, url) => {
      const path = url.pathname
      // The engine's own addresses: the passkey ceremony.
      if (path.startsWith("/sign-in/api/")) {
        const rest = path.slice("/sign-in/api".length)
        // Agent apps: the authorization (in the browser), the token and registering (from anywhere). The engine's
        // other agent addresses (consent, managing apps) are only ever called from Singular's own pages.
        if (rest === "/oauth2/authorize" && req.method === "GET") {
          // The engine answers a request it cannot take (an unknown app, a document that names another) in JSON; a
          // person in a browser gets a page that says why instead.
          const headers = new Headers()
          for (const [k, v] of Object.entries(withIp(req).headers)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) headers.append(k, x)
          const r = await engine.webAuth(new Request(new URL(req.url ?? path, ctx.address()), { method: "GET", headers }))
          if (r.status >= 400 && /json/.test(r.headers.get("content-type") ?? "")) {
            const e = (await r.json().catch(() => ({}))) as { error?: string; error_description?: string }
            return redirect(res, `/agent/error?${new URLSearchParams({ error: String(e.error ?? "invalid_request"), error_description: String(e.error_description ?? "") })}`)
          }
          const out: Record<string, string | string[]> = {}
          r.headers.forEach((v, k) => {
            if (k !== "set-cookie") out[k] = v
          })
          const set = r.headers.getSetCookie()
          if (set.length) out["set-cookie"] = set
          res.writeHead(r.status, out)
          res.end(Buffer.from(await r.arrayBuffer()))
          return true
        }
        // A code to show on a device (RFC 8628): asked for from anywhere; the person's yes is only on /pair.
        if (["/oauth2/token", "/oauth2/register", "/oauth2/revoke", "/device/code", "/.well-known/oauth-authorization-server"].includes(rest)) return agentDoor(req, res, rest)
        if (!rest.startsWith("/passkey/")) return false
        await engine.handler(req, res)
        return true
      }
      if (path === "/sign-in" && req.method === "GET") {
        if (await who(req).then((x) => x && ctx.mode === "real")) return redirect(res, next(url))
        return signInPage(res, next(url))
      }
      if (path === "/sign-in" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const f = await readBody(req)
        const to = next(f)
        const email = String(f.email ?? "").trim().toLowerCase()
        const pair = `${email}|${ipOf(req)}`
        if ((await byIp.blocked(ipOf(req))) || !(await byEmailAndIp.take(pair)).ok) return signInPage(res, to, TOO_MANY(), 429)
        // Many wrong tries for this email from anywhere: each try waits a little longer (up to 5 s), never refused.
        const wrong = await byEmail.count(email)
        if (wrong >= 10) await new Promise((r) => setTimeout(r, Math.min(5000, 250 * 2 ** Math.min(5, wrong - 10))))
        const r = email && typeof f.password === "string" ? await engine.signIn(email, f.password, req) : undefined
        if (!r?.ok) {
          await byEmail.hit(email)
          await byIp.hit(ipOf(req))
          return signInPage(res, to, serverText("server.members.thatEmailAndPasswordDoNot"), 400)
        }
        await byEmailAndIp.clear(pair)
        await byEmail.clear(email)
        return afterSignIn(res, r, to)
      }
      if ((path === "/sign-in/second" || path === "/sign-in/setup") && (req.method === "GET" || req.method === "POST")) {
        const s = await sessionOf(req)
        if (!s || s.stage === "in") return redirect(res, s ? next(url) : "/sign-in")
        const setup = s.stage === "setup"
        if (path !== `/sign-in/${setup ? "setup" : "second"}`) return redirect(res, `/sign-in/${setup ? "setup" : "second"}${url.search}`)
        if (req.method === "GET") return secondPage(res, s.member, setup, next(url))
        if (!sameOrigin(req)) return refused(res)
        const f = await readBody(req)
        if (!(await byCode.take(s.member.id)).ok) return secondPage(res, s.member, setup, next(f), "Too many tries. Wait 10 minutes and try again.")
        // The code app's code (the vault checks it) or a recovery code made before the move; else one of the engine's.
        const how = (await p.secondStep(s.member.id, f.code)) ?? (!setup && s.member.second_on && (await engine.useRecoveryCode(req, String(f.code ?? ""))) ? "recovery" : undefined)
        if (!how || (setup && how !== "code")) {
          return secondPage(res, s.member, setup, next(f), "That code does not match. Codes change every 30 seconds: try the newest one.")
        }
        await byCode.clear(s.member.id)
        await engine.secondDone(s)
        return redirect(res, next(f))
      }
      // New recovery codes, from the browser only (never through an agent): the old ones stop working.
      if (path === "/sign-in/recovery") {
        const s = await sessionOf(req)
        if (!s || s.stage !== "in" || !s.member.second_on) return redirect(res, "/sign-in")
        const ask = (error?: string) =>
          show(res, { title: serverText("server.members.newRecoveryCodes"), lead: serverText("server.members.tenNewCodesEachWorkingOnce"), error, form: { action: "/sign-in/recovery", fields: [{ name: "password", type: "password", label: serverText("server.members.password"), autocomplete: "current-password", required: true, autofocus: true }], buttons: [{ label: serverText("server.members.makeNewCodes") }] }, link: { href: "/settings/you", label: serverText("server.members.back") } }, error ? 400 : 200)
        if (req.method === "GET") return ask()
        if (!sameOrigin(req)) return refused(res)
        const f = await readBody(req)
        if (!(await byCode.take(s.member.id)).ok) return ask("Too many tries. Wait 10 minutes and try again.")
        const made = await engine.newRecoveryCodes(req, String(f.password ?? ""))
        if ("why" in made) return ask(made.why)
        await byCode.clear(s.member.id)
        return recoveryPage(res, made.codes, "/settings/you")
      }
      // Forgot the password: a link by mail, through Mail (in the mailbox until a sending service is set up).
      if (path === "/sign-in/forgot") {
        const page = (note?: string, error?: string, status = 200) =>
          show(res, { title: serverText("server.members.chooseANewPassword"), lead: note ?? serverText("server.members.sayYourEmailIfItIs"), error, ...(note ? {} : { form: { action: "/sign-in/forgot", fields: [{ name: "email", type: "email", label: serverText("server.members.email"), autocomplete: "username", required: true, autofocus: true }], buttons: [{ label: serverText("server.members.sendTheLink") }] } }), link: { href: "/sign-in", label: serverText("server.members.backToSignIn") } }, status)
        if (req.method === "GET") return page()
        if (!sameOrigin(req)) return refused(res)
        const email = String((await readBody(req)).email ?? "").trim().toLowerCase()
        if (await byReset.blocked(email) || await byIp.blocked(ipOf(req))) return page(undefined, TOO_MANY(), 429)
        await byReset.hit(email)
        await byIp.hit(ipOf(req))
        if (/^[^\s@]+@[^\s@]+$/.test(email)) await engine.askReset(email, req)
        return page(`If ${email} is a member of ${title()}, a link is on its way. It works once, for 30 minutes.`)
      }
      if (path === "/sign-in/reset") {
        const token = String(url.searchParams.get("token") ?? "")
        const form = (error?: string, status = 200, t = token) =>
          show(res, { title: serverText("server.members.chooseANewPassword"), lead: serverText("server.members.atLeastCharactersAFewWords"), error, form: { action: "/sign-in/reset", hidden: { token: t }, fields: [{ name: "password", type: "password", label: serverText("server.members.newPassword"), autocomplete: "new-password", minlength: 12, required: true, autofocus: true }], buttons: [{ label: serverText("server.members.save") }] } }, status)
        if (req.method === "GET") return token ? form() : expired(res)
        if (!sameOrigin(req)) return refused(res)
        const f = await readBody(req)
        const bad = passwordProblem(f.password)
        if (bad) return form(bad, 400, String(f.token ?? ""))
        const r = await engine.reset(String(f.token ?? ""), String(f.password), req)
        if (!r.ok) return expired(res)
        return show(res, { title: serverText("server.members.yourNewPasswordIsSaved"), lead: serverText("server.members.youWereSignedOutEverywhereSign"), link: { href: "/sign-in", label: serverText("server.members.signIn") } })
      }
      // Passkeys: sign in with one, or make one once signed in. The ceremony runs in the browser (one script).
      if ((path === "/sign-in/passkey" || path === "/sign-in/passkey/add") && req.method === "GET" && !passkeysHere())
        return show(res, { title: serverText("server.members.passkeysNeedAName"), lead: serverText("server.members.aPasskeyBelongsToASite", { title: title(), host: new URL(ctx.address()).host }), link: { href: "/sign-in", label: serverText("server.members.back") } }, 404)
      if (path === "/sign-in/passkey" && req.method === "GET") {
        const to = next(url)
        return show(res, { title: serverText("server.members.signInWithAPasskey"), lead: serverText("server.members.yourDeviceAsksForYourFingerprint"), form: { action: "#passkey-sign-in", hidden: to !== "/" ? { next: to } : {}, fields: [], buttons: [{ label: serverText("server.members.useMyPasskey") }] }, link: { href: withNext("/sign-in", to), label: serverText("server.members.useAPasswordInstead") }, script: "/sign-in/passkey.js" })
      }
      if (path === "/sign-in/passkey/add" && req.method === "GET") {
        const s = await sessionOf(req)
        if (!s || s.stage !== "in") return redirect(res, withNext("/sign-in", "/sign-in/passkey/add"))
        return show(res, { title: serverText("server.members.signInWithYourFingerprintOr"), lead: serverText("server.members.aPasskeySignsYouInOn"), form: { action: "#passkey-add", hidden: { next: "/settings/you" }, fields: [], buttons: [{ label: serverText("server.members.makeAPasskey") }] }, link: { href: "/settings/you", label: serverText("server.members.notNow") }, script: "/sign-in/passkey.js" })
      }
      if (path === "/sign-in/passkey.js" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff" })
        res.end(await passkeyScript("/sign-in/api", "/", "use your password"))
        return true
      }
      const w = /^\/sign-in\/work\/(google|microsoft|company)$/.exec(path)
      if (w && req.method === "GET") {
        const v = vaultClient()
        const on = (await workOn(true)).find((x) => x.service === w[1] && x.state === "connected")
        if (!v || !on) return signInPage(res, next(url), serverText("server.members.thatWorkAccountIsNotSwitched"), 404)
        let to: string
        try {
          to = (await v.workStart(`work-${w[1]}`, backAddress())).url
        } catch (e: any) {
          return signInPage(res, next(url), serverText("server.members.couldNotBeReached", { title: on.title, value: e?.message ?? e }), 502)
        }
        // The sign-in is tied to this browser: it comes back with the same state, or it is refused.
        const state = new URL(to).searchParams.get("state") ?? ""
        const value = encodeURIComponent(JSON.stringify({ state, next: next(url) }))
        return redirect(res, to, { "set-cookie": `${WORK_COOKIE}=${value}; Path=/sign-in/work; HttpOnly; SameSite=Lax; Max-Age=600${secure() ? "; Secure" : ""}` })
      }
      if (path === "/sign-in/work/back" && req.method === "GET") {
        const clear = `${WORK_COOKIE}=; Path=/sign-in/work; HttpOnly; SameSite=Lax; Max-Age=0${secure() ? "; Secure" : ""}`
        let kept: { state?: string; next?: string } = {}
        try {
          kept = JSON.parse(cookies(req)[WORK_COOKIE] ?? "{}")
        } catch {}
        const to = next(kept)
        const state = url.searchParams.get("state") ?? ""
        if (!kept.state || kept.state !== state) return signInPage(res, to, serverText("server.members.thatSignInWasNotStarted"), 400, { "set-cookie": clear })
        if (url.searchParams.get("error")) return signInPage(res, to, serverText("server.members.theSignInDidNotFinish", { value: url.searchParams.get("error_description") ?? url.searchParams.get("error") }), 400, { "set-cookie": clear })
        if (await byIp.blocked(ipOf(req))) return signInPage(res, to, TOO_MANY(), 429, { "set-cookie": clear })
        const v = vaultClient()
        const a = v ? await v.workFinish(state, url.searchParams.get("code") ?? "").catch((e: any) => ({ ok: false as const, message: String(e?.message ?? e) })) : { ok: false as const, message: serverText("server.members.theVaultIsNotRunning") }
        if (!a.ok) return signInPage(res, to, a.message, 400, { "set-cookie": clear })
        if (!a.verified) return signInPage(res, to, serverText("server.members.thatServiceHasNotCheckedAs", { email: a.email }), 400, { "set-cookie": clear })
        const m = await p.workMember(a.email, a.name)
        if (!m) {
          await byIp.hit(ipOf(req))
          return signInPage(res, to, serverText("server.members.nobodyAtHasTheEmailAsk", { title: title(), email: a.email }), 403, { "set-cookie": clear })
        }
        // In at once: the work account's own service does its own second step.
        await limitsDb.query("update members set seen_at = now() where id = $1", [m.id])
        return redirect(res, to, { "set-cookie": [await engine.signInAs(m.id, { device: device(req.headers["user-agent"]) }), clear] })
      }
      if (path === "/sign-in/out" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const s = await engine.session(req)
        if (s) await engine.end(s)
        return redirect(res, "/sign-in", { "set-cookie": await engine.clearCookies() })
      }
      return false
    })

    ctx.route("/join", async (req, res, url) => {
      const t = url.pathname.slice("/join/".length)
      if (!t || t.includes("/")) return false
      const l = await p.readLink(t)
      if (!l) return expired(res)
      if (req.method === "GET") return linkPage(res, t, l)
      if (req.method !== "POST") return false
      if (!sameOrigin(req)) return refused(res)
      const f = await readBody(req)
      try {
        const m = await p.useLink(t, { name: f.name, email: f.email, password: f.password })
        const r = await engine.signIn(m.email, String(f.password), req)
        if (!r.ok) return signInPage(res, "/", serverText("server.members.yourPasswordIsSavedSignIn"))
        return afterSignIn(res, r, "/")
      } catch (e: any) {
        if (e instanceof Refusal) return linkPage(res, t, l, e.message, f)
        throw e
      }
    })

  },
})

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Members' own tables, reached lazily: its migrations run when it loads, after its code starts. */
function lazyDb(ctx: PluginCtx): Db {
  let db: Db | undefined
  const get = () => (db ??= ctx.from<Db>("db"))
  return { query: (s, p) => get().query(s, p), one: (s, p) => get().one(s, p), tx: (fn) => get().tx(fn), asPlugin: { query: (s, p) => get().asPlugin.query(s, p), one: (s, p) => get().asPlugin.one(s, p) } }
}


const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({ type: "object", properties, required })
const member: Schema = { type: "string", description: "The member's email or id (members.list has them)." }
const pluginName: Schema = { type: "string", description: "The plugin's name, as in singular.json." }

/** An agent's call that changes who gets in asks its person first, but only when the role may do it at all. */
const adminAsks = (_i: unknown, c: { person: Person }) => {
  if (c.person.role !== "Owner" && c.person.role !== "Admin") throw new Refusal("not_allowed", serverText("server.members.onlyTheOwnerAndAdminsCan"))
  return {}
}
const ownerAsks = (_i: unknown, c: { person: Person }) => {
  if (c.person.role !== "Owner") throw new Refusal("not_allowed", serverText("server.members.onlyTheOwnerCanChangeThis"))
  return {}
}

const groupArg: Schema = { type: "string", description: "The group's name or id, from members.groups." }

function tools(p: People): Record<string, ToolDef> {
  return {
    list: { does: "View", about: "Everyone in this business: name, role, when last seen; owners and admins also see emails and open invitations.", run: (_i, c) => p.list(c.person) },
    me: { does: "View", about: "You: your name, email, role, second step, where you are signed in and your agent's address.", run: (_i, c) => p.me(c.person) },
    rename: { does: "Edit", activity: (i: any) => serverText("server.members.changedTheirNameTo", { name: i.name }), about: "Change your own name.", input: obj({ name: { type: "string" } }), run: (i, c) => p.rename(c.person, i.name) },
    invite: { roles: ["Owner", "Admin"],
      does: "Edit", asks: adminAsks, activity: (i: any, r: any) => serverText("server.members.invitedAs", { email: i.email, role: r?.role ?? i.role }),
      about: "Invite someone: mailed to them through Mail when a sending service is set up, and the link given to send yourself too. It works once, for 7 days. Owners and admins; only the owner invites an admin.",
      input: obj({ email: { type: "string" }, role: { type: "string", enum: ["Admin", "Member", "Guest"] } }, ["email", "role"]),
      run: (i, c) => p.invite(c.person, i.email, i.role),
    },
    invite_link: { roles: ["Owner", "Admin"], does: "Edit", asks: adminAsks, activity: (i: any) => serverText("server.members.madeANewInvitationLinkFor", { email: i.email }), about: "A new link for an open invitation; the old link stops working.", input: obj({ email: { type: "string" } }), run: (i, c) => p.inviteLink(c.person, i.email) },
    withdraw: { roles: ["Owner", "Admin"], does: "Edit", activity: (i: any) => serverText("server.members.withdrewTheInvitationFor", { email: i.email }), about: "Withdraw an open invitation.", input: obj({ email: { type: "string" } }), run: (i, c) => p.withdraw(c.person, i.email) },
    set_role: { roles: ["Owner", "Admin"], does: "Edit", asks: adminAsks, activity: (i: any, r: any) => serverText("server.members.made", { member: r?.name || i.member, value: an(r?.role ?? i.role) }), about: "Make a member an Admin, Member or Guest. Only the owner makes or changes an admin.", input: obj({ member, role: { type: "string", enum: ["Admin", "Member", "Guest"] } }), run: (i, c) => p.setRole(c.person, i.member, i.role) },
    set_email: { roles: ["Owner", "Admin"], does: "Edit", asks: adminAsks, activity: (i: any) => serverText("server.members.changedSEmailTo", { member: i.member, email: i.email }), about: "Change a member's email; the owner changes their own from their own row.", input: obj({ member, email: { type: "string" } }), run: (i, c) => p.setEmail(c.person, i.member, i.email) },
    reset_link: { roles: ["Owner", "Admin"], does: "Edit", asks: adminAsks, activity: (i: any) => serverText("server.members.madeAPasswordResetLinkFor", { member: i.member }), about: "A password reset link for a member: mailed to them through Mail when a sending service is set up, and given to send yourself too. It works once, for 30 minutes.", input: obj({ member }), run: (i, c) => p.resetLink(c.person, i.member) },
    reset_second_step: { roles: ["Owner", "Admin"], does: "Edit", asks: adminAsks, activity: (i: any) => serverText("server.members.resetSSecondStep", { member: i.member }), about: "Reset a member's second step: they set it up again at their next sign-in.", input: obj({ member }), run: (i, c) => p.resetSecond(c.person, i.member) },
    remove: { roles: ["Owner", "Admin"], does: "Delete", activity: (i: any, r: any) => serverText("server.members.removedFromTheBusiness", { member: r?.removed ?? i.member }), about: "Remove a member: signs them out everywhere, ends their agents' connections and passes their plugins to the owner.", input: obj({ member }), run: (i, c) => p.remove(c.person, i.member) },
    hand_over: { roles: ["Owner"], does: "Edit", asks: ownerAsks, activity: (_i: any, r: any) => serverText("server.members.handedTheOwnerRoleTo", { owner: r?.owner }), about: "Hand over the owner role (owner only). You become an admin.", input: obj({ member }), run: (i, c) => p.handOver(c.person, i.member) },
    sign_out_everywhere: { does: "Edit", activity: () => serverText("server.members.signedOutEverywhere"), about: "Sign yourself out in every browser and end your agents' connections.", run: (_i, c) => p.signOutEverywhere(c.person) },
    share: { does: "View", about: "A plugin's Share: its maker, the people with access, and General access.", input: obj({ plugin: pluginName }), run: (i, c) => p.shareView(c.person, i.plugin) },
    share_add: { does: "Edit", asks: true, activity: (i: any, r: any) => serverText("server.members.gaveAccessTo", { member: r?.people?.find((x: any) => x.id === i.member)?.name ?? i.member, plugin: r?.title ?? i.plugin }), about: "Give a member or guest access to a plugin, by name.", input: obj({ plugin: pluginName, member }), run: (i, c) => p.shareAdd(c.person, i.plugin, i.member) },
    share_remove: { does: "Edit", asks: true, activity: (i: any, r: any) => serverText("server.members.tookSAccessToAway", { member: i.member, plugin: r?.title ?? i.plugin }), about: "Take a person's named access to a plugin away. The maker always keeps it.", input: obj({ plugin: pluginName, member }), run: (i, c) => p.shareRemove(c.person, i.plugin, i.member) },
    share_general: {
      does: "Edit", asks: true, activity: (i: any, r: any) => (r?.waitingForApproval ? serverText("server.members.askedAnAdminToShareWith", { plugin: i.plugin, general: GENERAL_WORDS[i.general as keyof typeof GENERAL_WORDS]?.toLowerCase() ?? i.general }) : serverText("server.members.setTo", { plugin: r?.title ?? i.plugin, general: r?.generalWords ?? i.general })),
      about: 'Move a plugin\'s General access: "invited" (Only people invited), "business" (Anyone at the business: members, never guests) or "link" (Anyone with the link, and its public pages open to anyone). A Member going wider asks an admin first, once per step.',
      input: obj({ plugin: pluginName, general: { type: "string", enum: ["invited", "business", "link"] } }),
      run: (i, c) => p.shareGeneral(c.person, i.plugin, i.general, c.approved),
    },
    groups: { does: "View", about: "The groups (like Sales): each with its members and the plugins shared with it.", run: (_i, c) => p.groups(c.person) },
    group_make: { roles: ["Owner", "Admin"],
      does: "Edit", asks: true, activity: (i: any) => serverText("server.members.madeTheGroup", { name: i.name }),
      about: "Make a group (owners and admins), with members by email or id. Share a plugin with it with share_group.",
      input: obj({ name: { type: "string" }, members: { type: "array", items: { type: "string" }, description: "Members' emails or ids." }, place: { type: "boolean", description: "A place (a shop, an office): tables with \"members\": \"place\" show a member only their places' rows." } }, ["name"]),
      run: (i, c) => p.groupMake(c.person, i.name, i.members, i.place === true),
    },
    group_add: { roles: ["Owner", "Admin"], does: "Edit", asks: true, activity: (i: any) => serverText("server.members.putInTheGroup", { member: i.member, group: i.group }), about: "Put a member in a group (owners and admins): they get every plugin shared with it.", input: obj({ group: groupArg, member }), run: (i, c) => p.groupMember(c.person, i.group, i.member, true) },
    group_remove: { roles: ["Owner", "Admin"], does: "Edit", asks: true, activity: (i: any) => serverText("server.members.tookOutOfTheGroup", { member: i.member, group: i.group }), about: "Take a member out of a group (owners and admins).", input: obj({ group: groupArg, member }), run: (i, c) => p.groupMember(c.person, i.group, i.member, false) },
    group_rename: { roles: ["Owner", "Admin"], does: "Edit", asks: true, activity: (i: any) => serverText("server.members.renamedTheGroupTo", { group: i.group, name: i.name }), about: "Rename a group (owners and admins).", input: obj({ group: groupArg, name: { type: "string" } }), run: (i, c) => p.groupRename(c.person, i.group, i.name) },
    group_place: { roles: ["Owner", "Admin"], does: "Edit", asks: true, activity: (i: any) => serverText("server.members.theGroupAsAPlace", { value: i.on === false ? "unmarked" : "marked", group: i.group }), about: 'Mark a group as a place (a shop, an office), or not (on: false): owners and admins. A table with "members": "place" shows a member only the rows of their places.', input: obj({ group: groupArg, on: { type: "boolean", description: "false: not a place. Default: true." } }, ["group"]), run: (i, c) => p.groupPlace(c.person, i.group, i.on !== false) },
    group_delete: { roles: ["Owner", "Admin"], does: "Delete", activity: (i: any) => serverText("server.members.deletedTheGroup", { group: i.group }), about: "Delete a group (owners and admins): plugins shared with it are no longer shared with its members through it.", input: obj({ group: groupArg }), run: (i, c) => p.groupDelete(c.person, i.group) },
    share_group: {
      does: "Edit", asks: true, activity: (i: any, r: any) => serverText("server.members.withTheGroup", { value: i.on === false ? "stopped sharing" : "shared", plugin: r?.title ?? i.plugin, group: i.group }),
      about: "Share a plugin with a group, or stop (on: false): its maker and admins. Every member of the group can use it.",
      input: obj({ plugin: pluginName, group: groupArg, on: { type: "boolean", description: "false stops sharing. Default: true." } }, ["plugin", "group"]),
      run: (i, c) => p.shareGroup(c.person, i.plugin, i.group, i.on !== false),
    },
    sharing_outside: { roles: ["Owner"], does: "Edit", asks: ownerAsks, activity: (i: any) => (i.on ? serverText("server.members.switchedSharingOutsideOn") : serverText("server.members.switchedSharingOutsideOff")), about: "Sharing outside (owner only): off greys out Anyone with the link everywhere and closes every public page.", input: obj({ on: { type: "boolean" } }), run: (i, c) => p.setSharingOutside(c.person, i.on) },
  }
}

/** "an Admin", "a Member", "a Guest". */
const an = (role: string) => `${/^[AEIOU]/.test(role) ? "an" : "a"} ${role}`
