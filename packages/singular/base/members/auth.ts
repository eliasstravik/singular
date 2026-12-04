import { serverText } from "../../src/i18n.ts"
// Members' sign-in engine: Better Auth, set up like Users' (src/auth-setup.ts) on Members' own tables, cookie and
// address (/sign-in/api). Email and password, passkeys and a reset by mail are the engine's; the second step for owners
// and admins stays a code app whose secret the vault keeps and checks (src/small.ts), with recovery codes beside it.
//
// Agents sign in through it too: its OAuth provider (OAuth 2.1 with PKCE, apps that register themselves or name
// themselves by a client ID document, as MCP asks) issues each agent app a token whose consent reference is the agent
// link it went through, so the token carries what it may reach. Keys for scripts are its API keys, each tied to one
// link. The pages around it ("Let it in?", which plugins) are the Agent connection's (base/agent).
//
// An existing browser session can be moved to the engine on its first visit.
import { createHash, randomBytes } from "node:crypto"
import type http from "node:http"
import { authDatabaseRequest } from "../../src/auth-db.ts"
import { databaseAway } from "../../src/router.ts"
import { betterAuth } from "better-auth"
import { hashPassword, verifyPassword } from "better-auth/crypto"
import { toNodeHandler } from "better-auth/node"
import { passkey } from "@better-auth/passkey"
import { apiKey } from "@better-auth/api-key"
import { cimd } from "@better-auth/cimd"
import { DEVICE_CODE_GRANT_TYPE, oauthDeviceAuthorization, oauthProvider } from "@better-auth/oauth-provider"
import { enforceDpopBinding, isDpopBindingError, parseAccessTokenAuthorization } from "better-auth/oauth2"
import { twoFactor } from "better-auth/plugins/two-factor"
import { createAuthMiddleware } from "better-auth/api"
import { createDpopReplayStore } from "better-auth/oauth2"
import { serializeSignedCookie } from "better-call"
import { authBase, callEngine, IP_HEADER as IP, cimdTransport, engineSecret, LOOPBACK, loopbackAnyPort, type Said, withIp } from "../../src/auth-setup.ts"
import type { Small } from "../../src/small.ts"
import type { Db, Role } from "../../src/types.ts"
import { cookies } from "../../src/page.ts"

/** The cookie a browser signed in before the move still carries, until its first visit moves it. */
export const OLD_COOKIE = "singular_session"
const PREFIX = "singular-member"
/** A key for a script starts so: the Agent connection tells it from an app's token by it. */
export const KEY_PREFIX = "sgk_"
const PENDING_MS = 10 * 60 * 1000

export type Stage = "in" | "second" | "setup"
/** An agent app's way in, as the Agent connection sees it: whose it is and the link it went through. */
export type AgentGrant = { tokenId?: string; member: string; link: string | null; client: string; resources: string[]; key?: string; confirmation?: unknown }
/** A signed-in agent app: one consent (an app, a person, a link) with its tokens. */
export type AgentConnection = { id: string; client: string; name: string; member: string; link: string | null; last: string }
const ACCESS_S = 60 * 60
const REFRESH_S = 60 * 24 * 60 * 60
export type MemberSession = { id: string; token: string; userId: string; stage: Stage; device: string; old?: boolean }

const needsSecond = (role: Role) => role === "Owner" || role === "Admin"

export function membersEngine(o: {
  db: Db
  liveDb: () => Db
  small: Small
  address: () => string
  title: () => string
  newId: (prefix: string) => string
  /** Make the code app's secret in the vault for someone about to set it up. */
  prepareSecond: (member: string) => Promise<void>
  mail: () => { send: (to: string, m: { kind: "needed"; subject: string; text: string }) => Promise<{ queued: boolean }> } | undefined
  /** Dev answers on this computer's own names too; the real one only on its address. */
  mode: "dev" | "real"
}) {
  /** Whether an agent link is live: the Agent connection says (it keeps the links). */
  let linkLive: (id: string) => Promise<boolean> = async () => false

  /**
   * Before the engine reads an agent app's request: each agent link's address is a resource the app may ask a token
   * for. One that is live, at this Singular's own address, is made known to the engine the first time it is asked for.
   */
  const agentResource = createAuthMiddleware(async (c: any) => {
    // An app that registers without saying which grants it uses gets both it needs: a code, and refreshing. Signing
    // in with a code is only for Singular's own clients (clients/<name>/client.json), never an app that registered.
    if (c.path === "/oauth2/register" && c.body && typeof c.body === "object") {
      const asked = Array.isArray(c.body.grant_types) ? c.body.grant_types.filter((g: unknown) => g !== DEVICE_CODE_GRANT_TYPE) : ["authorization_code", "refresh_token"]
      return { context: { body: { ...c.body, grant_types: asked.length ? asked : ["authorization_code", "refresh_token"] } } }
    }
    if (c.path === "/oauth2/token" && c.body?.grant_type === DEVICE_CODE_GRANT_TYPE) {
      const code = String(c.body?.device_code ?? "")
      const r = await o.db.one<{ ref: string | null }>(`select "referenceId" as ref from "deviceCode" where "deviceCode" = $1`, [code])
      return { context: { context: { pairReference: r?.ref ?? "unpaired" } } }
    }
    if (c.path !== "/oauth2/authorize" && c.path !== "/oauth2/token") return
    const asked = c.path === "/oauth2/authorize" ? c.query?.resource : c.body?.resource
    for (const r of (Array.isArray(asked) ? asked : asked ? [asked] : []).map(String)) {
      // /agent, a link's /agent/l/<id>, or a named connector's /agent/<name>.
      const m = /^(https?:\/\/[^/]+)\/agent(?:\/l\/([A-Za-z0-9_-]{6,40})|\/([a-z][a-z0-9-]{0,39}))?$/.exec(r)
      if (!m || !ownAddress(m[1]!) || (m[2] && !(await linkLive(m[2]))) || (m[3] && !(await linkLive(`client:${m[3]}`)))) continue
      await o.db.query(`insert into "oauthResource" (id, identifier, name, "createdAt", "updatedAt") values ($1, $2, $3, now(), now()) on conflict (identifier) do nothing`, [randomBytes(16).toString("base64url"), r, m[2] ? `Agent link ${m[2]}` : m[3] ? `Connector ${m[3]}` : "The agent connection"])
    }
  })
  /**
   * A code sign-in's token carries who it is for: a station's own device, or the client a person signed in through
   * (the reference the /pair page set on the code when the person said yes). The engine knows nothing of it, so it is
   * set on the tokens as they are given; refreshed tokens keep it.
   */
  const pairedReference = createAuthMiddleware(async (c: any) => {
    if (c.path !== "/oauth2/token" || c.body?.grant_type !== DEVICE_CODE_GRANT_TYPE) return
    const ref = c.context.pairReference ?? "unpaired"
    const out = c.context?.returned
    let body: any = out
    if (out instanceof Response) {
      if (!out.ok) return
      body = await out.clone().json().catch(() => undefined)
    }
    if (!body?.access_token) return
    const set = async (table: string, token: string | undefined) => {
      if (token) await o.db.query(`update "${table}" set "referenceId" = $2 where token = $1`, [hashOld(token), ref])
    }
    await set("oauthAccessToken", body.access_token)
    await set("oauthRefreshToken", body.refresh_token)
  })
  /** This Singular's own address (and, in dev, this computer's names on any port). */
  const ownAddress = (origin: string) => {
    try {
      const u = new URL(origin)
      if (o.mode === "dev" && ["127.0.0.1", "localhost"].includes(u.hostname)) return true
      return u.origin === new URL(o.address()).origin
    } catch {
      return false
    }
  }

  let secret: string | undefined
  let built: { at: string; auth: any } | undefined
  const authOf = async () => {
    const at = o.address() || "http://127.0.0.1"
    if (built?.at === at) return built.auth
    secret ??= await engineSecret(o.small, "auth:members", "better-auth:members")
    const base = authBase({ at, name: o.title(), basePath: "/sign-in/api", secret, db: o.liveDb, cookiePrefix: PREFIX, idPrefix: "m", callsPerMinute: 120, newId: o.newId })
    const auth = betterAuth({
      ...base,
      // The members table is the engine's own list of people: the same ids, so nothing that names a member changes.
      // Nobody is made by the engine (people join by Members' links), but it knows each member has a role.
      user: { modelName: "members", fields: { createdAt: "made_at", updatedAt: "updated_at", emailVerified: "email_verified" }, additionalFields: { role: { type: "string", required: false, defaultValue: "Guest", input: false } } },
      session: { ...base.session, additionalFields: { stage: { type: "string", required: false, input: false }, device: { type: "string", required: false, input: false }, agentLink: { type: "string", required: false, input: false, fieldName: "agent_link" } } },
      emailAndPassword: {
        enabled: true,
        // Nobody signs up: people join by an invitation (or the owner link), which Members makes.
        disableSignUp: true,
        minPasswordLength: 12,
        maxPasswordLength: 256,
        autoSignIn: false,
        revokeSessionsOnPasswordReset: true,
        resetPasswordTokenExpiresIn: 30 * 60,
        password: { hash: hashPassword, verify: verifyPassword },
        sendResetPassword: async ({ user, token }: { user: { email: string }; token: string }) => {
          const link = `${o.address()}/sign-in/reset?token=${encodeURIComponent(token)}`
          await o.mail()?.send(user.email, { kind: "needed", subject: serverText("server.members.auth.chooseANewPasswordFor", { title: o.title() }), text: serverText("server.members.auth.someoneAskedForANewPassword", { email: user.email, title: o.title(), link }) })
        },
      },
      databaseHooks: {
        session: {
          create: {
            // A password sign-in by an owner or admin is pending, and short, until the code from the code app.
            before: async (s: any, c: any) => {
              let stage: Stage = s.stage ?? "in"
              if (c?.path === "/sign-in/email") {
                const m = await o.db.one<{ role: Role; second_on: boolean }>("select role, second_on from members where id = $1", [s.userId])
                if (m && needsSecond(m.role)) stage = m.second_on ? "second" : "setup"
                if (stage === "setup") await o.prepareSecond(s.userId)
              }
              return { data: { ...s, stage, device: s.device ?? device(s.userAgent), ...(stage !== "in" ? { expiresAt: new Date(Date.now() + PENDING_MS) } : {}) } }
            },
          },
        },
      },
      plugins: [
        passkey({ rpID: new URL(at).hostname, rpName: o.title(), origin: at }),
        recoveryCodes(),
        // Agents: OAuth 2.1 for agent apps (the standard MCP asks for). Tokens are opaque and kept only as hashes, so
        // ending a link or a connection ends its tokens at once. Each consent's reference is the agent link the person
        // chose on the "Let it in?" page (or the link the app came through): every token it gives carries that link.
        oauthProvider({
          loginPage: "/agent/sign-in",
          consentPage: "/agent/consent",
          disableJwtPlugin: true,
          storeTokens: "hashed",
          grantTypes: ["authorization_code", "refresh_token", DEVICE_CODE_GRANT_TYPE],
          scopes: ["offline_access"],
          clientRegistrationDefaultScopes: ["offline_access"],
          allowDynamicClientRegistration: true,
          allowUnauthenticatedClientRegistration: true,
          accessTokenExpiresIn: ACCESS_S,
          refreshTokenExpiresIn: REFRESH_S,
          // Each agent link is a resource of its own (/agent/l/<id>), made known as it is asked for (agentResource).
          enforcePerClientResources: false,
          allowInsecureRedirectUri: (u: URL) => LOOPBACK.includes(u.hostname),
          validateRedirectUri: loopbackAnyPort,
          postLogin: {
            page: "/agent/sign-in",
            // A session still at its second step is not signed in yet: the sign-in finishes first.
            shouldRedirect: ({ session }: any) => (session?.stage ?? "in") !== "in",
            consentReferenceId: ({ session }: any) => session?.agentLink || undefined,
          },
        } as any),
        // A station, a TV or the command line signs in with a code shown on it (RFC 8628): a signed-in person types it
        // on /pair, sees what asks, and says yes. Only Singular's own clients (clients/<name>/client.json) may ask.
        oauthDeviceAuthorization({ expiresIn: "10m", interval: "5s", userCodeLength: 8, verificationUri: "/pair" } as any),
        // An app may name itself by its client ID document's https address instead of registering (fetched by the
        // vault on the real one).
        cimd({ fetchClientMetadataResource: cimdTransport, metadataProfile: "mcp-2026-07-28" } as any),
        // Keys for scripts, a CI job or a device: each tied to one agent link (in its metadata), kept only as a hash.
        apiKey({ defaultPrefix: KEY_PREFIX, enableMetadata: true, rateLimit: { enabled: false }, keyExpiration: { defaultExpiresIn: 90 * 86_400, minExpiresIn: 1, maxExpiresIn: 365 } } as any),
      ],
      hooks: { before: agentResource, after: pairedReference },
      // Where the engine sends a browser when an agent app's request cannot go on: a plain page that says why.
      onAPIError: { errorURL: "/agent/error" },
      rateLimit: { ...base.rateLimit, customRules: { "/oauth2/register": { window: 3600, max: 30 } } },
    } as any)
    built = { at, auth }
    return auth
  }

  const cookieName = async () => (await (await authOf()).$context).authCookies.sessionToken.name as string
  const secure = () => o.address().startsWith("https:")

  /** This browser's session: the engine's, or one from before the move (until it is moved). */
  const session = async (req: http.IncomingMessage): Promise<MemberSession | undefined> => {
    const c = cookies(req)
    const name = await cookieName()
    // A cookie set before this Singular's address became https has the name without __Secure-: still the same session.
    const plain = name.replace(/^__Secure-/, "")
    const value = c[name] ?? c[plain]
    if (value) {
      const auth = await authOf()
      try {
        const s = await auth.api.getSession({ headers: new Headers({ cookie: `${name}=${encodeURIComponent(value)}` }) })
        if (s?.session) return { id: s.session.id, token: s.session.token, userId: s.session.userId, stage: (s.session.stage ?? "in") as Stage, device: s.session.device ?? "" }
      } catch (e: any) {
        if (databaseAway(e)) throw e
        if (e?.statusCode >= 500) await o.db.one("select 1")
      }
    }
    const old = c[OLD_COOKIE]
    if (old && old.length <= 100) {
      const r = await o.db.one("select * from sessions where id = $1 and ends_at > now() and stage = 'in'", [hashOld(old)])
      if (r) return { id: r.id, token: "", userId: r.member, stage: "in", device: r.device, old: true }
    }
    return undefined
  }

  /** A new signed-in session for a member, and its Set-Cookie: after a work account, a moved session, a chat's page. */
  const signInAs = async (member: string, x: { device: string; days?: number; embedded?: boolean }): Promise<string> => {
    const auth = await authOf()
    const ctx = await auth.$context
    const ends = new Date(Date.now() + (x.days ?? 30) * 86_400_000)
    const s = await ctx.internalAdapter.createSession(member, false, { stage: "in", device: x.device.slice(0, 120), expiresAt: ends })
    const name = await cookieName()
    const attrs = x.embedded
      ? { path: "/", httpOnly: true, secure: true, sameSite: "none" as const, partitioned: true, maxAge: 86_400 }
      : { path: "/", httpOnly: true, secure: secure(), sameSite: "lax" as const, maxAge: (x.days ?? 30) * 86_400 }
    return serializeSignedCookie(name, s.token, ctx.secret, attrs as any)
  }

  /** On a browser's first visit after the move: its old session becomes an engine session. Set-Cookie lines, or none. */
  const carry = async (req: http.IncomingMessage): Promise<string[]> => {
    const s = await session(req)
    if (!s?.old) return []
    const moved = await signInAs(s.userId, { device: s.device })
    await o.db.query("delete from sessions where id = $1", [s.id])
    return [moved, `${OLD_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure() ? "; Secure" : ""}`]
  }

  /** Email and password, through the engine. Its cookie, and where the session stands. */
  const signIn = async (email: string, password: string, req: http.IncomingMessage): Promise<{ ok: true; cookies: string[]; stage: Stage; member: string } | { ok: false; said: Said }> => {
    const said = await callEngine(await authOf(), "signInEmail", { email, password, rememberMe: true }, req)
    if (said.status >= 500) await o.db.one("select 1")
    if (!said.ok || !said.body?.token) return { ok: false, said }
    const r = await o.db.one<{ stage: Stage; userId: string }>('select stage, "userId" from "session" where token = $1', [said.body.token])
    return { ok: true, cookies: said.cookies, stage: (r?.stage ?? "in") as Stage, member: r?.userId ?? said.body.user?.id }
  }

  /** The second step done: the session is in, for 30 days. */
  const secondDone = async (s: MemberSession) => {
    await o.db.query(`update "session" set stage = 'in', "expiresAt" = now() + interval '30 days', "updatedAt" = now() where id = $1`, [s.id])
  }

  /** A member's password, in the engine's form. */
  const setPassword = async (member: string, password: string) => {
    const hash = await hashPassword(password)
    const had = await o.db.one(`select id from "account" where "userId" = $1 and "providerId" = 'credential'`, [member])
    if (had) await o.db.query(`update "account" set password = $2, "updatedAt" = now() where id = $1`, [had.id, hash])
    else await o.db.query(`insert into "account" (id, "accountId", "providerId", "userId", password, "updatedAt") values ($1, $2, 'credential', $2, $3, now())`, [randomBytes(16).toString("base64url"), member, hash])
  }

  /** Every session a member has, old ones included. */
  const endAll = async (member: string) => {
    await o.db.query(`delete from "session" where "userId" = $1`, [member])
    await o.db.query("delete from sessions where member = $1", [member])
  }
  const end = async (s: MemberSession) => {
    if (s.old) await o.db.query("delete from sessions where id = $1", [s.id])
    else await o.db.query(`delete from "session" where id = $1`, [s.id])
  }
  const clearCookies = async () => [`${await cookieName()}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure() ? "; Secure" : ""}`, `${OLD_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure() ? "; Secure" : ""}`]

  /** Ask for a reset by mail. Says nothing about whether the email is a member's. */
  const askReset = async (email: string, req: http.IncomingMessage) => callEngine(await authOf(), "requestPasswordReset", { email, redirectTo: "/sign-in/reset" }, req)
  const reset = async (token: string, password: string, req: http.IncomingMessage) => callEngine(await authOf(), "resetPassword", { token, newPassword: password }, req)

  const webAuth = async (req: Request): Promise<Response> => {
    const response = await (await authOf()).handler(req)
    if (response.status >= 500) await o.db.one("select 1")
    return response
  }
  const handler = async (req: http.IncomingMessage, res: http.ServerResponse) => toNodeHandler(webAuth)(withIp(req), res)

  // ---------- agents ----------

  /** Whose an agent app's token or a script's key is, and the link it goes through. Undefined when it is not good. */
  const agentGrant = async (bearer: string): Promise<AgentGrant | undefined> => {
    if (bearer.startsWith(KEY_PREFIX)) {
      const auth = await authOf()
      const r = await authDatabaseRequest(() => auth.api.verifyApiKey({ body: { key: bearer } }) as Promise<{ valid: boolean; key?: any }>)
      const k = r?.valid ? r.key : undefined
      if (!k) return undefined
      const meta = typeof k.metadata === "string" ? JSON.parse(k.metadata) : k.metadata
      return { member: k.referenceId ?? k.userId, link: meta?.link ?? null, client: "key", resources: [], key: k.id }
    }
    // An access token whose refresh token has turned since is over too: the app holds a newer one.
    const t = await o.db.one<{ id: string; userId: string; referenceId: string | null; clientId: string; resources: string[] | null; confirmation: unknown }>(
      `select a.id, a."userId", a."referenceId", a."clientId", a.resources, a.confirmation from "oauthAccessToken" a left join "oauthRefreshToken" r on r.id = a."refreshId"
       where a.token = $1 and a.revoked is null and a."expiresAt" > now() and (a."refreshId" is null or (r.id is not null and r.revoked is null))`,
      [hashOld(bearer)],
    )
    if (!t?.userId) return undefined
    return { tokenId: t.id, member: t.userId, link: t.referenceId, client: t.clientId, resources: t.resources ?? [], ...(t.confirmation ? { confirmation: t.confirmation } : {}) }
  }

  /** The "Let it in?" page's yes or no, with the link the person chose (or the one the app came through). */
  const agentConsent = async (req: http.IncomingMessage, s: MemberSession, i: { accept: boolean; query: string; link?: string }): Promise<Said> => {
    // The engine reads the link from the session while it records the consent, and nowhere else.
    await o.db.query(`update "session" set agent_link = $2 where id = $1`, [s.id, i.link ?? null])
    try {
      return await callEngine(await authOf(), "oauth2Consent", { accept: i.accept, oauth_query: i.query }, req)
    } finally {
      await o.db.query(`update "session" set agent_link = null where id = $1`, [s.id])
    }
  }

  /** The agent apps signed in: one row per consent that still has a token. For one member, or everyone. */
  const agentConnections = async (member?: string): Promise<AgentConnection[]> =>
    o.db.query<AgentConnection>(
      `select c.id, c."clientId" as client, coalesce(k.name, 'An agent app') as name, c."userId" as member, c."referenceId" as link,
        greatest(c."updatedAt", (select max(a."createdAt") from "oauthAccessToken" a where a."clientId" = c."clientId" and a."userId" = c."userId" and a."referenceId" is not distinct from c."referenceId")) as last
       from "oauthConsent" c left join "oauthClient" k on k."clientId" = c."clientId"
       where ($1::text is null or c."userId" = $1)
         and exists (select 1 from "oauthRefreshToken" r where r."clientId" = c."clientId" and r."userId" = c."userId" and r."referenceId" is not distinct from c."referenceId" and r.revoked is null and r."expiresAt" > now())
       order by last desc`,
      [member ?? null],
    )

  /** End agent sign-ins: one connection (a consent), every one through a link, or every one a member has. */
  const endAgents = async (w: { connection?: string; member?: string; link?: string }) => {
    if (!w.connection && !w.member && !w.link) return 0
    const gone = await o.db.query<{ clientId: string; userId: string; referenceId: string | null }>(
      `delete from "oauthConsent" c where
         ($1::text is not null and c.id = $1 and ($2::text is null or c."userId" = $2))
         or ($1::text is null and $3::text is not null and c."referenceId" = $3)
         or ($1::text is null and $3::text is null and c."userId" = $2::text)
       returning c."clientId", c."userId", c."referenceId"`,
      [w.connection ?? null, w.member ?? null, w.link ?? null],
    )
    for (const g of gone) {
      await o.db.query(`delete from "oauthAccessToken" where "clientId" = $1 and "userId" = $2 and "referenceId" is not distinct from $3`, [g.clientId, g.userId, g.referenceId])
      await o.db.query(`delete from "oauthRefreshToken" where "clientId" = $1 and "userId" = $2 and "referenceId" is not distinct from $3`, [g.clientId, g.userId, g.referenceId])
    }
    // Tokens from before the move have no consent: ended by their link or their member.
    if (w.link) for (const t of ['"oauthAccessToken"', '"oauthRefreshToken"']) await o.db.query(`delete from ${t} where "referenceId" = $1`, [w.link])
    // A station acts as itself: the person who paired it may leave, and it goes on (it is revoked on its own).
    if (w.member && !w.connection) for (const t of ['"oauthAccessToken"', '"oauthRefreshToken"', "apikey"]) await o.db.query(`delete from ${t} where ${t === "apikey" ? '"referenceId" = $1' : `"userId" = $1 and coalesce("referenceId", '') not like 'device:%'`}`, [w.member])
    if (w.link) await o.db.query(`delete from apikey where metadata::jsonb ->> 'link' = $1`, [w.link])
    return gone.length
  }

  /** A key for a script, tied to one link: shown once, kept as a hash. */
  const makeKey = async (member: string, link: string, name: string, days: number) => {
    const auth = await authOf()
    const k = await auth.api.createApiKey({ body: { userId: member, name, expiresIn: days * 86_400, metadata: { link } } })
    return { id: k.id as string, key: k.key as string, endsAt: new Date(k.expiresAt).toISOString() }
  }
  const keys = (w: { link?: string; member?: string }) =>
    o.db.query<{ id: string; name: string; member: string; link: string; ends_at: string; used_at: string | null }>(
      `select id, name, "referenceId" as member, metadata::jsonb ->> 'link' as link, "expiresAt" as ends_at, "lastRequest" as used_at from apikey where ("expiresAt" is null or "expiresAt" > now()) and ($1::text is null or metadata::jsonb ->> 'link' = $1) and ($2::text is null or "referenceId" = $2) order by "createdAt"`,
      [w.link ?? null, w.member ?? null],
    )
  const removeKey = async (id: string, member: string | null) => (await o.db.query(`delete from apikey where id = $1 and ($2::text is null or "referenceId" = $2) returning id`, [id, member])).length > 0

  /**
   * Sign-ins from before the move (the Agent connection's own tables), carried over as they are: apps that registered
   * keep their ids, and tokens and keys their hashes (the same SHA-256 the engine keeps), so a connected agent goes on.
   */
  // ---------- recovery codes: the engine's backup codes ----------
  /** The member's row the engine keeps their codes in (made with the first codes; the code app stays in the vault). */
  const codesRow = (member: string) =>
    o.db.query(`insert into "twoFactor" (id, secret, "backupCodes", "userId") values ($1, 'in the vault', '', $2) on conflict do nothing`, ["tf_" + member, member])
  /**
   * Ten new recovery codes (the old ones stop working), after the member says their password again. The engine makes
   * them (our letters, which cannot be mistaken for each other), keeps them encrypted with its secret, and shows them once.
   */
  const newRecoveryCodes = async (req: http.IncomingMessage, password: string): Promise<{ codes: string[] } | { why: string }> => {
    const s = await session(req)
    if (!s || s.old) return { why: "Sign in again first." }
    await codesRow(s.userId)
    const said = await callEngine(await authOf(), "generateBackupCodes", { password }, req)
    if (!said.ok) return { why: said.status === 400 ? "That password does not match." : "That did not work. Try again." }
    await o.db.query("delete from recovery_codes where member = $1", [s.userId])
    return { codes: said.body.backupCodes as string[] }
  }
  /** One recovery code in place of the code app, in the second step: it works once (the engine takes it out as it checks). */
  const useRecoveryCode = async (req: http.IncomingMessage, code: string): Promise<boolean> => {
    const c = code.toUpperCase().replace(/[^A-Z0-9]/g, "")
    if (c.length !== 10) return false
    const said = await callEngine(await authOf(), "verifyBackupCode", { code: `${c.slice(0, 5)}-${c.slice(5)}`, disableSession: true }, req)
    return said.ok
  }
  /** How many of the member's codes are left. */
  const recoveryCodesLeft = async (member: string): Promise<number> => {
    const r = await (await authOf()).api.viewBackupCodes({ body: { userId: member } }).catch(() => undefined)
    return r?.backupCodes?.length ?? 0
  }

  // ---------- Singular's own clients (clients/<name>/client.json) ----------

  /**
   * A client as the engine knows it: a public app (no secret: an app on a phone or a computer cannot keep one) with
   * PKCE always, exactly its own return addresses (an address on the computer itself on any port), and the grants its
   * kind signs in by. A device's tokens are tied to a key that never leaves it (DPoP).
   */
  const registerClient = async (c: { name: string; title: string; returns: string[]; browser: boolean; code: boolean; dpop: boolean }) => {
    const grants = [...(c.browser ? ["authorization_code"] : []), ...(c.code ? [DEVICE_CODE_GRANT_TYPE] : []), "refresh_token"]
    await o.db.query(
      `insert into "oauthClient" (id, "clientId", name, "redirectUris", "tokenEndpointAuthMethod", "grantTypes", "responseTypes", scopes, "requirePKCE", "dpopBoundAccessTokens", "skipConsent", metadata, "createdAt", "updatedAt")
       values ($1, $2, $3, $4::jsonb, 'none', $5::jsonb, '["code"]'::jsonb, '["offline_access"]'::jsonb, true, $6, false, '{"singular":"client"}'::jsonb, now(), now())
       on conflict ("clientId") do update set name = excluded.name, "redirectUris" = excluded."redirectUris", "grantTypes" = excluded."grantTypes", "dpopBoundAccessTokens" = excluded."dpopBoundAccessTokens", metadata = excluded.metadata, "updatedAt" = now()`,
      [randomBytes(16).toString("base64url"), c.name, c.title, JSON.stringify(c.returns), JSON.stringify(grants), c.dpop],
    )
  }
  /** A client taken out (or not approved): it signs nobody in, and every token through it ends. */
  const unregisterClient = async (name: string) => {
    await o.db.query(`delete from "oauthClient" where "clientId" = $1 and metadata ->> 'singular' = 'client'`, [name])
  }
  /** Is this client id one of Singular's own clients? */
  const isClient = async (id: string) => !!(await o.db.one(`select 1 from "oauthClient" where "clientId" = $1 and metadata ->> 'singular' = 'client'`, [id]))
  const userCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "")
  /** A code shown on a device, still waiting: which client asked. */
  const pairLookup = async (code: string) =>
    o.db.one<{ id: string; client: string; ends: Date }>(`select id, "oauthClientId" as client, "expiresAt" as ends from "deviceCode" where "userCode" = $1 and status = 'pending' and "expiresAt" > now()`, [userCode(code)])
  /** The person's yes (or no) to a code, with who the tokens are for: the device itself, or the client they sign in through. */
  const pairAnswer = async (cookie: string, ip: string, code: string, accept: boolean, reference?: string): Promise<Said> => {
    const auth = await authOf()
    const headers = new Headers({ cookie, [IP]: ip })
    const c = userCode(code)
    try {
      // The engine's own steps: the person claims the code (it is theirs to answer), then says yes or no.
      await auth.api.deviceVerify({ query: { user_code: c }, headers })
      if (accept) await o.db.query(`update "deviceCode" set "referenceId" = $2 where "userCode" = $1`, [c, reference ?? null])
      const r = await auth.api[accept ? "deviceApprove" : "deviceDeny"]({ body: { userCode: c }, headers })
      return { ok: true, status: 200, body: r, cookies: [] }
    } catch (e: any) {
      return { ok: false, status: e?.statusCode ?? 400, body: e?.body ?? { message: e?.message }, cookies: [] }
    }
  }
  /** The sign-ins through a client, or of one device: ended. */
  const endReference = async (reference: string) => {
    for (const t of ['"oauthAccessToken"', '"oauthRefreshToken"', '"oauthConsent"']) await o.db.query(`delete from ${t} where "referenceId" = $1`, [reference])
  }
  /**
   * A token that is tied to a device's key: the request must carry a fresh proof made with that key for this very
   * request (RFC 9449), by the engine's own check. Undefined when it holds; else why not.
   */
  const dpopReplay = async () => createDpopReplayStore((await (await authOf()).$context) as any)
  const checkDpop = async (req: http.IncomingMessage, url: string, confirmation: unknown): Promise<string | undefined> => {
    const authorization = parseAccessTokenAuthorization(String(req.headers.authorization ?? ""))
    if (!authorization) return "Sign in first."
    try {
      await enforceDpopBinding({ payload: confirmation ? { cnf: confirmation } : {}, authorization, proofJwt: req.headers.dpop ? String(req.headers.dpop) : undefined, method: String(req.method ?? "GET"), url, replayStore: await dpopReplay() } as any)
      return undefined
    } catch (e: any) {
      return isDpopBindingError(e) ? e.message : "The token's proof did not hold."
    }
  }

  return {
    registerClient, unregisterClient, isClient, pairLookup, pairAnswer, endReference, checkDpop,
    authOf, webAuth, session, signIn, signInAs, carry, secondDone, setPassword, endAll, end, clearCookies, askReset, reset, handler,
    newRecoveryCodes, useRecoveryCode, recoveryCodesLeft,
    agentGrant, agentConsent, agentConnections, endAgents, makeKey, keys, removeKey,
    /** The Agent connection tells which agent links are live. */
    onLinks: (f: (id: string) => Promise<boolean>) => void (linkLive = f),
  }
}

export type MembersEngine = ReturnType<typeof membersEngine>

/** Recovery-code letters: none that can be mistaken for another (no 0/O, 1/I); 32 of them, so each byte picks evenly. */
const RC = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

/**
 * Better Auth's two-factor part, for its backup codes only: each is taken out with a compare-and-swap as it is checked,
 * so one works once even when two tries race. Its own sign-in step stays off (the hook taken away): the second step
 * is Singular's, with the code app's secret in the vault, because the engine's TOTP takes one code twice in its window.
 */
function recoveryCodes() {
  const tf = twoFactor({
    schema: { user: { fields: { twoFactorEnabled: "second_on" } } },
    totpOptions: { disable: true },
    backupCodeOptions: {
      amount: 10,
      storeBackupCodes: "encrypted",
      customBackupCodesGenerate: () =>
        Array.from({ length: 10 }, () => {
          let out = ""
          for (const x of randomBytes(10)) out += RC[x % RC.length]
          return `${out.slice(0, 5)}-${out.slice(5)}`
        }),
    },
  } as any)
  delete (tf as any).hooks
  return tf
}

/** Old sessions were kept as the SHA-256 of their token. */
const hashOld = (t: string) => createHash("sha256").update(t).digest("base64url")

/** A short name for a browser: "Firefox on a phone". */
export function device(ua: unknown): string {
  const u = String(ua ?? "")
  const browser = /Edg\//.test(u) ? "Edge" : /Firefox\//.test(u) ? "Firefox" : /Chrome\//.test(u) ? "Chrome" : /Safari\//.test(u) ? "Safari" : "A browser"
  const where = /iPhone|Android.+Mobile|Mobile/.test(u) ? "a phone" : /iPad|Android/.test(u) ? "a tablet" : /Mac OS X|Windows|Linux|CrOS/.test(u) ? "a computer" : ""
  return where ? `${browser} on ${where}` : browser
}
