import { serverText } from "../../src/i18n.ts"
// Users: the people a business serves, with an account on its Site. A kind of account of their own (their own tables,
// cookie and pages), never a role in the team's app: Laravel's guards, Payload's auth collections, Medusa's customer.
// The sign-in engine is Better Auth (its email code, passkeys, passwords when switched on, organizations for groups),
// on its own tables in this plugin's corner of the database. A user reaches only tools a plugin opens to users
// (places.users) and, through the row rules, only their own rows.
import type { LanguageApi } from "../ui/index.ts"
import { createHash, randomBytes } from "node:crypto"
import type http from "node:http"
import path from "node:path"
import { betterAuth } from "better-auth"
import { toNodeHandler } from "better-auth/node"
import { databaseAway } from "../../src/router.ts"
import { emailOTP, organization } from "better-auth/plugins"
import { oauthProvider } from "@better-auth/oauth-provider"
import { passkey } from "@better-auth/passkey"
import { authBase, callEngine, engineSecret, passkeyScript, type Said, withIp } from "../../src/auth-setup.ts"
import { readConfig } from "../../src/config.ts"
import { type Db, type Person, plugin, type PluginCtx, Refusal, type Schema, type UserCtx } from "../../src/index.ts"
import { BodyTooLarge, cookies, ipOf, type PageState, type PagesApi, readBody, redirect, safeNext, sameOrigin, sendJson, sendState } from "../../src/page.ts"
import { smallSecrets } from "../../src/vault.ts"
import type { MailApi } from "../mail/index.ts"
import { Limiter } from "../members/secrets.ts"
import type { StorageApi } from "../storage/index.ts"

export const DAY = 86_400_000
/** Erasing waits this long, so a user who changes their mind can sign in and cancel. */
export const ERASE_WAIT_DAYS = 14
/** A copy of your data asks for a sign-in this recent. */
export const FRESH_MS = 15 * 60_000
/** Codes asked: 3 per email per 15 minutes, 10 per network address per hour; wrong codes: 10 per email per 15 minutes. */
export const LIMITS = { codesPerEmail: 3, codesPerIp: 10, wrongPerEmail: 10, codesPerHour: Number(process.env.SINGULAR_USERS_CODES_PER_HOUR ?? 1000), callsPerMinute: 120 }

export type SignUp = "anyone" | "invited" | "nobody"
export type UsersSettings = { signUp: SignUp; passwords: boolean; word: { one: string; many: string }; removeUnseenMonths: number | null; terms: string; termsVersion: string }
const DEFAULTS: UsersSettings = { signUp: "anyone", passwords: false, word: { one: "User", many: "Users" }, removeUnseenMonths: null, terms: "", termsVersion: "1" }

type UserRow = { id: string; name: string; email: string; emailVerified: boolean; createdAt: string; updatedAt: string; language: string | null; state: string | null; seenAt: string | null }

/** What Users offers the other plugins' code, as need("users"). */
export type UsersApi = {
  /** The user signed in on this browser (their own cookie: never a member's), or undefined. */
  who: (req: http.IncomingMessage) => Promise<Person | undefined>
  /** A user as a person, for a call made for them (an agent of theirs): undefined when blocked or gone. */
  person: (id: string) => Promise<Person | undefined>
  grantLive: (user: string, id: string) => Promise<boolean>
  /** The word the business uses for users on its screens ("Players", "Patients"). */
  word: () => Promise<{ one: string; many: string }>
  /** Set-Cookie lines that end this browser's user session. */
  signOutHeaders: () => string[]
  /** Answer the sign-in engine's own addresses (passkeys, the agent door) under /account/api. */
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>
  /** The engine itself, for the agent door (OAuth) to add to. */
  settings: () => Promise<UsersSettings>
}

/** Users' own tables, reached lazily: its migrations run when it loads, after its code starts. */
function lazyDb(ctx: PluginCtx): Db {
  let db: Db | undefined
  const get = () => (db ??= ctx.from<Db>("db"))
  return { query: (s, p) => get().query(s, p), one: (s, p) => get().one(s, p), tx: (fn) => get().tx(fn), asPlugin: { query: (s, p) => get().asPlugin.query(s, p), one: (s, p) => get().asPlugin.one(s, p) } }
}

const COOKIE_PREFIX = "singular-user"
export const USER_COOKIE = `${COOKIE_PREFIX}.session_token`

const isAdmin = (p: Person) => (p.kind ?? "member") === "member" && (p.role === "Owner" || p.role === "Admin")
const isMember = (p: Person) => (p.kind ?? "member") === "member" && p.id !== "outside"
const cleanEmail = (e: unknown) => {
  const v = String(e ?? "").trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || v.length > 254) throw new Refusal("bad_input", serverText("server.users.isNotAnEmailAddress", { value: String(e ?? "") }))
  return v
}
const newId = (p: string) => `${p}_${randomBytes(12).toString("base64url")}`

export default plugin({
  async start(ctx) {
    const db = lazyDb(ctx)
    const small = smallSecrets(ctx.dataDir)
    const business = () => {
      try {
        return readConfig(ctx.root).name
      } catch {
        return "this business"
      }
    }
    const mail = () => ctx.need<MailApi>("mail")
    const storage = () => ctx.need<StorageApi>("storage")
    const pages = () => ctx.need<PagesApi>("pages")
    // Dates on the Site in the user's own language and their region's way (their browser's), else the business's.
    const formatOf = (req: http.IncomingMessage) => ctx.need<LanguageApi>("language")?.format({ accept: String(req.headers["accept-language"] ?? "") })
    const dayFor = async (req: http.IncomingMessage) => {
      const f = await formatOf(req)
      return (at: string | number | Date) => (f ? f.day(at) : new Date(at).toISOString().slice(0, 10))
    }
    const show = (res: http.ServerResponse, state: PageState, status = 200, headers: Record<string, string | string[]> = {}) => sendState(res, { mark: business(), ...state }, status, pages(), headers)

    // ---------- settings ----------
    const settings = async (): Promise<UsersSettings> => {
      const rows = await db.query<{ key: string; value: any }>("select key, value from settings")
      const s: any = { ...DEFAULTS }
      for (const r of rows) if (r.key in DEFAULTS) s[r.key] = r.value
      return s
    }
    const setSetting = (key: keyof UsersSettings, value: unknown) => db.query("insert into settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value", [key, JSON.stringify(value)])

    // ---------- the sign-in engine ----------
    // Its secret is made from a key the vault keeps (an HMAC of a fixed text): the same on every box, never stored here.
    let secret: string | undefined
    const secretOf = async () => (secret ??= await engineSecret(small, "auth:users", "better-auth:users"))
    let built: { at: string; auth: any } | undefined
    const authOf = async () => {
      // Users sign in on the Site's own name when it has one (acme.com), else on this Singular's address.
      const at = ctx.need<{ address: () => string }>("site")?.address() || ctx.address() || "http://127.0.0.1"
      if (built?.at === at) return built.auth
      const host = new URL(at).hostname
      const auth = betterAuth({
        ...authBase({ at, name: business(), basePath: "/account/api", secret: await secretOf(), db: () => ctx.from<Db>("db"), cookiePrefix: COOKIE_PREFIX, idPrefix: "u", callsPerMinute: LIMITS.callsPerMinute, newId }),
        user: { additionalFields: { language: { type: "string", required: false, defaultValue: "en", input: false }, state: { type: "string", required: false, defaultValue: "active", input: false }, seenAt: { type: "date", required: false, input: false } } },
        emailAndPassword: { enabled: true, minPasswordLength: 12, maxPasswordLength: 256, autoSignIn: true },
        databaseHooks: {
          user: {
            create: {
              // Who may sign up is the team's setting: anyone, only people the team added, or nobody.
              before: async (u: any) => ((await settings()).signUp === "anyone" ? { data: u } : false),
            },
          },
        },
        plugins: [
          emailOTP({
            otpLength: 6,
            expiresIn: 600,
            allowedAttempts: 5,
            storeOTP: "hashed",
            sendVerificationOTP: async ({ email, otp }) => {
              await mail()?.send(email, { kind: "needed", subject: serverText("server.users.yourCodeFor", { business: business(), otp }), text: serverText("server.users.yourCodeForIsItWorks", { business: business(), otp }) })
            },
          }),
          passkey({ rpID: host, rpName: business(), origin: at }),
          organization({ allowUserToCreateOrganization: false }),
          // A user's own agent signs in as them (OAuth 2.1 with PKCE, the app registering itself, as MCP asks), and
          // gets a pass signed with the engine's key for this Site's agent door only.
          oauthProvider({
            disableJwtPlugin: true,
            storeTokens: "hashed",
            loginPage: "/account/agent/sign-in",
            consentPage: "/account/agent/consent",
            allowDynamicClientRegistration: true,
            allowUnauthenticatedClientRegistration: true,
            scopes: ["openid", "profile", "email", "offline_access"],
            resources: [`${at}/account/agent`],
            // Every app that registers may reach this one door: the Site's agent door, nothing else.
            clientRegistrationDefaultResources: [`${at}/account/agent`],
            clientRegistrationAllowedResources: [`${at}/account/agent`],
            // An agent app on the person's own computer comes back to 127.0.0.1 or localhost, over http.
            allowInsecureRedirectUri: (u: URL) => ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname),
          } as any),
        ],
        disabledPaths: ["/token"],
      } as any)
      built = { at, auth }
      return auth
    }
    const engine = async (name: string, body: Record<string, unknown>, req?: http.IncomingMessage): Promise<Said> => callEngine(await authOf(), name, body, req)
    const handleAuth = toNodeHandler(async (req) => {
      const response = await (await authOf()).handler(req)
      if (response.status >= 500) await db.one("select 1")
      return response
    })
    const nodeHandler = (req: http.IncomingMessage, res: http.ServerResponse) => handleAuth(withIp(req), res)

    // ---------- who ----------
    const cache = new Map<string, { at: number; u: UserCtx }>()
    const row = (id: string) => db.one<UserRow>('select * from "user" where id = $1', [id])
    const scope = async (id: string) => {
      const acts = (await db.query<{ for_user: string }>("select for_user from acts_for where user_id = $1 and state = 'on' order by made_at", [id])).map((r) => r.for_user)
      const ids = [id, ...acts]
      const groups = (await db.query<{ organizationId: string }>('select distinct "organizationId" from "member" where "userId" = any($1::text[])', [ids])).map((r) => r.organizationId)
      return { ids, groups }
    }
    const hasConsent = async (id: string, what: string) => !!(await db.one("select 1 from consents where user_id = $1 and what = $2 and withdrawn_at is null", [id, what]))
    const userCtx = async (u: UserRow): Promise<UserCtx> => {
      const s = await scope(u.id)
      const c: UserCtx = { id: u.id, name: u.name || u.email, email: u.email ?? null, language: u.language || "en", ids: s.ids, groups: s.groups, consents: { has: (what) => hasConsent(u.id, what) } }
      cache.set(u.id, { at: Date.now(), u: c })
      if (cache.size > 5000) for (const [k, v] of cache) if (Date.now() - v.at > 60_000) cache.delete(k)
      return c
    }
    const personOf = (u: { id: string; name: string; email: string }): Person => ({ id: u.id, name: u.name || u.email, role: "Guest", kind: "user" })
    const active = (u: UserRow | undefined) => !!u && (u.state ?? "active") === "active"

    const sessionOf = async (req: http.IncomingMessage) => {
      if (!cookies(req)[USER_COOKIE] && !cookies(req)[`__Secure-${USER_COOKIE}`]) return undefined
      const auth = await authOf()
      const h = new Headers({ cookie: String(req.headers.cookie ?? "") })
      try {
        return (await auth.api.getSession({ headers: h })) as { session: { id: string; createdAt: string; userId: string; token: string }; user: UserRow } | null
      } catch (e) {
        if (databaseAway(e)) throw e
        return null
      }
    }
    const who = async (req: http.IncomingMessage): Promise<Person | undefined> => {
      const s = await sessionOf(req)
      if (!s || !active(s.user)) return undefined
      if (!s.user.seenAt || Date.now() - +new Date(s.user.seenAt) > 60_000) await db.query('update "user" set "seenAt" = now() where id = $1', [s.user.id])
      await userCtx(s.user)
      return personOf(s.user)
    }
    const person = async (id: string) => {
      const u = await row(id)
      if (!active(u)) return undefined
      await userCtx(u!)
      return personOf(u!)
    }

    ctx.provide("users", {
      who,
      person,
      grantLive: async (user, id) => !!(await db.one(`select 1 from "oauthAccessToken" a left join "oauthRefreshToken" r on r.id = a."refreshId"
        where a.id = $1 and a."userId" = $2 and a.revoked is null and a."expiresAt" > now() and (a."refreshId" is null or (r.id is not null and r.revoked is null))`, [id, user])),

      word: async () => (await settings()).word,
      signOutHeaders: () => [`${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`],
      handler: nodeHandler,
      settings,
    } satisfies UsersApi)
    ctx.provide("users-scope", { scope })
    ctx.provide("users-mail", {
      addressOf: async (id: string) => (await row(id))?.email || undefined,
      hasConsent,
      unsubscribeLink: async (id: string) => `${ctx.need<{ address: () => string }>("site")?.address() || ctx.address()}/account/unsubscribe?u=${encodeURIComponent(id)}&t=${await unsubscribeToken(id)}`,
    })
    const unsubscribeToken = async (id: string) => (await small.mac("auth:users", Buffer.from(`unsubscribe:${id}`)))!.toString("base64url").slice(0, 32)

    // ctx.user in a tool a user called; ctx.notify everywhere.
    ctx.give("user", (_p, call) => {
      if (call?.person.kind !== "user") return undefined
      const c = cache.get(call.person.id)?.u
      return c ?? { id: call.person.id, name: call.person.name, email: null, language: "en", ids: [call.person.id], groups: [], consents: { has: (what: string) => hasConsent(call.person.id, what) } }
    })
    const notify = async (user: string, n: { title: string; body: string; link?: string }) => {
      const nudge = ctx.need<{ sendUser?: (id: string, n: { title: string; body: string; link?: string }) => Promise<boolean> }>("site-nudge")
      if (await nudge?.sendUser?.(user, n).catch(() => false)) return { by: "nudge" as const }
      const r = await mail()?.send({ user }, { kind: "needed", subject: n.title, text: `${n.body}${n.link ? `\n\n${n.link}` : ""}` })
      return { by: r?.queued ? ("mail" as const) : ("none" as const) }
    }
    ctx.give("notify", () => notify)

    // ---------- limits ----------
    const codesByEmail = new Limiter(LIMITS.codesPerEmail, 15 * 60_000, "codes-email", db)
    const codesByIp = new Limiter(LIMITS.codesPerIp, 3600_000, "codes-ip", db)
    const codesAll = new Limiter(LIMITS.codesPerHour, 3600_000, "codes-all", db)
    const wrong = new Limiter(LIMITS.wrongPerEmail, 15 * 60_000, "wrong", db)
    let warnedFull = 0
    const ceiling = async () => {
      if (!(await codesAll.blocked("all"))) return false
      if (Date.now() - warnedFull > 3600_000) {
        warnedFull = Date.now()
        ctx.log(`More than ${LIMITS.codesPerHour} sign-in codes were asked for in the last hour: new codes wait.`)
        await ctx.need<{ write: (l: { title: string; detail: string; plugin?: string; ok?: boolean }) => Promise<void> }>("activity")?.write({ title: serverText("server.users.signInCodesPausedMoreThan", { codesPerHour: LIMITS.codesPerHour }), detail: "Users · codes wait until the hour has passed", plugin: "users", ok: false }).catch(() => {})
      }
      return true
    }

    // ---------- pages ----------
    const next = (v: unknown) => safeNext(v, "/account")
    const q = (n: string) => (n !== "/account" ? `?next=${encodeURIComponent(n)}` : "")
    const refused = (res: http.ServerResponse) => show(res, { title: serverText("server.users.thatDidNotComeFromThis"), lead: serverText("server.users.goBackAndTryAgain") }, 403)

    const signInPage = async (res: http.ServerResponse, to: string, error?: string, status = 200, email = "") => {
      const s = await settings()
      return show(
        res,
        {
          title: serverText("server.users.signInTo", { business: business() }),
          lead: s.signUp === "anyone" ? serverText("server.users.newHereTheSameStepsMake") : undefined,
          error,
          form: {
            action: "/account/sign-in",
            hidden: { next: to },
            fields: [{ name: "email", type: "email", label: serverText("server.users.email"), autocomplete: "email webauthn", required: true, value: email }, ...(s.passwords ? [{ name: "password", type: "password", label: serverText("server.users.passwordOrLeaveItEmptyFor"), autocomplete: "current-password webauthn" }] : [])],
            buttons: [{ label: s.passwords ? serverText("server.users.continue") : serverText("server.users.emailMeACode") }],
          },
          alt: [{ href: `/account/passkey${q(to)}`, label: serverText("server.users.useAPasskey") }],
          foot: serverText("server.users.weEmailYouADigitCode"),
        },
        status,
      )
    }
    const codePage = (res: http.ServerResponse, email: string, to: string, error?: string, status = 200) =>
      show(
        res,
        {
          title: serverText("server.users.checkYourEmail"),
          lead: serverText("server.users.ifCanSignInHereA", { email }),
          error,
          form: { action: "/account/sign-in/code", hidden: { email, next: to }, fields: [{ name: "code", label: serverText("server.users.code"), code: true, autocomplete: "one-time-code", required: true, autofocus: true }], buttons: [{ label: serverText("server.users.signIn") }] },
          link: { href: `/account/sign-in${q(to)}`, label: serverText("server.users.useAnotherEmail") },
        },
        status,
      )
    const withCookies = (cs: string[]) => ({ "set-cookie": cs })

    /** After a sign-in: a new account gives its name and says yes to the terms first; then the passkey offer, once. */
    const afterIn = async (res: http.ServerResponse, userId: string, to: string, cs: string[], offerPasskey: boolean) => {
      const u = await row(userId)
      if (u && u.state === "erasing") return redirect(res, `/account/keep${q(to)}`, withCookies(cs))
      const terms = await hasConsent(userId, "terms")
      if (!u?.name || !terms) return redirect(res, `/account/welcome${q(to)}`, withCookies(cs))
      if (offerPasskey && !(await db.one('select 1 from "passkey" where "userId" = $1', [userId]))) return redirect(res, `/account/passkey/add${q(to)}`, withCookies(cs))
      return redirect(res, to, withCookies(cs))
    }

    const signedIn = async (req: http.IncomingMessage, res: http.ServerResponse, to: string) => {
      const s = await sessionOf(req)
      if (!s) {
        redirect(res, `/account/sign-in${q(to)}`)
        return undefined
      }
      if (s.user.state === "blocked") {
        show(res, { title: serverText("server.users.thisAccountIsBlocked"), lead: serverText("server.users.askWhy", { business: business() }) }, 403)
        return undefined
      }
      return s
    }

    const siteAddress = () => ctx.need<{ address: () => string }>("site")?.address() || ctx.address() || "http://127.0.0.1"
    /** The user an agent's pass is for: signed by the engine's key, for this Site's agent door, not ended. */
    const bearerUser = async (req: http.IncomingMessage) => {
      const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""))
      if (!m) return undefined
      const token = createHash("sha256").update(m[1]!).digest("base64url")
      const grant = await db.one<{ id: string; userId: string; resources: string[] }>(
        `select a.id, a."userId", a.resources from "oauthAccessToken" a left join "oauthRefreshToken" r on r.id = a."refreshId"
         where a.token = $1 and a.revoked is null and a."expiresAt" > now()
           and (a."refreshId" is null or (r.id is not null and r.revoked is null))`, [token])
      const who = grant?.resources?.includes(`${siteAddress()}/account/agent`) ? await person(grant.userId) : undefined
      return who && grant ? { person: who, id: grant.id } : undefined

    }
    const disconnect = async (id: string, client: string | null) => {
      await db.query(`with access as (delete from "oauthAccessToken" where "userId" = $1 and ($2::text is null or "clientId" = $2)),
        refresh as (delete from "oauthRefreshToken" where "userId" = $1 and ($2::text is null or "clientId" = $2))
        delete from "oauthConsent" where "userId" = $1 and ($2::text is null or "clientId" = $2)`, [id, client])
    }
    const rename = async (id: string, value: string) => {
      const name = value.trim().slice(0, 80)
      if (!name) throw new Refusal("bad_input", "Say your name.")
      await db.query('update "user" set name = $2, "updatedAt" = now() where id = $1', [id, name])
      cache.delete(id)
      return { name }
    }
    // Where an agent app finds how to sign in: this Site's door, and the engine that signs people in.
    ctx.route("/.well-known/oauth-protected-resource/account", async (req, res, url) => {
      if (req.method !== "GET" || url.pathname !== "/.well-known/oauth-protected-resource/account/agent") return false
      const at = siteAddress()
      return sendJson(res, 200, { resource: `${at}/account/agent`, authorization_servers: [`${at}/account/api`], scopes_supported: ["openid", "profile", "email", "offline_access"], bearer_methods_supported: ["header"], resource_name: `${business()}, as you` }, { "access-control-allow-origin": "*" })
    })
    ctx.route("/.well-known/oauth-authorization-server/account", async (req, res, url) => {
      if (req.method !== "GET" || url.pathname !== "/.well-known/oauth-authorization-server/account/api") return false
      req.url = "/account/api/.well-known/oauth-authorization-server"
      await nodeHandler(req, res)
      return true
    })

    ctx.route("/account", async (req, res, url) => {
      const p = url.pathname
      if (p === "/account/api" || p.startsWith("/account/api/")) {
        // Passwords are the team's switch: off, the engine's own password doors are closed too.
        if (/\/(sign-in|sign-up)\/email$/.test(p) && !(await settings()).passwords) return sendJson(res, 404, { message: serverText("server.users.passwordsAreSwitchedOffHereSign") })
        // Only the engine's addresses the pages and agents use: passkeys, the agent door, its keys. The rest (its own
        // sign-in, sign-up, account changes) goes through the pages, with their limits and checks.
        const rest = p.slice("/account/api".length)
        if (!["/passkey/", "/oauth2/", "/.well-known/", "/jwks"].some((x) => rest.startsWith(x))) return sendJson(res, 404, { message: serverText("server.users.notHereSignInOnAccount") })
        await nodeHandler(req, res)
        return true
      }
      if (p === "/account/sign-in" && req.method === "GET") {
        if (await who(req)) return redirect(res, next(url.searchParams.get("next")))
        return signInPage(res, next(url.searchParams.get("next")))
      }
      if (p === "/account/sign-in" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const f = await readBody(req)
        const to = next(f.next)
        let email: string
        try {
          email = cleanEmail(f.email)
        } catch (e: any) {
          return signInPage(res, to, e.message, 400, String(f.email ?? ""))
        }
        const s = await settings()
        if (s.passwords && f.password) {
          if (await wrong.blocked(email)) return signInPage(res, to, serverText("server.users.tooManyTriesWaitMinutesOr"), 429, email)
          const r = await engine("signInEmail", { email, password: String(f.password) }, req)
          if (!r.ok) {
            await wrong.hit(email)
            return signInPage(res, to, serverText("server.users.thatEmailAndPasswordDoNot"), 400, email)
          }
          await wrong.clear(email)
          return afterIn(res, r.body.user.id, to, r.cookies, true)
        }
        if ((await codesByEmail.blocked(email)) || (await codesByIp.blocked(ipOf(req)))) return codePage(res, email, to, serverText("server.users.tooManyCodesAskedForWait"), 429)
        if (await ceiling()) return codePage(res, email, to, serverText("server.users.codesArePausedForAShort"), 429)
        await codesByEmail.hit(email)
        await codesByIp.hit(ipOf(req))
        await codesAll.hit("all")
        // The same answer whether the email is known or not: a code goes out only to those who may sign in or up.
        const known = await db.one<UserRow>('select * from "user" where lower(email) = $1', [email])
        const may = known ? (known.state ?? "active") !== "blocked" : s.signUp === "anyone"
        if (may) await engine("sendVerificationOTP", { email, type: "sign-in" }, req)
        return redirect(res, `/account/sign-in/code?email=${encodeURIComponent(email)}${to !== "/account" ? `&next=${encodeURIComponent(to)}` : ""}`)
      }
      if (p === "/account/sign-in/code" && req.method === "GET") return codePage(res, String(url.searchParams.get("email") ?? ""), next(url.searchParams.get("next")))
      if (p === "/account/sign-in/code" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const f = await readBody(req)
        const to = next(f.next)
        const email = String(f.email ?? "").trim().toLowerCase()
        if (await wrong.blocked(email)) return codePage(res, email, to, serverText("server.users.tooManyWrongCodesWaitMinutes"), 429)
        const r = await engine("signInEmailOTP", { email, otp: String(f.code ?? "").replace(/\s+/g, "") }, req)
        if (!r.ok) {
          await wrong.hit(email)
          return codePage(res, email, to, serverText("server.users.thatCodeDoesNotMatchOr"), 400)
        }
        await wrong.clear(email)
        const u = r.body.user as UserRow
        if (u.state === "blocked") return show(res, { title: serverText("server.users.thisAccountIsBlocked"), lead: serverText("server.users.askWhy", { business: business() }) }, 403, withCookies(r.cookies))
        // A user the team added claims the account with their first code.
        if (u.state === "invited") await db.query(`update "user" set state = 'active' where id = $1`, [u.id])
        return afterIn(res, u.id, to, r.cookies, true)
      }
      if (p === "/account/welcome") {
        const s = await signedIn(req, res, next(url.searchParams.get("next")))
        if (!s) return true
        const st = await settings()
        const page = (error?: string, status = 200) =>
          show(
            res,
            {
              title: serverText("server.users.welcomeTo", { business: business() }),
              lead: serverText("server.users.yourNameAndAYesTo"),
              error,
              form: {
                action: "/account/welcome",
                hidden: { next: next(url.searchParams.get("next")) },
                fields: [
                  { name: "name", label: serverText("server.users.yourName"), autocomplete: "name", required: true, value: s.user.name },
                  { name: "terms", type: "checkbox", label: st.terms ? serverText("server.users.iAcceptTheTerms", { terms: st.terms }) : serverText("server.users.iAcceptSTermsAndPrivacy", { business: business() }), required: true },
                  { name: "news", type: "checkbox", label: serverText("server.users.sendMeNewsFromNowAnd", { business: business() }) },
                ],
                buttons: [{ label: serverText("server.users.continue") }],
              },
            },
            status,
          )
        if (req.method === "GET") return page()
        if (req.method !== "POST" || !sameOrigin(req)) return refused(res)
        const f = await readBody(req)
        const name = String(f.name ?? "").trim().slice(0, 80)
        if (!name) return page("Say your name.", 400)
        if (f.terms !== "yes") return page("Say yes to the terms to go on.", 400)
        await rename(s.user.id, name)
        if (!(await hasConsent(s.user.id, "terms"))) await db.query("insert into consents (user_id, what, version, how) values ($1, 'terms', $2, 'sign-up')", [s.user.id, st.termsVersion])
        if (f.news === "yes" && !(await hasConsent(s.user.id, "news"))) await db.query("insert into consents (user_id, what, how) values ($1, 'news', 'sign-up')", [s.user.id])
        cache.delete(s.user.id)
        const to = next(f.next)
        if (!(await db.one('select 1 from "passkey" where "userId" = $1', [s.user.id]))) return redirect(res, `/account/passkey/add${q(to)}`)
        return redirect(res, to)
      }
      if (p === "/account/passkey/add" && req.method === "GET") {
        const to = next(url.searchParams.get("next"))
        const s = await signedIn(req, res, to)
        if (!s) return true
        return show(res, { title: serverText("server.users.nextTimeUseYourFingerprintOr"), lead: serverText("server.users.aPasskeySignsYouInOn"), buttons: [], form: { action: "#passkey-add", hidden: { next: to }, fields: [], buttons: [{ label: serverText("server.users.makeAPasskey") }] }, link: { href: to, label: serverText("server.users.notNow") }, script: "/account/passkey.js" })
      }
      if (p === "/account/passkey" && req.method === "GET") {
        const to = next(url.searchParams.get("next"))
        return show(res, { title: serverText("server.users.signInWithAPasskey"), lead: serverText("server.users.yourDeviceAsksForYourFingerprint"), form: { action: "#passkey-sign-in", hidden: { next: to }, fields: [], buttons: [{ label: serverText("server.users.useMyPasskey") }] }, link: { href: `/account/sign-in${q(to)}`, label: serverText("server.users.emailMeACodeInstead") }, script: "/account/passkey.js" })
      }
      if (p === "/account/passkey.js" && req.method === "GET") {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache", "x-content-type-options": "nosniff" })
        res.end(await passkeyScript("/account/api", "/account", "use a code"))
        return true
      }
      if (p === "/account/keep") {
        const to = next(url.searchParams.get("next"))
        const s = await sessionOf(req)
        if (!s) return redirect(res, `/account/sign-in${q(to)}`)
        const due = await db.one("select due_at from requests where user_id = $1 and kind = 'erase' and state = 'waiting'", [s.user.id])
        if (req.method === "GET")
          return show(res, { title: serverText("server.users.yourAccountIsBeingErased"), lead: due ? serverText("server.users.onWithEverythingKeepsAboutYou", { value: (await dayFor(req))(due.due_at), business: business() }) : serverText("server.users.keepIt"), buttons: [{ action: "/account/keep", label: serverText("server.users.keepMyAccount"), hidden: { next: to } }, { action: "/account/sign-out", label: serverText("server.users.letItBeErased"), outline: true }] })
        if (req.method !== "POST" || !sameOrigin(req)) return refused(res)
        await db.query("update requests set state = 'cancelled', done_at = now() where user_id = $1 and kind = 'erase' and state = 'waiting'", [s.user.id])
        await db.query(`update "user" set state = 'active' where id = $1 and state = 'erasing'`, [s.user.id])
        await activity(`kept their account (cancelled erasing)`, s.user)
        return redirect(res, next((await readBody(req)).next))
      }
      if (p === "/account" && req.method === "GET") {
        const s = await signedIn(req, res, "/account")
        if (!s) return true
        if (s.user.state === "erasing") return redirect(res, "/account/keep")
        const u = s.user
        const agents = await db.query('select distinct c."clientId" as id, c.name from "oauthConsent" a join "oauthClient" c on c."clientId" = a."clientId" where a."userId" = $1', [u.id])
        const sessions = await db.query('select id, token, "userAgent", "updatedAt" from "session" where "userId" = $1 and "expiresAt" > now() order by "updatedAt" desc', [u.id])
        const keys = await db.query('select id, name, "createdAt" from "passkey" where "userId" = $1 order by "createdAt"', [u.id])
        const f = await formatOf(req)
        const groups = await db.query('select o.name, m.role from "member" m join "organization" o on o.id = m."organizationId" where m."userId" = $1 order by o.name', [u.id])
        const acts = await db.query('select a.for_user, a.state, a.asked_by, u.name, u.email from acts_for a join "user" u on u.id = a.for_user where a.user_id = $1 order by a.made_at', [u.id])
        const asked = await db.query(`select a.user_id, u.name, u.email from acts_for a join "user" u on u.id = a.user_id where a.for_user = $1 and a.state = 'asked' and a.asked_by = a.user_id order by a.made_at`, [u.id])
        return show(res, {
          title: u.name || serverText("server.users.yourAccount"),
          lead: u.email,
          sections: [
            ...(agents.length ? [{ title: serverText("users.connectedApps"), rows: agents.map((a) => ({ title: a.name || serverText("users.agentApp"), button: { action: "/account/agent/disconnect", label: serverText("users.disconnect"), hidden: { client: a.id } } })) }] : []),
            { title: serverText("server.users.waysToSignIn"), rows: [{ title: serverText("server.users.aCodeByEmail"), sub: u.email }, ...keys.map((k: any) => ({ title: k.name || serverText("server.users.aPasskey"), sub: serverText("server.users.made", { value: f ? f.day(k.createdAt) : new Date(k.createdAt).toISOString().slice(0, 10) }), button: { action: "/account/passkey/remove", label: serverText("server.users.remove"), outline: true, hidden: { id: k.id } } }))], empty: "" },
            { title: serverText("server.users.whereYouAreSignedIn"), rows: sessions.map((x: any) => ({ title: device(x.userAgent), sub: serverText("server.users.lastSeen", { value: f ? f.dateTime(x.updatedAt) : new Date(x.updatedAt).toISOString().slice(0, 16).replace("T", " ") }) })) },
            ...(groups.length ? [{ title: serverText("server.users.yourGroups"), rows: groups.map((g: any) => ({ title: g.name, sub: g.role === "owner" ? serverText("server.users.youLeadIt") : undefined })) }] : []),
            ...(acts.length || asked.length
              ? [
                  {
                    title: serverText("server.users.peopleYouActFor"),
                    rows: [
                      ...acts.map((a: any) => ({ title: a.name || a.email, sub: a.state === "on" ? serverText("server.users.youCanActForThem") : serverText("server.users.waitingForTheirYes") })),
                      ...asked.map((a: any) => ({ title: serverText("server.users.asksToActForYou", { email: a.name || a.email }), button: { action: "/account/act-for/yes", label: serverText("server.users.sayYes"), hidden: { user: a.user_id } } })),
                    ],
                  },
                ]
              : []),
          ],
          buttons: [
            { action: "/account/sign-out", label: serverText("server.users.signOut"), outline: true },
            { action: "/account/sign-out-everywhere", label: serverText("server.users.signOutEverywhere"), outline: true },
          ],
          link: { href: "/account/data", label: serverText("server.users.yourDataACopyConsentsErasing") },
        })
      }
      if (p === "/account/agent/disconnect" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const s = await signedIn(req, res, "/account")
        if (!s) return true
        await disconnect(s.user.id, String((await readBody(req)).client ?? ""))
        return redirect(res, "/account")
      }
      if (p === "/account/sign-out" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const r = await engine("signOut", {}, req)
        return redirect(res, "/account/sign-in", withCookies([...r.cookies, `${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`]))
      }
      if (p === "/account/sign-out-everywhere" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const s = await sessionOf(req)
        if (s) {
          await db.query('delete from "session" where "userId" = $1', [s.user.id])
          await disconnect(s.user.id, null)
        }
        return redirect(res, "/account/sign-in", withCookies([`${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`]))
      }
      if (p === "/account/passkey/remove" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const s = await signedIn(req, res, "/account")
        if (!s) return true
        await db.query('delete from "passkey" where id = $1 and "userId" = $2', [String((await readBody(req)).id ?? ""), s.user.id])
        return redirect(res, "/account")
      }
      if (p === "/account/act-for/yes" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const s = await signedIn(req, res, "/account")
        if (!s) return true
        const by = String((await readBody(req)).user ?? "")
        await db.query("update acts_for set state = 'on' where user_id = $1 and for_user = $2 and state = 'asked'", [by, s.user.id])
        await activity(`said yes to ${by} acting for them`, s.user)
        return redirect(res, "/account")
      }
      if (p === "/account/data" && req.method === "GET") {
        const s = await signedIn(req, res, "/account/data")
        if (!s) return true
        const cs = await db.query("select id, what, version, at, withdrawn_at from consents where user_id = $1 order by at", [s.user.id])
        const day = await dayFor(req)
        return show(res, {
          back: { href: "/account", label: serverText("server.users.yourAccount") },
          title: serverText("server.users.yourData"),
          lead: serverText("server.users.everythingKeepsAboutYouGetA", { business: business() }),
          sections: [
            {
              title: serverText("server.users.whatYouSaidYesTo"),
              rows: cs.map((c: any) => ({ title: c.what === "terms" ? serverText("server.users.theTermsAndPrivacyNotice") : c.what === "news" ? serverText("server.users.newsByEmail") : c.what, sub: c.withdrawn_at ? serverText("server.users.takenBack", { value: day(c.withdrawn_at) }) : serverText("server.users.since", { value: day(c.at) }), ...(c.withdrawn_at || c.what === "terms" ? {} : { button: { action: "/account/consent/withdraw", label: serverText("server.users.takeBack"), outline: true, hidden: { id: String(c.id) } } }) })),
            },
          ],
          buttons: [{ action: "/account/data/copy", label: serverText("server.users.getACopyOfMyData") }],
          link: { href: "/account/data/erase", label: serverText("server.users.eraseMyAccount") },
        })
      }
      if (p === "/account/data/copy" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const s = await signedIn(req, res, "/account/data")
        if (!s) return true
        // A copy of everything needs a fresh sign-in: a borrowed, open browser is not enough.
        if (Date.now() - +new Date(s.session.createdAt) > FRESH_MS) {
          await engine("signOut", {}, req)
          return redirect(res, `/account/sign-in?next=${encodeURIComponent("/account/data")}`, withCookies([`${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`]))
        }
        const copy = await exportOf(s.user.id)
        await activity("took a copy of their data", s.user)
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${business().replace(/[^A-Za-z0-9]+/g, "-").toLowerCase()}-my-data.json"`, "cache-control": "no-store" })
        res.end(JSON.stringify(copy, null, 2))
        return true
      }
      if (p === "/account/consent/withdraw" && req.method === "POST") {
        if (!sameOrigin(req)) return refused(res)
        const s = await signedIn(req, res, "/account/data")
        if (!s) return true
        await db.query("update consents set withdrawn_at = now() where id = $1 and user_id = $2 and what <> 'terms' and withdrawn_at is null", [Number((await readBody(req)).id ?? 0), s.user.id])
        await activity("took back a consent", s.user)
        return redirect(res, "/account/data")
      }
      if (p === "/account/data/erase") {
        const s = await signedIn(req, res, "/account/data/erase")
        if (!s) return true
        if (req.method === "GET")
          return show(res, {
            back: { href: "/account/data", label: serverText("server.users.yourData") },
            title: serverText("server.users.eraseYourAccount"),
            lead: serverText("server.users.youAreSignedOutNowAnd", { ERASE_WAIT_DAYS, business: business(), business1: business() }),
            buttons: [{ action: "/account/data/erase", label: serverText("server.users.eraseMyAccount"), danger: true }],
            link: { href: "/account/data", label: serverText("server.users.keepIt2") },
          })
        if (req.method !== "POST" || !sameOrigin(req)) return refused(res)
        await askErase(s.user.id, "self")
        await db.query('delete from "session" where "userId" = $1', [s.user.id])
        return show(res, { title: serverText("server.users.yourAccountWillBeErased"), lead: serverText("server.users.onSignInBeforeThenTo", { value: (await dayFor(req))(Date.now() + ERASE_WAIT_DAYS * DAY) }) }, 200, withCookies([`${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`]))
      }
      // ---------- a user's own agent ----------
      if (p === "/account/agent/sign-in" && req.method === "GET") {
        // The engine asks for a sign-in: after it, back to the same authorization, which then asks for a yes.
        const q = new URLSearchParams(url.search)
        q.delete("sig")
        q.delete("exp")
        return redirect(res, `/account/sign-in?next=${encodeURIComponent(`/account/api/oauth2/authorize?${q.toString()}`)}`)
      }
      if (p === "/account/agent/consent") {
        const s = await signedIn(req, res, `/account/agent/consent${url.search}`)
        if (!s) return true
        if (req.method === "GET") {
          const id = String(url.searchParams.get("client_id") ?? "")
          const c = await db.one<{ name: string | null; uri: string | null }>('select name, uri from "oauthClient" where "clientId" = $1', [id])
          const name = c?.name || "An agent app"
          return show(res, {
            title: serverText("agent.personConsent", { business: business() }),
            lead: serverText("users.agentLead", { business: business(), app: name }),
            buttons: [
              { action: "/account/agent/consent", label: serverText("server.users.allow"), hidden: { accept: "yes", oauth_query: url.search.slice(1) } },
              { action: "/account/agent/consent", label: serverText("server.users.deny"), outline: true, hidden: { accept: "no", oauth_query: url.search.slice(1) } },
            ],
          })
        }
        if (req.method !== "POST" || !sameOrigin(req)) return refused(res)
        const f = await readBody(req)
        const r = await engine("oauth2Consent", { accept: f.accept === "yes", oauth_query: String(f.oauth_query ?? "") }, req)
        const to = r.body?.url ?? r.body?.redirect_uri ?? r.body?.redirectURI
        if (!r.ok || typeof to !== "string") return show(res, { title: serverText("server.users.thatDidNotWork"), lead: String(r.body?.message ?? r.body?.error_description ?? "Start again from the agent app.") }, 400)
        if (f.accept === "yes") await activity(`let ${(await db.one<{ name: string }>('select name from "oauthClient" where "clientId" = $1', [new URLSearchParams(String(f.oauth_query)).get("client_id")]))?.name ?? "an agent app"} act for them`, s.user)
        res.writeHead(302, { location: to, "cache-control": "no-store" })
        res.end()
        return true
      }
      if (p === "/account/agent") {
        // The door a user's agent talks through (MCP): only the tools a plugin opens to users, as that user.
        if (req.headers.origin && !sameOrigin(req)) return sendJson(res, 403, { error: serverText("server.users.thisAddressAnswersAgentAppsNot") })
        const at = siteAddress()
        const who = await bearerUser(req)
        if (!who) return sendJson(res, 401, { error: "invalid_token", error_description: "Sign in first." }, { "www-authenticate": `Bearer resource_metadata="${at}/.well-known/oauth-protected-resource/account/agent"` })
        const agent = ctx.need<{ serveUser: (req: http.IncomingMessage, res: http.ServerResponse, body: unknown, p: Person, address: string, grantId: string) => Promise<void> }>("user-agent")
        if (!agent) return sendJson(res, 404, { error: "not_found", error_description: "The agent connection is not on here." })
        let body: unknown
        if (req.method === "POST")
          try {
            body = await readBody(req, 1024 * 1024)
          } catch (e) {
            if (e instanceof BodyTooLarge) throw e
            return sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: serverText("server.users.theBodyMustBeJson") } })
          }
        await agent.serveUser(req, res, body, who.person, at, who.id)
        return true
      }
      if (p === "/account/unsubscribe") {
        const id = String(url.searchParams.get("u") ?? "")
        const t = String(url.searchParams.get("t") ?? "")
        const ok = id && t && t === (await unsubscribeToken(id))
        // One click (RFC 8058): a mail app posts here; a person opening the link sees a page.
        if (ok && (req.method === "POST" || req.method === "GET")) {
          await db.query("update consents set withdrawn_at = now() where user_id = $1 and what = 'news' and withdrawn_at is null", [id])
          if (req.method === "POST") return sendJson(res, 200, { ok: true })
          return show(res, { title: serverText("server.users.noMoreNews"), lead: serverText("server.users.sendsYouNoMoreNewsCodes", { business: business() }) })
        }
        return show(res, { title: serverText("server.users.thisLinkNoLongerWorks"), lead: serverText("server.users.signInAndChangeItOn") }, 400)
      }
      return false
    })

    // ---------- data rights ----------
    const exportOf = async (id: string) => {
      const u = await row(id)
      const files = (await storage()?.userFiles(id)) ?? []
      return {
        about: `Everything ${business()} keeps about you, on ${new Date().toISOString()}.`,
        you: u && { id: u.id, name: u.name, email: u.email, language: u.language, made: u.createdAt, lastSeen: u.seenAt },
        consents: await db.query("select what, version, how, at, withdrawn_at from consents where user_id = $1 order by at", [id]),
        groups: await db.query('select o.name, m.role, m."createdAt" as since from "member" m join "organization" o on o.id = m."organizationId" where m."userId" = $1', [id]),
        actsFor: await db.query("select for_user, state, made_at from acts_for where user_id = $1", [id]),
        waysIn: (await db.query('select "providerId" from "account" where "userId" = $1', [id])).map((r: any) => r.providerId).concat((await db.query('select name from "passkey" where "userId" = $1', [id])).map((r: any) => `passkey: ${r.name ?? "unnamed"}`)),
        rows: (await storage()?.collect(id)) ?? [],
        files: files.map((f) => ({ plugin: f.plugin, name: f.name, type: f.type, size: f.size, at: f.at, base64: f.data.toString("base64") })),
      }
    }
    const askErase = async (id: string, by: string) => {
      await db.query("update requests set state = 'cancelled' where user_id = $1 and kind = 'erase' and state = 'waiting'", [id])
      await db.query("insert into requests (id, user_id, kind, due_at, made_by) values ($1, $2, 'erase', now() + make_interval(days => $3), $4)", [newId("req"), id, ERASE_WAIT_DAYS, by])
      await db.query(`update "user" set state = 'erasing' where id = $1`, [id])
      const u = await row(id)
      await activity(by === "self" ? `asked to be erased (in ${ERASE_WAIT_DAYS} days)` : `will be erased in ${ERASE_WAIT_DAYS} days, asked by the team`, u)
    }
    /** Erase now: every owned row by its table's rule, their files, then the account itself. The id is kept outside the database. */
    const eraseNow = async (id: string) => {
      const u = await row(id)
      const done = (await storage()?.erase(id)) ?? []
      await db.query('delete from "user" where id = $1', [id])
      await db.query("update requests set state = 'done', done_at = now() where user_id = $1 and kind = 'erase' and state = 'waiting'", [id])
      // Kept by the vault (names only), so a restore from an older backup erases them again.
      await small.set(`erased:${id}`, randomBytes(18).toString("base64url"))
      cache.delete(id)
      await ctx.need<{ write: (l: { title: string; detail: string; plugin?: string; ok?: boolean }) => Promise<void> }>("activity")?.write({ title: serverText("server.users.aUserWasErased", { id }), detail: `Users · ${done.map((d) => `${d.plugin}.${d.table}: ${d.deleted} deleted, ${d.cleared} cleared, ${d.kept} kept`).join("; ") || "no rows"}`, plugin: "users" }).catch(() => {})
      return { erased: u?.email ?? id, rows: done }
    }
    const activity = async (what: string, u: { id: string; name?: string; email?: string } | undefined) =>
      ctx.need<{ write: (l: { title: string; detail: string; plugin?: string; ok?: boolean }) => Promise<void> }>("activity")?.write({ title: `${u?.name || u?.email || "A user"} ${what}`, detail: `Users · ${u?.id ?? ""}`, plugin: "users" }).catch(() => {})

    // Due erasures, users never seen for too long, and erased users a restore brought back: on start and every hour.
    const sweep = async () => {
      for (const r of await db.query<{ user_id: string }>("select user_id from requests where kind = 'erase' and state = 'waiting' and due_at <= now()")) await eraseNow(r.user_id)
      const months = (await settings()).removeUnseenMonths
      if (months)
        for (const r of await db.query<{ id: string }>(`select id from "user" where coalesce("seenAt", "createdAt") < now() - make_interval(months => $1)`, [months])) await eraseNow(r.id)
      for (const n of await small.names("erased:")) {
        const id = n.slice("erased:".length)
        if (await row(id)) {
          ctx.log(`erasing ${id} again: a restore brought back a user who was erased`)
          await eraseNow(id)
        }
      }
    }
    let timer: NodeJS.Timeout | undefined
    ctx.onStarted(() => {
      void sweep().catch((e) => ctx.log(`the sweep failed: ${e?.message ?? e}`))
      timer = setInterval(() => void sweep().catch((e) => ctx.log(`the sweep failed: ${e?.message ?? e}`)), 3600_000)
      timer.unref()
    })
    stopUsers = () => timer && clearInterval(timer)

    // ---------- tools: the team's side first, for agents; then the user's own ----------
    const team = (p: Person) => {
      if (!isMember(p)) throw new Refusal("not_allowed", serverText("server.users.thisIsForTheTeam"))
      if (p.role === "Guest") throw new Refusal("not_allowed", serverText("server.users.aGuestDoesNotSeeThe"))
    }
    const admins = (p: Person) => {
      if (!isAdmin(p)) throw new Refusal("not_allowed", serverText("server.users.onlyTheOwnerAndAdminsCan"))
    }
    const target = async (given: unknown): Promise<UserRow> => {
      const v = String(given ?? "").trim()
      const u = await db.one<UserRow>('select * from "user" where id = $1 or lower(email) = lower($1)', [v])
      if (!u) throw new Refusal("bad_input", serverText("server.users.thereIsNoUserSayTheir", { v }))
      return u
    }
    const view = (u: UserRow) => ({ id: u.id, name: u.name || null, email: u.email, state: u.state ?? "active", language: u.language ?? "en", made: new Date(u.createdAt).toISOString(), lastSeen: u.seenAt ? new Date(u.seenAt).toISOString() : null })
    const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: "object", properties, required })
    const userArg: Schema = { type: "string", description: "The user's email or id (users.list has them)." }
    const asksAdmin = (_i: unknown, c: { person: Person }) => {
      admins(c.person)
      return {}
    }
    const groupOf = async (given: unknown) => {
      const g = await db.one<{ id: string; name: string; slug: string }>('select id, name, slug from "organization" where id = $1 or slug = lower($1) or lower(name) = lower($1)', [String(given ?? "").trim()])
      if (!g) throw new Refusal("bad_input", serverText("server.users.thereIsNoGroupUsersGroups", { given }))
      return g
    }

    ctx.tool("list", {
      roles: ["Owner", "Admin", "Member"],
      does: "View",
      about: "The business's users (people it serves, with an account on its Site): name, email, state and when last seen, newest first. Search by name or email; 100 at a time (page from 1).",
      input: obj({ search: { type: "string" }, page: { type: "integer", minimum: 1 } }),
      run: async (i: { search?: string; page?: number }, c) => {
        team(c.person)
        const like = `%${String(i.search ?? "").toLowerCase()}%`
        const rows = await db.query<UserRow>('select * from "user" where lower(email) like $1 or lower(name) like $1 order by "createdAt" desc limit 100 offset $2', [like, ((i.page ?? 1) - 1) * 100])
        const total = (await db.one<{ n: number }>('select count(*)::int as n from "user" where lower(email) like $1 or lower(name) like $1', [like]))!.n
        return { word: (await settings()).word, total, users: rows.map(view) }
      },
    })
    ctx.tool("get", {
      roles: ["Owner", "Admin", "Member"],
      does: "View",
      about: "One user: their account, consents, groups, who they act for, ways in and open requests.",
      input: obj({ user: userArg }, ["user"]),
      run: async (i: { user: string }, c) => {
        team(c.person)
        const u = await target(i.user)
        return {
          ...view(u),
          consents: await db.query("select what, version, how, at, withdrawn_at from consents where user_id = $1 order by at", [u.id]),
          groups: await db.query('select o.id, o.name, m.role from "member" m join "organization" o on o.id = m."organizationId" where m."userId" = $1', [u.id]),
          actsFor: await db.query("select for_user, state from acts_for where user_id = $1", [u.id]),
          passkeys: (await db.one<{ n: number }>('select count(*)::int as n from "passkey" where "userId" = $1', [u.id]))!.n,
          requests: await db.query("select kind, state, due_at, made_by from requests where user_id = $1 order by made_at desc", [u.id]),
        }
      },
    })
    const addOne = async (email: string, name: string, language?: string) => {
      const e = cleanEmail(email)
      const had = await db.one<UserRow>('select * from "user" where lower(email) = $1', [e])
      if (had) return { user: view(had), made: false }
      const id = newId("u")
      await db.query(`insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", language, state) values ($1, $2, $3, false, now(), now(), $4, 'invited')`, [id, String(name ?? "").trim().slice(0, 80), e, language ?? "en"])
      return { user: view((await row(id))!), made: true }
    }
    ctx.tool("add", {
      roles: ["Owner", "Admin", "Member"],
      does: "Edit",
      activity: (i: any) => serverText("server.users.addedAsAUser", { email: i.email }),
      about: "Add a user (the team): made as \"not signed in yet\"; they claim the account with their first email code, and are asked for their consents then. No mail is sent.",
      input: obj({ email: { type: "string" }, name: { type: "string" }, language: { type: "string" } }, ["email"]),
      run: async (i: { email: string; name?: string; language?: string }, c) => {
        team(c.person)
        return addOne(i.email, i.name ?? "", i.language)
      },
    })
    ctx.tool("import", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      asks: asksAdmin,
      activity: (_i: any, r: any) => serverText("server.users.importedUsers", { value: r?.made ?? 0 }),
      about: "Bring users in (owner and admins): rows of { email, name, language }, up to 10,000 at a time. Matched by email; each is made as \"not signed in yet\" and claims the account with their first code. Consents are never invented: they are asked at first sign-in.",
      input: obj({ rows: { type: "array", maxItems: 10000, items: { type: "object", properties: { email: { type: "string" }, name: { type: "string" }, language: { type: "string" } }, required: ["email"] } } }, ["rows"]),
      run: async (i: { rows: { email: string; name?: string; language?: string }[] }, c) => {
        admins(c.person)
        let made = 0
        let had = 0
        const bad: string[] = []
        // In batches of 500: one statement each, so 10,000 rows take seconds, not minutes.
        const clean: { email: string; name: string; language: string }[] = []
        const seen = new Set<string>()
        for (const r of i.rows) {
          try {
            const e = cleanEmail(r.email)
            if (seen.has(e)) continue
            seen.add(e)
            clean.push({ email: e, name: String(r.name ?? "").trim().slice(0, 80), language: String(r.language ?? "en").slice(0, 10) })
          } catch {
            bad.push(String(r.email))
          }
        }
        for (let k = 0; k < clean.length; k += 500) {
          const part = clean.slice(k, k + 500)
          const ids = part.map(() => newId("u"))
          const n = await db.query(
            `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt", language, state) select x.id, x.name, x.email, false, now(), now(), x.language, 'invited' from unnest($1::text[], $2::text[], $3::text[], $4::text[]) as x(id, name, email, language) where not exists (select 1 from "user" u where lower(u.email) = x.email) returning id`,
            [ids, part.map((p) => p.name), part.map((p) => p.email), part.map((p) => p.language)],
          )
          made += n.length
          had += part.length - n.length
        }
        return { made, alreadyThere: had, notEmails: bad.slice(0, 50), ...(bad.length > 50 ? { moreNotEmails: bad.length - 50 } : {}) }
      },
    })
    ctx.tool("block", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      asks: asksAdmin,
      activity: (i: any) => serverText("server.users.blocked", { user: i.user }),
      about: "Block a user (owner and admins): signed out everywhere at once and cannot sign in until unblocked. Their data stays.",
      input: obj({ user: userArg }, ["user"]),
      run: async (i: { user: string }, c) => {
        admins(c.person)
        const u = await target(i.user)
        await db.query(`update "user" set state = 'blocked' where id = $1`, [u.id])
        await db.query('delete from "session" where "userId" = $1', [u.id])
        await ctx.need<{ endUser?: (id: string) => Promise<void> }>("connection")?.endUser?.(u.id)
        cache.delete(u.id)
        return view((await row(u.id))!)
      },
    })
    ctx.tool("unblock", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      activity: (i: any) => serverText("server.users.unblocked", { user: i.user }),
      about: "Unblock a user (owner and admins): they can sign in again.",
      input: obj({ user: userArg }, ["user"]),
      run: async (i: { user: string }, c) => {
        admins(c.person)
        const u = await target(i.user)
        await db.query(`update "user" set state = 'active' where id = $1 and state = 'blocked'`, [u.id])
        return view((await row(u.id))!)
      },
    })
    ctx.tool("export", {
      roles: ["Owner", "Admin", "Member"],
      does: "View",
      asks: (i: any, c) => {
        team(c.person)
        return { title: serverText("server.users.makeACopyOfSData", { user: i.user }), about: "Everything kept about them, from every plugin." }
      },
      activity: (i: any) => serverText("server.users.madeACopyOfSData", { user: i.user }),
      about: "A copy of everything kept about a user (the team, when the user asks by other means): their account, consents, groups and every row and file each plugin's tables mark as theirs. Asks first when an agent calls it.",
      input: obj({ user: userArg }, ["user"]),
      run: async (i: { user: string }, c) => {
        team(c.person)
        return exportOf((await target(i.user)).id)
      },
    })
    ctx.tool("erase", {
      roles: ["Owner", "Admin"],
      does: "Delete",
      activity: (i: any) => serverText("server.users.erased", { user: i.user, value: i.now ? "" : ` (in ${ERASE_WAIT_DAYS} days)` }),
      about: `Erase a user (owner and admins): blocked at once and erased after ${ERASE_WAIT_DAYS} days unless they sign in and keep it; now: true erases at once. Each plugin's tables say what goes and what stays (a paid receipt stays, without the name). An erased user stays erased after a restore from a backup.`,
      input: obj({ user: userArg, now: { type: "boolean" } }, ["user"]),
      run: async (i: { user: string; now?: boolean }, c) => {
        admins(c.person)
        const u = await target(i.user)
        if (i.now) return eraseNow(u.id)
        await askErase(u.id, c.person.id)
        await db.query('delete from "session" where "userId" = $1', [u.id])
        return { user: u.email, erasedOn: new Date(Date.now() + ERASE_WAIT_DAYS * DAY).toISOString() }
      },
    })
    ctx.tool("consents", {
      roles: ["Owner", "Admin", "Member"],
      does: "View",
      about: "Who said yes to what (the team): each consent with its text's version, how and when, and when it was taken back. Filter by what (\"news\").",
      input: obj({ what: { type: "string" } }),
      run: async (i: { what?: string }, c) => {
        team(c.person)
        return db.query('select u.email, c.what, c.version, c.how, c.at, c.withdrawn_at from consents c join "user" u on u.id = c.user_id where ($1::text is null or c.what = $1) order by c.at desc limit 1000', [i.what ?? null])
      },
    })
    ctx.tool("settings", {
      roles: ["Owner", "Admin", "Member"],
      does: "View",
      about: "Users' settings: who may sign up (anyone, only people the team added, nobody), whether passwords are on, the word for users on the team's screens, and removing users not seen for some months.",
      run: async (_i, c) => {
        team(c.person)
        return settings()
      },
    })
    ctx.tool("set", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      asks: asksAdmin,
      activity: () => serverText("server.users.changedTheUsersSettings"),
      about: 'Change Users\' settings (owner and admins): signUp ("anyone", "invited": only people the team added, "nobody"), passwords (true: users may also sign in with a password), word ({ one: "Player", many: "Players" }: what the team\'s screens call users), removeUnseenMonths (a number, or null for never), terms (a line or a link) and termsVersion.',
      input: obj({
        signUp: { type: "string", enum: ["anyone", "invited", "nobody"] },
        passwords: { type: "boolean" },
        word: { type: "object", properties: { one: { type: "string", minLength: 1, maxLength: 30 }, many: { type: "string", minLength: 1, maxLength: 30 } }, required: ["one", "many"] },
        removeUnseenMonths: { type: ["integer", "null"], minimum: 1, maximum: 120 },
        terms: { type: "string", maxLength: 300 },
        termsVersion: { type: "string", maxLength: 30 },
      }),
      run: async (i: Partial<UsersSettings>, c) => {
        admins(c.person)
        for (const [k, v] of Object.entries(i)) if (v !== undefined && k in DEFAULTS) await setSetting(k as keyof UsersSettings, v)
        return settings()
      },
    })

    // Groups: users who belong together (a household, a client company, a class). Better Auth's organizations.
    ctx.tool("groups", {
      roles: ["Owner", "Admin", "Member"],
      does: "View",
      about: "Groups of users (a household, a client company, a class): each with its members and their role in it. Rows of a group are shared by its members, by the plugins' row rules.",
      run: async (_i, c) => {
        team(c.person)
        const gs = await db.query('select id, name, slug from "organization" order by name')
        const out = []
        for (const g of gs) out.push({ ...g, members: await db.query('select u.id, u.name, u.email, m.role from "member" m join "user" u on u.id = m."userId" where m."organizationId" = $1 order by u.name', [g.id]) })
        return out
      },
    })
    ctx.tool("group_make", {
      roles: ["Owner", "Admin", "Member"],
      does: "Edit",
      activity: (i: any) => serverText("server.users.madeTheGroup", { name: i.name }),
      about: "Make a group of users (the team), with users by email or id; the first one leads it.",
      input: obj({ name: { type: "string", minLength: 1, maxLength: 80 }, users: { type: "array", items: { type: "string" } } }, ["name"]),
      run: async (i: { name: string; users?: string[] }, c) => {
        team(c.person)
        const slug = `${i.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "group"}-${randomBytes(3).toString("hex")}`
        const who = await Promise.all((i.users ?? []).map(target))
        const auth = await authOf()
        if (who.length) {
          const g = await auth.api.createOrganization({ body: { name: i.name.trim(), slug, userId: who[0]!.id } })
          for (const u of who.slice(1)) await auth.api.addMember({ body: { userId: u.id, role: "member", organizationId: g.id } })
          return { id: g.id, name: g.name, members: who.map((u) => u.email) }
        }
        const id = randomBytes(16).toString("base64url")
        await db.query('insert into "organization" (id, name, slug, "createdAt") values ($1, $2, $3, now())', [id, i.name.trim(), slug])
        return { id, name: i.name.trim(), members: [] }
      },
    })
    ctx.tool("group_add", {
      roles: ["Owner", "Admin", "Member"],
      does: "Edit",
      activity: (i: any) => serverText("server.users.putInTheGroup", { user: i.user, group: i.group }),
      about: "Put a user in a group (the team). lead: true makes them lead it.",
      input: obj({ group: { type: "string" }, user: userArg, lead: { type: "boolean" } }, ["group", "user"]),
      run: async (i: { group: string; user: string; lead?: boolean }, c) => {
        team(c.person)
        const g = await groupOf(i.group)
        const u = await target(i.user)
        if (await db.one('select 1 from "member" where "organizationId" = $1 and "userId" = $2', [g.id, u.id])) return { group: g.name, user: u.email, already: true }
        await (await authOf()).api.addMember({ body: { userId: u.id, role: i.lead ? "owner" : "member", organizationId: g.id } })
        return { group: g.name, user: u.email }
      },
    })
    ctx.tool("group_remove", {
      roles: ["Owner", "Admin", "Member"],
      does: "Edit",
      activity: (i: any) => serverText("server.users.tookOutOfTheGroup", { user: i.user, group: i.group }),
      about: "Take a user out of a group (the team).",
      input: obj({ group: { type: "string" }, user: userArg }, ["group", "user"]),
      run: async (i: { group: string; user: string }, c) => {
        team(c.person)
        const g = await groupOf(i.group)
        const u = await target(i.user)
        const n = await db.query('delete from "member" where "organizationId" = $1 and "userId" = $2 returning id', [g.id, u.id])
        return { removed: n.length > 0 }
      },
    })
    ctx.tool("group_delete", {
      roles: ["Owner", "Admin"],
      does: "Delete",
      activity: (i: any) => serverText("server.users.deletedTheGroup", { group: i.group }),
      about: "Delete a group of users (owner and admins). Rows that belonged to the group stay, but nobody reaches them as a member of it.",
      input: obj({ group: { type: "string" } }, ["group"]),
      run: async (i: { group: string }, c) => {
        admins(c.person)
        const g = await groupOf(i.group)
        await db.query('delete from "organization" where id = $1', [g.id])
        return { deleted: g.name }
      },
    })
    ctx.tool("act_for", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      asks: asksAdmin,
      activity: (i: any) => serverText("server.users.letActFor", { user: i.user, for: i.for }),
      about: "Let one user act for another (owner and admins): a parent for a child, a carer for a patient. They then reach the other's own rows as if their own. on: false ends it.",
      input: obj({ user: userArg, for: userArg, on: { type: "boolean" } }, ["user", "for"]),
      run: async (i: { user: string; for: string; on?: boolean }, c) => {
        admins(c.person)
        const a = await target(i.user)
        const b = await target(i.for)
        if (a.id === b.id) throw new Refusal("bad_input", serverText("server.users.someoneAlwaysActsForThemselves"))
        if (i.on === false) await db.query("delete from acts_for where user_id = $1 and for_user = $2", [a.id, b.id])
        else await db.query("insert into acts_for (user_id, for_user, state, asked_by) values ($1, $2, 'on', $3) on conflict (user_id, for_user) do update set state = 'on'", [a.id, b.id, c.person.id])
        cache.delete(a.id)
        return { user: a.email, for: b.email, on: i.on !== false }
      },
    })

    // The user's own, for their pages and their own agent (places.users in plugin.json).
    ctx.tool("me", {
      does: "View",
      about: "You, as a user: your name, email, the groups you are in, and the people you act for.",
      run: async (_i, c) => {
        if (c.person.kind !== "user") throw new Refusal("not_allowed", serverText("server.users.thisIsForASignedIn"))
        const u = await target(c.person.id)
        return { ...view(u), groups: (await db.query('select o.id, o.name, m.role from "member" m join "organization" o on o.id = m."organizationId" where m."userId" = $1', [u.id])), actsFor: await db.query("select a.for_user as id, x.name, x.email from acts_for a join \"user\" x on x.id = a.for_user where a.user_id = $1 and a.state = 'on'", [u.id]) }
      },
    })
    ctx.tool("rename", {
      does: "Edit",
      about: "Change your own name.",
      input: obj({ name: { type: "string" } }, ["name"]),
      run: (i, c) => {
        if (c.person.kind !== "user") throw new Refusal("not_allowed", "This is for a signed-in user.")
        return rename(c.person.id, i.name)
      },
    })
    ctx.tool("my_data", {
      does: "View",
      about: "A copy of everything the business keeps about you, as a user: your account, consents, groups and your rows and files in every plugin.",
      run: async (_i, c) => {
        if (c.person.kind !== "user") throw new Refusal("not_allowed", serverText("server.users.thisIsForASignedIn"))
        return exportOf(c.person.id)
      },
    })
  },
  stop() {
    stopUsers?.()
  },
})

let stopUsers: (() => void) | undefined

/** A short name for the browser a session is in: "Firefox on a phone". */
function device(ua: unknown): string {
  const s = String(ua ?? "")
  const browser = /Edg\//.test(s) ? "Edge" : /Firefox\//.test(s) ? "Firefox" : /Chrome\//.test(s) ? "Chrome" : /Safari\//.test(s) ? "Safari" : "A browser"
  const where = /iPhone|Android.+Mobile|Mobile/.test(s) ? "a phone" : /iPad|Android/.test(s) ? "a tablet" : /Mac OS X|Windows|Linux|CrOS/.test(s) ? "a computer" : ""
  return where ? `${browser} on ${where}` : browser
}

