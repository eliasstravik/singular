// The sign-in engine's shared setup: Better Auth, once for Users (the people the business serves) and once for Members
// (its team). Each has its own tables (in its own plugin's schema), its own cookie and its own address; what they share
// is here: the secret (from a key the vault keeps), the database, the limits, the way a page calls the engine, and the
// passkey ceremony's script.
import { randomBytes } from "node:crypto"
import type http from "node:http"
import path from "node:path"
import * as esbuild from "esbuild"
import { singularDialect } from "./auth-db.ts"
import type { Small } from "./small.ts"
import type { Db } from "./types.ts"
import { ipOf } from "./page.ts"
import { databaseAway } from "./router.ts"
import { fetchClientDoc } from "./clientdoc.ts"
import { vaultClient } from "./vault.ts"

/** The engine's secret: an HMAC the vault makes of a fixed text with a key it keeps. The same on every box, never stored. */
export async function engineSecret(small: Small, name: string, text: string): Promise<string> {
  await small.make(name, "key")
  return (await small.mac(name, Buffer.from(text)))!.toString("hex")
}

/** The options both setups share. `at` is the address people sign in on; `idPrefix` names the people's ids. */
export function authBase(o: { at: string; name: string; basePath: string; secret: string; db: () => Db; cookiePrefix: string; idPrefix: string; callsPerMinute: number; newId: (prefix: string) => string }) {
  const u = new URL(o.at)
  const hosts = String(process.env.SINGULAR_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean)
  return {
    appName: o.name,
    baseURL: o.at,
    basePath: o.basePath,
    secret: o.secret,
    telemetry: { enabled: false },
    trustedOrigins: [o.at, ...hosts.map((h) => `${u.protocol}//${h}${u.port ? `:${u.port}` : ""}`)],
    database: { dialect: singularDialect(o.db), type: "postgres", transaction: true } as any,
    session: { expiresIn: 30 * 24 * 3600, updateAge: 24 * 3600 },
    rateLimit: { enabled: true, storage: "database", window: 60, max: o.callsPerMinute } as const,
    // The engine counts tries by the address Singular already worked out (the proxy's, only when it is trusted).
    advanced: { cookiePrefix: o.cookiePrefix, ipAddress: { ipAddressHeaders: [IP_HEADER] }, database: { generateId: ({ model }: { model: string }) => (model === "user" ? o.newId(o.idPrefix) : randomBytes(16).toString("base64url")) } } as any,
  }
}

export const IP_HEADER = "x-singular-client-ip"
/** A request for the engine's own addresses, with the address it came from in a header only Singular sets. */
export function withIp(req: http.IncomingMessage): http.IncomingMessage {
  req.headers[IP_HEADER] = ipOf(req)
  return req
}

/** What the engine said to a page: its answer and the cookies it set. */
export type Said = { ok: boolean; status: number; body: any; cookies: string[] }

/** Call one of the engine's own steps for a page, with the browser's cookies, and keep what it set. */
export async function callEngine(auth: any, name: string, body: Record<string, unknown> | undefined, req?: http.IncomingMessage): Promise<Said> {
  const headers = new Headers()
  if (req) {
    if (req.headers.cookie) headers.set("cookie", String(req.headers.cookie))
    if (req.headers["user-agent"]) headers.set("user-agent", String(req.headers["user-agent"]))
    headers.set(IP_HEADER, ipOf(req))
  }
  try {
    const r = await auth.api[name]({ ...(body ? { body } : {}), headers, returnHeaders: true })
    return { ok: true, status: 200, body: r.response, cookies: r.headers?.getSetCookie?.() ?? [] }
  } catch (e: any) {
    if (databaseAway(e)) throw e
    return { ok: false, status: e?.statusCode ?? 400, body: e?.body ?? { message: e?.message }, cookies: [] }
  }
}

/** The passkey ceremony in the browser, by the standard library for it: one script per engine address, bundled once. */
const scripts = new Map<string, string>()
export async function passkeyScript(api: string, home: string, fallback: string): Promise<string> {
  const kept = scripts.get(api)
  if (kept) return kept
  const r = await esbuild.build({
    stdin: {
      contents: `import { startRegistration, startAuthentication } from "@simplewebauthn/browser"
const api = ${JSON.stringify(api)}
const post = (p, body) => fetch(api + p, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })
const say = (t) => { let e = document.querySelector("[role=alert]"); if (!e) { e = document.createElement("p"); e.setAttribute("role", "alert"); e.style.color = "var(--danger, #c00)"; e.style.textAlign = "center"; document.querySelector("main")?.append(e) } e.textContent = t }
const next = () => { const n = document.querySelector("input[name=next]"); return n && n.value.startsWith("/") && !n.value.startsWith("//") ? n.value : ${JSON.stringify(home)} }
document.addEventListener("submit", async (ev) => {
  const f = ev.target
  const a = f.getAttribute("action")
  if (a !== "#passkey-add" && a !== "#passkey-sign-in") return
  ev.preventDefault()
  try {
    if (a === "#passkey-add") {
      const o = await (await fetch(api + "/passkey/generate-register-options", { credentials: "same-origin" })).json()
      const r = await startRegistration({ optionsJSON: o })
      const v = await post("/passkey/verify-registration", { response: r, name: navigator.platform || "This device" })
      if (!v.ok) throw new Error((await v.json()).message || "It did not save.")
    } else {
      const o = await (await fetch(api + "/passkey/generate-authenticate-options", { credentials: "same-origin" })).json()
      const r = await startAuthentication({ optionsJSON: o })
      const v = await post("/passkey/verify-authentication", { response: r })
      if (!v.ok) throw new Error("That passkey is not known here.")
    }
    location.href = next()
  } catch (e) { say(e && e.name === "NotAllowedError" ? ${JSON.stringify(`Cancelled. Try again, or ${fallback}.`)} : String(e && e.message || e)) }
}, true)
`,
      resolveDir: path.dirname(new URL(import.meta.url).pathname),
      loader: "js",
    },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2020",
    minify: true,
    logLevel: "silent",
  })
  const s = r.outputFiles[0]!.text
  scripts.set(api, s)
  return s
}

// ---------- agent apps: what both engines' OAuth providers share ----------

/** This computer's own names: an agent app on the person's computer comes back to one of them, over http. */
export const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"]

/**
 * A return address is the registered one exactly, except that an app on this computer may come back on any port (it
 * picks one when it starts: RFC 8252, 7.3).
 */
export function loopbackAnyPort(given: string, registered: readonly string[], standard: boolean): boolean {
  if (standard) return true
  try {
    const g = new URL(given)
    if (g.protocol !== "http:" || !LOOPBACK.includes(g.hostname)) return false
    return registered.some((r) => {
      const x = new URL(r)
      return x.protocol === "http:" && x.hostname === g.hostname && x.pathname === g.pathname && x.search === g.search
    })
  } catch {
    return false
  }
}

/**
 * How Better Auth's CIMD part fetches a client ID document: through the vault, which reads it with Better Auth's own
 * transport (the box has no other way out); in dev without a vault, here with the same transport.
 */
export async function cimdTransport(input: RequestInfo | URL): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const v = vaultClient()
  const d = v ? await v.clientDoc(url) : await fetchClientDoc(url)
  return new Response([204, 304].includes(d.status) ? null : d.body, { status: d.status, headers: d.headers })
}
