// The vault's stored sign-ins. Only the vault runs this: Singular and its plugins hold a handle and never a key.
//
// Three kinds of sign-in:
// - "key": a pasted key, added to each request as a header (Authorization: Bearer by default).
// - "server": a tool server's own sign-in (the standard sign-in for agents: discovery, a registered client, a code
//   with a proof key); the vault renews it itself.
// - "app": the business's own app entry at a service (its client ID and secret, typed on the vault's page), then the
//   same sign-in. Several accounts of one kind (five Google accounts) share it: typed once, every other one's link goes
//   straight to the service's sign-in.
//
// And one more, which no plugin may use: "work", the business's own app entry at a work-account service (Google,
// Microsoft or a company login), so people sign in to Singular with it. The vault keeps its secret, sends people there
// and takes the answer back; Singular only learns who signed in.
//
// A sign-in is added through a link the person opens in the browser: single use, 30 minutes. The link's page is the
// vault's own (the web proxy sends /_vault/ straight to it), so what is typed there never passes through Singular.
// Everything is kept in one file locked with the unlocking key in the vault's key folder: never in Singular's
// settings, the database, the repo or a backup.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import sodium from "libsodium-wrappers"
import dns from "node:dns/promises"
import fs from "node:fs"
import net from "node:net"
import type http from "node:http"
import path from "node:path"
import * as openid from "openid-client"
import { page, type PageState, plainBody, readBody, redirect, sendPage } from "./page.ts"
import { showOnce, type SmallOp, smallOp, type SmallStore } from "./small.ts"

export type Kind = "key" | "server" | "app" | "work"
/** The kinds an account for plugins can be. */
export const KINDS: Kind[] = ["key", "server", "app"]
export type KeyState = "waiting" | "connected" | "again"

/** What the vault keeps for one handle. The secret part never leaves the vault. */
type Kept = {
  handle: string
  kind: Kind
  title: string
  /** The service's address: where the person signs in, and where its key is changed. */
  service: string
  /** host or host:port the key may be sent toward. */
  allow: string[]
  /** For a pasted key: the header it goes in, with {key} where the key goes. */
  header?: string
  scope?: string
  /** For an app entry, where the service signs in, when it does not say so itself. */
  authorize?: string
  token?: string
  /** For an app entry: the other accounts (handles) whose app entry this one may use, so it is typed only once. */
  clients?: string[]
  /** For an app entry: its client ID and secret as typed, kept from then on, also before the sign-in finishes. */
  app?: { clientId: string; clientSecret?: string }
  state: KeyState
  expiresAt?: number
  connectedAt?: number
  why?: string
  secret?: { key?: string; access?: string; refresh?: string; clientId?: string; clientSecret?: string; tokenUrl?: string; resource?: string }
  /** For a work account: where people sign in, the issuer its answers must name, and the directory they must be from. */
  work?: { authorize: string; token: string; issuer: string; tenant?: string }
}

/** A work-account sign-in under way: kept in memory for 10 minutes. */
type WorkFlow = { handle: string; verifier: string; nonce: string; redirect: string; endsAt: number }
export type WorkAnswer = { ok: true; handle: string; email: string; verified: boolean; name: string } | { ok: false; message: string }

type Link = {
  token: string
  handle: string
  endsAt: number
  /** The business's name, for the page's mark. */
  mark: string
  /** Singular's own address, where the service sends the person back. */
  address: string
  /** The sign-in under way: its state, proof key and client. */
  flow?: { state: string; verifier: string; clientId: string; clientSecret?: string; tokenUrl: string; resource?: string }
}

/** A link to the page that shows a webhook's secret once, or takes the sender's own. */
type SecretLink = { token: string; name: string; title: string; mark: string; endsAt: number }

type Store = { keys: Record<string, Kept>; links: Record<string, Link>; small?: SmallStore; secretLinks?: Record<string, SecretLink> }

export const LINK_MINUTES = 30
const HIDDEN = "[kept by the vault]"

export type LinkInput = {
  handle: string
  kind: Kind
  title: string
  service: string
  allow?: string[]
  header?: string
  scope?: string
  authorize?: string
  token?: string
  /** For an app entry: other accounts of the same kind whose app entry it may use (typed there once already). */
  clients?: string[]
  mark?: string
  address: string
}

export type UseInput = { handle: string; plugin: string; who: string; method?: string; url: string; headers?: Record<string, string>; body?: string }
export type UseAnswer =
  | { ok: true; status: number; headers: Record<string, string>; body: string; state: KeyState }
  | { ok: false; error: "not_allowed" | "needs_sign_in" | "failed" | "bad_input"; message: string; state?: KeyState }

/** The host:port of an address, with the scheme's own port when none is written. */
function target(u: URL) {
  return { host: u.hostname.toLowerCase().replace(/^\[|\]$/g, ""), port: u.port || (u.protocol === "http:" ? "80" : "443") }
}

/** May a key go to this address? An allowed entry is a host (its scheme's own port) or host:port. */
export function allowedFor(allow: string[], url: URL): boolean {
  if (!/^https?:$/.test(url.protocol)) return false
  const t = target(url)
  return allow.some((a) => {
    const m = /^(.+?)(?::(\d+))?$/.exec(a.toLowerCase())
    if (!m) return false
    return m[1] === t.host && (m[2] ? m[2] === t.port : t.port === (url.protocol === "http:" ? "80" : "443"))
  })
}

/**
 * Whether an address is on this machine or a private network: localhost and single names (a box's own, like "vault"),
 * .local and .internal, and private, loopback, link-local and shared IPv4 and IPv6 ranges (also as an IPv4 inside IPv6).
 * A name that resolves to one counts too (looked up first), so a public name cannot point inside.
 */
export async function isLocal(u: URL): Promise<boolean> {
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  if (localIp(host) || isLocalName(host)) return true
  if (net.isIP(host)) return false
  try {
    const all = await dns.lookup(host, { all: true, verbatim: true })
    return all.some((a) => localIp(a.address))
  } catch {
    return false
  }
}

function isLocalName(h: string) {
  return h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan") || h.endsWith(".home.arpa") || (!net.isIP(h) && !h.includes("."))
}

function localIp(h: string): boolean {
  // An IPv4 address inside IPv6, as written (::ffff:10.0.0.1) or as a URL writes it (::ffff:a00:1).
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h)
  const v4 = hex ? [parseInt(hex[1]!, 16) >> 8, parseInt(hex[1]!, 16) & 255, parseInt(hex[2]!, 16) >> 8, parseInt(hex[2]!, 16) & 255].join(".") : (/^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h)?.[1] ?? h)
  if (net.isIPv4(v4)) {
    const [a, b] = v4.split(".").map(Number) as [number, number]
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
  }
  if (net.isIPv6(h)) return h === "::1" || h === "::" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h)
  return false
}

/** The address a key is used toward, as written in an allow list: host, or host:port when not the usual one. */
export function hostOf(address: string): string {
  const u = new URL(address)
  const t = target(u)
  return t.port === (u.protocol === "http:" ? "80" : "443") ? t.host : `${t.host}:${t.port}`
}

/** The locked file's first line: libsodium's secretbox (XSalsa20-Poly1305) follows, its nonce first. */
const SEALED = Buffer.from("SINGULAR-VAULT-2\n")

/** Get libsodium ready: once, before a Keys is made (startVault does it). */
export const sodiumReady = () => sodium.ready

/** The key the unlock key stands for: libsodium's generic hash (BLAKE2b) of it, 32 bytes. */
export const keyOf = (unlockKey: string) => Buffer.from(sodium.crypto_generichash(sodium.crypto_secretbox_KEYBYTES, Buffer.from(unlockKey.trim(), "utf8")))

/** Lock the store with libsodium's secretbox. */
function lock(key: Buffer, plain: string): Buffer {
  const nonce = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES)
  return Buffer.concat([SEALED, nonce, sodium.crypto_secretbox_easy(Buffer.from(plain, "utf8"), nonce, key)])
}

/** Open the key store with libsodium. */
function unlock(file: Buffer, unlockKey: string): string {
  if (!file.subarray(0, SEALED.length).equals(SEALED)) throw new Error("The vault does not recognize this key store.")
  const b = file.subarray(SEALED.length)
  const n = sodium.crypto_secretbox_NONCEBYTES
  return Buffer.from(sodium.crypto_secretbox_open_easy(b.subarray(n), b.subarray(0, n), keyOf(unlockKey))).toString("utf8")
}

export class Keys {
  private file: string
  private key: Buffer
  private s: Store = { keys: {}, links: {} }
  private log: (line: string) => void

  constructor(keyDir: string, unlockKey: string, log: (line: string) => void) {
    this.file = path.join(keyDir, "accounts.sealed")
    this.key = keyOf(unlockKey)
    this.log = log
    if (fs.existsSync(this.file)) {
      this.s = JSON.parse(unlock(fs.readFileSync(this.file), unlockKey))
    }
  }

  /**
   * A new unlock key: every stored sign-in and secret is locked again with it. Crash-safe: the new key and the newly
   * locked store are written beside the old ones first, then the store, then the key take their places; a start that
   * finds the new key left over finishes the swap (or drops it, when the store is still the old one).
   */
  rotate(keyDir: string): { at: string; accounts: number } {
    const next = randomBytes(32).toString("base64") + "\n"
    const nextKey = keyOf(next)
    fs.writeFileSync(path.join(keyDir, "unlock.key.next"), next, { mode: 0o600 })
    fs.writeFileSync(this.file + ".next", lock(nextKey, JSON.stringify(this.s)), { mode: 0o600 })
    fs.renameSync(this.file + ".next", this.file)
    fs.renameSync(path.join(keyDir, "unlock.key.next"), path.join(keyDir, "unlock.key"))
    this.key = nextKey
    this.log("the unlock key is new: every stored sign-in is locked again with it")
    return { at: new Date().toISOString(), accounts: Object.keys(this.s.keys ?? {}).length }
  }

  /** One operation on the small secrets (src/small.ts): the answer, never a value but a code app's while it is set up. */
  small(o: SmallOp) {
    this.s.small ??= {}
    const r = smallOp(this.s.small, o)
    if (r.changed) this.save()
    return r.answer
  }

  /** A link to the vault's own page for one webhook's secret: single use, 30 minutes. */
  secretLink(i: { name: string; title: string; mark?: string; address: string }) {
    this.s.secretLinks ??= {}
    if (!this.s.small?.[i.name]) throw new Error("There is no such secret.")
    const token = randomBytes(24).toString("base64url")
    const endsAt = Date.now() + LINK_MINUTES * 60_000
    this.s.secretLinks[token] = { token, name: i.name, title: i.title.slice(0, 120), mark: i.mark ?? "", endsAt }
    this.save()
    return { link: `${i.address.replace(/\/$/, "")}/_vault/secret/${token}`, endsAt: new Date(endsAt).toISOString() }
  }

  private async secretPage(req: http.IncomingMessage, res: http.ServerResponse, token: string): Promise<boolean> {
    const l = this.s.secretLinks?.[token]
    if (!l || l.endsAt < Date.now()) return this.gone(res)
    const form = (lead: string, error?: string): PageState => ({
      title: `${l.title}: its secret`,
      mark: l.mark,
      lead,
      error,
      form: { action: `/_vault/secret/${token}`, fields: [{ name: "secret", label: "The sender's own secret", type: "password", autocomplete: "off" }], buttons: [{ label: "Use the sender's own" }] },
      foot: "This link works once. The secret stays in the vault: no tool, agent or backup ever shows it.",
    })
    if (req.method === "GET") {
      const v = showOnce(this.s.small ??= {}, l.name)
      this.save()
      return this.show(res, form(v ? `Give the sender this secret: ${v} . It is shown this once. Or paste the sender's own below.` : "It was shown once already. Paste the sender's own secret below, or ask for a new link to replace it."))
    }
    if (req.method !== "POST") return false
    let b: Record<string, any>
    try {
      b = await readBody(req, 16 * 1024)
    } catch {
      return this.show(res, form("Paste the sender's own secret.", "That was too long."), 413)
    }
    try {
      smallOp(this.s.small ??= {}, { op: "set", name: l.name, value: String(b.secret ?? "").trim() })
    } catch (e: any) {
      return this.show(res, form("Paste the sender's own secret.", e.message), 400)
    }
    delete this.s.secretLinks![token]
    this.save()
    return this.show(res, { title: `${l.title} checks the sender's secret now`, mark: l.mark, lead: "It is kept by the vault. You can close this page." })
  }

  private save() {
    const now = Date.now()
    for (const [t, l] of Object.entries(this.s.links)) if (l.endsAt < now) delete this.s.links[t]
    for (const [t, l] of Object.entries(this.s.secretLinks ?? {})) if (l.endsAt < now) delete this.s.secretLinks![t]
    const tmp = this.file + ".part"
    fs.writeFileSync(tmp, lock(this.key, JSON.stringify(this.s)), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }

  /** How many sign-ins it holds that can be used. */
  holds() {
    return Object.values(this.s.keys).filter((k) => k.state === "connected").length
  }

  /** The handles and their state: never a value. */
  list() {
    return Object.values(this.s.keys).map((k) => ({ handle: k.handle, kind: k.kind, title: k.title, service: k.service, allow: k.allow, state: k.state, ...(k.expiresAt ? { expiresAt: new Date(k.expiresAt).toISOString() } : {}), ...(k.connectedAt ? { connectedAt: new Date(k.connectedAt).toISOString() } : {}), ...(k.why ? { why: k.why } : {}) }))
  }

  /** A new sign-in link for a handle (a new one, or one that needs signing in again). The old link stops working. */
  link(i: LinkInput): { link: string; endsAt: string } {
    if (!/^[a-z0-9_-]{4,64}$/i.test(i.handle)) throw new Error("A handle is 4 to 64 letters, digits, dashes or underscores.")
    if (![...KINDS, "work"].includes(i.kind)) throw new Error(`A sign-in's kind is one of: ${KINDS.join(", ")}.`)
    const service = new URL(i.service)
    if (!/^https?:$/.test(service.protocol)) throw new Error("A service's address starts with https://.")
    const had = this.s.keys[i.handle]
    const allow = i.allow?.length ? i.allow.map((a) => a.toLowerCase()) : [hostOf(i.service)]
    this.s.keys[i.handle] = {
      ...(had ?? {}),
      handle: i.handle,
      kind: i.kind,
      title: i.title,
      service: i.service,
      allow,
      // Signing in again names only the account: what it signs in with stays as it was given.
      header: i.header ?? had?.header,
      scope: i.scope ?? had?.scope,
      authorize: i.authorize ?? had?.authorize,
      token: i.token ?? had?.token,
      ...(i.clients ? { clients: i.clients.filter((h) => h !== i.handle) } : {}),
      state: had?.state === "connected" ? "connected" : had ? "again" : "waiting",
    }
    // Where a key may go is what the person saw when they gave it: a new list, or a new service, needs a new sign-in.
    if (had && (had.service !== i.service || JSON.stringify([...had.allow].sort()) !== JSON.stringify([...allow].sort()))) {
      const k = this.s.keys[i.handle]!
      delete k.secret
      delete k.app
      k.state = "again"
      k.why = "Where it may be sent changed: sign in again."
    }
    for (const [t, l] of Object.entries(this.s.links)) if (l.handle === i.handle) delete this.s.links[t]
    const token = randomBytes(24).toString("base64url")
    const endsAt = Date.now() + LINK_MINUTES * 60_000
    this.s.links[token] = { token, handle: i.handle, endsAt, mark: i.mark ?? "", address: i.address.replace(/\/$/, "") }
    this.save()
    return { link: `${i.address.replace(/\/$/, "")}/_vault/link/${token}`, endsAt: new Date(endsAt).toISOString() }
  }

  remove(handle: string) {
    const had = !!this.s.keys[handle]
    delete this.s.keys[handle]
    for (const [t, l] of Object.entries(this.s.links)) if (l.handle === handle) delete this.s.links[t]
    this.save()
    return had
  }

  /** Wipe every stored sign-in: what was kept is gone; each reads "sign in again". */
  revoke() {
    const out = Object.values(this.s.keys).map((k) => ({ handle: k.handle, title: k.title, service: k.service, kind: k.kind, had: k.state === "connected" }))
    for (const k of Object.values(this.s.keys)) {
      delete k.secret
      delete k.app
      k.state = "again"
      k.why = "Wiped by revoke."
    }
    this.s.links = {}
    this.save()
    return out
  }

  private again(k: Kept, why: string) {
    k.state = "again"
    k.why = why
    this.save()
    this.log(`${k.title} needs sign-in again: ${why}`)
  }

  /** Renew an expiring sign-in with its refresh key. False when it cannot be renewed. */
  private async renew(k: Kept): Promise<boolean> {
    const s = k.secret
    if (!s?.refresh || !s.tokenUrl || !s.clientId) return false
    try {
      const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: s.refresh, client_id: s.clientId })
      if (s.clientSecret) body.set("client_secret", s.clientSecret)
      if (s.resource) body.set("resource", s.resource)
      const r = await fetch(s.tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body, redirect: "manual" })
      if (!r.ok) return false
      const t: any = await r.json()
      if (!t.access_token) return false
      s.access = t.access_token
      if (t.refresh_token) s.refresh = t.refresh_token
      k.expiresAt = t.expires_in ? Date.now() + Number(t.expires_in) * 1000 : undefined
      this.save()
      this.log(`${k.title}: renewed`)
      return true
    } catch {
      return false
    }
  }

  /**
   * Send one request with a handle's key: only toward an address the key may go to, never following a redirect, and
   * with every kept value taken out of the answer before it goes back.
   */
  async use(i: UseInput): Promise<UseAnswer> {
    const k = this.s.keys[i.handle]
    if (!k) return { ok: false, error: "needs_sign_in", message: "The vault has no sign-in for this account." }
    if (k.kind === "work") return { ok: false, error: "not_allowed", message: `${k.title} is for signing people in, not for plugins.` }
    let url: URL
    try {
      url = new URL(i.url)
    } catch {
      return { ok: false, error: "bad_input", message: `"${i.url}" is not an address.` }
    }
    if (!allowedFor(k.allow, url)) return { ok: false, error: "not_allowed", message: `${k.title} may only be used toward ${k.allow.join(", ")}, not ${hostOf(url.href)}.` }
    if (k.state !== "connected" || !k.secret) return { ok: false, error: "needs_sign_in", message: `${k.title} needs sign-in again.`, state: k.state }
    if (k.expiresAt && k.expiresAt - 60_000 < Date.now() && !(await this.renew(k))) {
      this.again(k, "Its sign-in ran out and could not be renewed.")
      return { ok: false, error: "needs_sign_in", message: `${k.title} needs sign-in again.`, state: "again" }
    }
    const send = async () => {
      const headers = new Headers()
      for (const [h, v] of Object.entries(i.headers ?? {})) if (!/^(host|authorization|cookie|proxy-authorization|content-length)$/i.test(h)) headers.set(h, v)
      if (k.kind === "key") {
        const [name, value] = splitHeader(k.header ?? "Authorization: Bearer {key}")
        headers.set(name, value.replace("{key}", k.secret!.key ?? ""))
      } else headers.set("authorization", `Bearer ${k.secret!.access}`)
      const method = (i.method ?? "GET").toUpperCase()
      return fetch(url, { method, headers, body: i.body && !["GET", "HEAD"].includes(method) ? Buffer.from(i.body, "base64") : undefined, redirect: "manual" })
    }
    let r: Response
    try {
      r = await send()
      if (r.status === 401 && k.kind !== "key" && (await this.renew(k))) r = await send()
    } catch (e: any) {
      return { ok: false, error: "failed", message: `${hostOf(url.href)} could not be reached: ${e?.cause?.code ?? e?.message ?? e}` }
    }
    if (r.status === 401) this.again(k, `${hostOf(url.href)} said the sign-in is not valid any more.`)
    const headers: Record<string, string> = {}
    r.headers.forEach((v, h) => {
      if (!/^(set-cookie|content-length|content-encoding|transfer-encoding|connection)$/i.test(h)) headers[h] = this.hide(v)
    })
    let body = Buffer.from(await r.arrayBuffer())
    const type = headers["content-type"] ?? ""
    if (/json|text|xml|event-stream|javascript|x-www-form/i.test(type) || !type) body = Buffer.from(this.hideJson(this.hide(body.toString("utf8"))))
    return { ok: true, status: r.status, headers, body: body.toString("base64"), state: k.state }
  }

  /** Every value the vault keeps, taken out of text going back to Singular. */
  private hide(text: string) {
    for (const k of Object.values(this.s.keys))
      for (const v of Object.values(k.secret ?? {})) if (typeof v === "string" && v.length >= 6 && text.includes(v)) text = text.split(v).join(HIDDEN)
    return text
  }

  /** New keys in an answer (a service handing out a token) never reach Singular. */
  private hideJson(text: string) {
    return text.replace(/("(?:access_token|refresh_token|id_token|client_secret|api_key|apiKey|secret)"\s*:\s*)"(?:[^"\\]|\\.)*"/g, `$1"${HIDDEN}"`)
  }

  // ---------- work accounts: people signing in to Singular with Google, Microsoft or a company login ----------

  private flows = new Map<string, WorkFlow>()

  /** Where to send a person to sign in with a work account; null when it is not on. */
  workStart(handle: string, redirect: string): { url: string } | null {
    const k = this.s.keys[handle]
    if (!k || k.kind !== "work" || k.state !== "connected" || !k.work || !k.secret?.clientId) return null
    const now = Date.now()
    for (const [st, f] of this.flows) if (f.endsAt < now) this.flows.delete(st)
    const state = openid.randomState()
    const verifier = openid.randomPKCECodeVerifier()
    const nonce = openid.randomNonce()
    this.flows.set(state, { handle, verifier, nonce, redirect, endsAt: now + 10 * 60_000 })
    const to = openid.buildAuthorizationUrl(workConfig(k.work, k.secret.clientId, k.secret.clientSecret), {
      redirect_uri: redirect,
      scope: "openid email profile",
      state,
      nonce,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      prompt: "select_account",
    })
    return { url: to.href }
  }

  /**
   * The person came back: trade the code for who they are, at the service itself, with openid-client (the certified
   * OpenID Connect library): PKCE, state, nonce, and the ID token's issuer, audience and times. The answer comes straight
   * from the token address over a checked connection, which OpenID Connect lets stand in for the signature.
   */
  async workFinish(state: string, code: string): Promise<WorkAnswer> {
    const f = this.flows.get(state)
    this.flows.delete(state)
    if (!f || f.endsAt < Date.now()) return { ok: false, message: "That sign-in took too long or was used already. Try again." }
    const k = this.s.keys[f.handle]
    if (!k || k.kind !== "work" || k.state !== "connected" || !k.work || !k.secret?.clientId) return { ok: false, message: "That work account is not switched on any more." }
    try {
      const back = new URL(f.redirect)
      back.searchParams.set("code", code)
      back.searchParams.set("state", state)
      const t = await openid.authorizationCodeGrant(workConfig(k.work, k.secret.clientId, k.secret.clientSecret), back, { pkceCodeVerifier: f.verifier, expectedNonce: f.nonce, expectedState: state, idTokenExpected: true })
      const c: Record<string, any> = t.claims() ?? {}
      if (k.work.tenant && c.tid !== k.work.tenant) return { ok: false, message: `That account is not in the business's own directory at ${k.title}.` }
      const email = String(c.email ?? (k.work.tenant ? (c.preferred_username ?? c.upn ?? "") : "")).trim().toLowerCase()
      if (!email.includes("@")) return { ok: false, message: `${k.title} did not give an email address.` }
      // Google and company logins say whether the email is checked; a business's own Microsoft directory owns its addresses.
      const verified = c.email_verified === true || c.email_verified === "true" || (!!k.work.tenant && c.email_verified === undefined)
      return { ok: true, handle: f.handle, email, verified, name: String(c.name ?? "").slice(0, 120) }
    } catch (e: any) {
      return { ok: false, message: workWhy(k.title, e) }
    }
  }

  // ---------- the link's pages, which a person opens in the browser ----------

  async page(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
    const m = /^\/_vault\/link\/([A-Za-z0-9_-]+)$/.exec(url.pathname)
    if (m) return this.linkPage(req, res, m[1]!)
    const sm = /^\/_vault\/secret\/([A-Za-z0-9_-]+)$/.exec(url.pathname)
    if (sm) return this.secretPage(req, res, sm[1]!)
    if (url.pathname === "/_vault/back" && req.method === "GET") return this.back(res, url)
    return false
  }

  private linkOf(token: string) {
    const l = this.s.links[token]
    if (!l || l.endsAt < Date.now()) return undefined
    const k = this.s.keys[l.handle]
    return k ? { l, k } : undefined
  }

  private show(res: http.ServerResponse, s: PageState, status = 200) {
    return sendPage(res, page({ title: s.title, mark: s.mark, lead: s.lead, error: s.error, body: plainBody(s) }), status)
  }

  private gone(res: http.ServerResponse) {
    return this.show(res, { title: "This link has run out", lead: "A sign-in link works once, for 30 minutes. Ask for a new one in Settings, Accounts." }, 410)
  }

  private done(res: http.ServerResponse, l: Link, k: Kept) {
    return this.show(res, { title: `${k.title} is connected`, mark: l.mark, lead: `Plugins and agents at ${l.mark || "the business"} get to use it, never to see it. You can close this page.` })
  }

  /**
   * The app entry an app account signs in with, typed already: its own (signing in again), else one of the accounts
   * it may share with, when that one signs in at the same place.
   */
  private appEntry(k: Kept): { clientId: string; clientSecret?: string } | undefined {
    const of = (x: Kept | undefined) => (x?.secret?.clientId ? { clientId: x.secret.clientId, clientSecret: x.secret.clientSecret } : x?.app)
    if (k.kind !== "app") return undefined
    const own = of(k)
    if (own) return own
    for (const h of k.clients ?? []) {
      const x = this.s.keys[h]
      // Signed in at the same place (an account's own hint, like login_hint, may differ): the secret only ever goes to
      // that one token address, whichever API of the service it is for (Gmail's, Calendar's, Tasks'). With no
      // addresses given (the service says where), the same service.
      const at = (a?: string) => a?.split("?")[0]
      const place = x && (x.token ? x.token === k.token && at(x.authorize) === at(k.authorize) : !k.token && !k.authorize && !x.authorize && x.service === k.service)
      if (!x || x.kind !== "app" || !place) continue
      const e = of(x)
      if (e) return e
    }
    return undefined
  }

  private async linkPage(req: http.IncomingMessage, res: http.ServerResponse, token: string): Promise<boolean> {
    const got = this.linkOf(token)
    if (!got && req.method === "POST" && /application\/json/.test(String(req.headers.accept ?? ""))) {
      req.resume()
      res.writeHead(410, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" })
      res.end(JSON.stringify({ ok: false, error: "gone", message: "This form ran out. Press Add key again." }))
      return true
    }
    if (!got) return this.gone(res)
    const { l, k } = got
    const host = hostOf(k.service)
    // Every address the key may be sent toward, on the page: one that is not the service's own needs the person's tick.
    const others = k.kind === "work" ? [] : k.allow.filter((a) => a !== host)
    const where = k.kind === "work" ? "" : ` It may be sent only to: ${k.allow.join(", ")}.${others.length ? ` ${others.length === 1 ? `${others[0]} is` : `${others.join(", ")} are`} not ${host} itself: tick below only if you trust ${others.length === 1 ? "it" : "them"} with this key.` : ""}`
    const tick = others.length ? [{ name: "hosts", label: `I trust ${others.join(", ")} with this key too.`, type: "checkbox", required: true }] : []
    const form = (fields: NonNullable<PageState["form"]>["fields"], button: string, error?: string, lead?: string): PageState => ({
      title: `Connect ${k.title}`,
      mark: l.mark,
      lead: (lead ?? `Plugins and agents get to use it, never to see it. It goes straight to the vault, not to ${l.mark || "the app"}.`) + where,
      error,
      form: { action: `/_vault/link/${token}`, fields: [...fields, ...tick], buttons: [{ label: button }] },
      foot: `This link works once, until ${new Date(l.endsAt).toISOString().slice(11, 16)} UTC.`,
    })
    const keyForm = (error?: string) => form([{ name: "key", label: "Key", type: "password", required: true, autocomplete: "off", autofocus: true }], "Keep it", error, `Paste the key from ${host}. Plugins and agents get to use it, never to see it. It goes straight to the vault, not to ${l.mark || "the app"}.`)
    // An app entry typed once already (for this account, or another of its kind): straight to the service's sign-in.
    const entry = this.appEntry(k)
    const appForm = (error?: string) =>
      entry
        ? form([], `Continue to ${host}`, error, `You sign in at ${host} with ${l.mark || "the business"}'s own app entry there, given once already. Plugins and agents get to use it, never to see it.`)
        : form(
        [
          { name: "client_id", label: "Client ID", required: true, autocomplete: "off", autofocus: true },
          { name: "client_secret", label: "Client secret", type: "password", autocomplete: "off" },
        ],
        `Continue to ${host}`,
        error,
        `Type ${l.mark || "the business"}'s own app entry at ${host}, then sign in there. It goes straight to the vault, not to ${l.mark || "the app"}.`,
      )
    const workForm = (error?: string) =>
      form(
        [
          { name: "client_id", label: "Client ID", required: true, autocomplete: "off", autofocus: true },
          { name: "client_secret", label: "Client secret", type: "password", required: true, autocomplete: "off" },
        ],
        "Turn it on",
        error,
        `Type ${l.mark || "the business"}'s own app entry at ${host}. Its address to send people back to is ${l.address}/sign-in/work/back. It goes straight to the vault, not to ${l.mark || "the app"}.`,
      )
    if (k.kind === "work") {
      if (req.method === "GET") return this.show(res, workForm())
      if (req.method !== "POST") return false
      let b: Record<string, any>
      try {
        b = await readBody(req, 16 * 1024)
      } catch {
        return this.show(res, workForm("That was too long."), 413)
      }
      const clientId = String(b.client_id ?? "").trim()
      const clientSecret = String(b.client_secret ?? "").trim()
      if (!clientId || !clientSecret) return this.show(res, workForm("Type the client ID and the client secret."), 400)
      try {
        const meta = await oidc(k.service)
        // A Microsoft directory: only its own people, so its tokens must name it.
        let tenant: string | undefined
        if (new URL(k.service).hostname === "login.microsoftonline.com") {
          const m = /\/([0-9a-f-]{36})\/v2\.0\/?$/i.exec(meta.issuer)
          if (!m) throw new Error("Use your directory's own ID (a long code with dashes), not common or organizations.")
          tenant = m[1]!.toLowerCase()
        }
        k.work = { ...meta, ...(tenant ? { tenant } : {}) }
        k.secret = { clientId, clientSecret }
        k.state = "connected"
        k.connectedAt = Date.now()
        delete k.why
        delete this.s.links[token]
        this.save()
        this.log(`${k.title} sign-in: on`)
        return this.show(res, { title: `${k.title} sign-in is on`, mark: l.mark, lead: `People at ${l.mark || "the business"} can sign in with ${k.title} now, when their email there is the one they have here. You can close this page.` })
      } catch (e: any) {
        return this.show(res, workForm(String(e?.message ?? e)), 502)
      }
    }
    if (req.method === "GET") {
      if (k.kind === "key") return this.show(res, keyForm())
      if (k.kind === "app" && entry && !others.length) return this.signIn(res, l, k, entry, (why) => appForm(why))
      if (k.kind === "app") return this.show(res, appForm())
      return this.show(res, form([], `Continue to ${host}`, undefined, `You sign in at ${host}. Plugins and agents get to use it, never to see it.`))
    }
    if (req.method !== "POST") return false
    // A screen's own key form (in the web app, or in a chat app's view on its own origin) posts here and reads a short
    // answer: the link is what lets it in, so any origin may read it. Never the key back: only its last four.
    if (k.kind === "key" && /application\/json/.test(String(req.headers.accept ?? ""))) {
      const answer = (status: number, b: Record<string, unknown>) => {
        res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*" })
        res.end(JSON.stringify(b))
        return true
      }
      let b: Record<string, any>
      try {
        b = await readBody(req, 16 * 1024)
      } catch {
        return answer(413, { ok: false, error: "bad_input", message: "That was too long." })
      }
      if (others.length && b.hosts !== "yes") return answer(400, { ok: false, error: "bad_input", message: `Tick that you trust ${others.join(", ")} with this key.` })
      const key = String(b.key ?? "").trim()
      if (!key || key.length > 8000) return answer(400, { ok: false, error: "bad_input", message: "Paste the key." })
      k.secret = { key }
      k.state = "connected"
      k.connectedAt = Date.now()
      delete k.why
      delete this.s.links[token]
      this.save()
      this.log(`${k.title}: connected`)
      return answer(200, { ok: true, title: k.title, ...(key.length >= 12 ? { ends: key.slice(-4) } : {}) })
    }
    let body: Record<string, any>
    try {
      body = await readBody(req, 16 * 1024)
    } catch {
      return this.show(res, keyForm("That was too long."), 413)
    }
    if (others.length && body.hosts !== "yes") {
      const again = k.kind === "key" ? keyForm : k.kind === "app" ? appForm : (e: string) => form([], `Continue to ${host}`, e, `You sign in at ${host}. Plugins and agents get to use it, never to see it.`)
      return this.show(res, again(`Tick that you trust ${others.join(", ")} with this key, or ask for an account that goes only to ${host}.`), 400)
    }
    if (k.kind === "key") {
      const key = String(body.key ?? "").trim()
      if (!key || key.length > 8000) return this.show(res, keyForm("Paste the key."), 400)
      k.secret = { key }
      k.state = "connected"
      k.connectedAt = Date.now()
      delete k.why
      delete this.s.links[token]
      this.save()
      this.log(`${k.title}: connected`)
      return this.done(res, l, k)
    }
    if (k.kind === "app") {
      const typed = String(body.client_id ?? "").trim()
      if (!typed && !entry) return this.show(res, appForm("Type the client ID."), 400)
      if (typed) {
        // Kept from now on, so the other accounts of its kind sign in with it too, without typing it again.
        k.app = { clientId: typed, clientSecret: String(body.client_secret ?? "").trim() || undefined }
        this.save()
      }
      return this.signIn(res, l, k, typed ? k.app! : entry!, (why) => appForm(why))
    }
    return this.signIn(res, l, k, undefined, (why) => form([], "Try again", why))
  }

  /**
   * A sign-in at the service: find where it signs in, have a client (the app entry given, or one the service makes),
   * then send the person there. A link opened again while its sign-in is under way keeps that one, so a second look at
   * the link (a preview, a reload) never breaks the first.
   */
  private async signIn(res: http.ServerResponse, l: Link, k: Kept, app: { clientId: string; clientSecret?: string } | undefined, again: (why: string) => PageState): Promise<boolean> {
    const host = hostOf(k.service)
    try {
      let clientId = ""
      let clientSecret: string | undefined
      const meta = await discover(k)
      if (app) {
        clientId = app.clientId
        clientSecret = app.clientSecret
      } else {
        if (!meta.registration) throw new Error(`${host} does not let a new client sign up by itself. Add it as your app entry instead.`)
        const r = await fetch(meta.registration, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ client_name: l.mark || "Singular", redirect_uris: [`${l.address}/_vault/back`], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }),
          redirect: "manual",
        })
        const c: any = await r.json().catch(() => ({}))
        if (!r.ok || !c.client_id) throw new Error(`${host} did not take a new client (${r.status}).`)
        clientId = c.client_id
        clientSecret = c.client_secret
      }
      const same = l.flow && l.flow.clientId === clientId && l.flow.clientSecret === clientSecret && l.flow.tokenUrl === meta.token && k.kind === "app"
      const verifier = same ? l.flow!.verifier : randomBytes(32).toString("base64url")
      const state = same ? l.flow!.state : randomBytes(18).toString("base64url")
      l.flow = { state, verifier, clientId, clientSecret, tokenUrl: meta.token, resource: meta.resource }
      this.save()
      const to = new URL(meta.authorize)
      to.searchParams.set("response_type", "code")
      to.searchParams.set("client_id", clientId)
      to.searchParams.set("redirect_uri", `${l.address}/_vault/back`)
      to.searchParams.set("state", state)
      to.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"))
      to.searchParams.set("code_challenge_method", "S256")
      if (k.scope) to.searchParams.set("scope", k.scope)
      if (meta.resource) to.searchParams.set("resource", meta.resource)
      return redirect(res, to.href)
    } catch (e: any) {
      return this.show(res, again(String(e?.message ?? e)), 502)
    }
  }

  private async back(res: http.ServerResponse, url: URL): Promise<boolean> {
    const state = url.searchParams.get("state") ?? ""
    const l = Object.values(this.s.links).find((x) => x.flow && x.endsAt >= Date.now() && same(x.flow.state, state))
    const k = l && this.s.keys[l.handle]
    if (!l || !k || !l.flow) return this.gone(res)
    if (url.searchParams.get("error")) {
      return this.show(res, { title: "The sign-in did not finish", mark: l.mark, lead: `${hostOf(k.service)} said: ${url.searchParams.get("error_description") ?? url.searchParams.get("error")}.`, link: { href: `/_vault/link/${l.token}`, label: "Try again" } }, 400)
    }
    const f = l.flow
    try {
      const body = new URLSearchParams({ grant_type: "authorization_code", code: url.searchParams.get("code") ?? "", redirect_uri: `${l.address}/_vault/back`, client_id: f.clientId, code_verifier: f.verifier })
      if (f.clientSecret) body.set("client_secret", f.clientSecret)
      if (f.resource) body.set("resource", f.resource)
      const r = await fetch(f.tokenUrl, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body, redirect: "manual" })
      const t: any = await r.json().catch(() => ({}))
      if (!r.ok || !t.access_token) throw new Error(t.error_description ?? t.error ?? `it answered ${r.status}`)
      k.secret = { access: t.access_token, refresh: t.refresh_token, clientId: f.clientId, clientSecret: f.clientSecret, tokenUrl: f.tokenUrl, ...(f.resource ? { resource: f.resource } : {}) }
      k.expiresAt = t.expires_in ? Date.now() + Number(t.expires_in) * 1000 : undefined
      k.state = "connected"
      k.connectedAt = Date.now()
      delete k.why
      delete this.s.links[l.token]
      this.save()
      this.log(`${k.title}: connected`)
      return this.done(res, l, k)
    } catch (e: any) {
      return this.show(res, { title: "The sign-in did not finish", mark: l.mark, lead: `${hostOf(k.service)} did not hand over the sign-in: ${e?.message ?? e}.`, link: { href: `/_vault/link/${l.token}`, label: "Try again" } }, 502)
    }
  }
}

function same(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

function splitHeader(h: string): [string, string] {
  const i = h.indexOf(":")
  return i > 0 ? [h.slice(0, i).trim(), h.slice(i + 1).trim()] : ["Authorization", `Bearer {key}`]
}

/**
 * How a tool server signs in, from its own public description of itself (no key is sent): its own sign-in when it lets
 * a client sign up by itself ("server"), the business's own app entry when it signs in but takes no new client
 * ("app"), else a key. An API description's address: the hosts its calls go to as well. Services asks it when someone
 * adds a service by its address; the vault reads it, as Singular's box has no other way out.
 */
export async function probe(address: string, api = false): Promise<{ kind: "server" | "app" | "key"; hosts: string[] }> {
  const u = new URL(address)
  if (!/^https?:$/.test(u.protocol)) throw new Error("An address starts with https://.")
  const get = async (at: string) => {
    const r = await fetch(at, { headers: { accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(8000) }).catch(() => undefined)
    if (!r?.ok) return undefined
    const text = await r.text().catch(() => "")
    if (text.length > 2_000_000) return undefined
    try {
      return JSON.parse(text) as any
    } catch {
      return undefined
    }
  }
  const hosts = [hostOf(u.href)]
  if (api) {
    const server = (await get(u.href))?.servers?.[0]?.url
    if (typeof server === "string") {
      try {
        const h = hostOf(new URL(server, u.href).href)
        if (!hosts.includes(h)) hosts.push(h)
      } catch {}
    }
    return { kind: "key", hosts }
  }
  let issuer = u.origin
  for (const at of [`${u.origin}/.well-known/oauth-protected-resource${u.pathname === "/" ? "" : u.pathname}`, `${u.origin}/.well-known/oauth-protected-resource`]) {
    const j = await get(at)
    if (j?.authorization_servers?.[0]) {
      issuer = String(j.authorization_servers[0]).replace(/\/$/, "")
      break
    }
  }
  const iu = new URL(issuer)
  const tail = iu.pathname === "/" ? "" : iu.pathname
  for (const at of [`${iu.origin}/.well-known/oauth-authorization-server${tail}`, `${iu.origin}/.well-known/openid-configuration${tail}`]) {
    const j = await get(at)
    if (j?.authorization_endpoint && j?.token_endpoint) return { kind: j.registration_endpoint ? "server" : "app", hosts }
  }
  return { kind: "key", hosts }
}

/** Where a service signs people in: its own description of itself, else the addresses given when it was added. */
async function discover(k: Kept): Promise<{ authorize: string; token: string; registration?: string; resource?: string }> {
  const svc = new URL(k.service)
  let issuer = svc.origin
  let resource: string | undefined = k.kind === "server" ? k.service : undefined
  // A tool server names its sign-in server, and itself as what the sign-in is for (the resource), for a tool server's
  // own sign-in and for the business's own app entry pointed at one (a server that lets no client sign up by itself).
  if (k.kind === "server" || k.kind === "app") {
    for (const at of [`${svc.origin}/.well-known/oauth-protected-resource${svc.pathname === "/" ? "" : svc.pathname}`, `${svc.origin}/.well-known/oauth-protected-resource`]) {
      const r = await fetch(at, { headers: { accept: "application/json" }, redirect: "manual" }).catch(() => undefined)
      if (r?.ok) {
        const j: any = await r.json().catch(() => ({}))
        if (j.authorization_servers?.[0]) {
          issuer = String(j.authorization_servers[0]).replace(/\/$/, "")
          resource = typeof j.resource === "string" && j.resource ? j.resource : k.service
          break
        }
      }
    }
  }
  if (k.authorize && k.token) return { authorize: k.authorize, token: k.token, ...(resource ? { resource } : {}) }
  const iu = new URL(issuer)
  const tail = iu.pathname === "/" ? "" : iu.pathname
  for (const at of [`${iu.origin}/.well-known/oauth-authorization-server${tail}`, `${iu.origin}/.well-known/openid-configuration${tail}`, `${issuer}/.well-known/openid-configuration`]) {
    const r = await fetch(at, { headers: { accept: "application/json" }, redirect: "manual" }).catch(() => undefined)
    if (!r?.ok) continue
    const j: any = await r.json().catch(() => ({}))
    if (j.authorization_endpoint && j.token_endpoint) return { authorize: k.authorize ?? j.authorization_endpoint, token: k.token ?? j.token_endpoint, registration: j.registration_endpoint, ...(resource ? { resource } : {}) }
  }
  throw new Error(`${hostOf(k.service)} does not say where it signs people in. Add the account again with its sign-in addresses.`)
}

/** The claims of an ID token (its middle part). */
/** The work service as openid-client sees it: its addresses, the issuer its answers must name, and this app entry. */
function workConfig(w: { authorize: string; token: string; issuer: string; tenant?: string }, clientId: string, clientSecret?: string): openid.Configuration {
  const issuer = w.issuer.replace("{tenantid}", w.tenant ?? "{tenantid}")
  const c = new openid.Configuration({ issuer, authorization_endpoint: w.authorize, token_endpoint: w.token }, clientId, undefined, clientSecret ? openid.ClientSecretPost(clientSecret) : openid.None())
  // A stand-in on this computer (tests) answers over plain http; every real service is https.
  if (["127.0.0.1", "localhost", "[::1]"].includes(new URL(w.token).hostname)) openid.allowInsecureRequests(c)
  return c
}

/** What went wrong, in words: openid-client's checks name the claim that did not match. */
function workWhy(title: string, e: any): string {
  const claim = e?.cause?.cause?.claim ?? e?.cause?.claim ?? /"(\w+)" \(/.exec(`${e?.cause?.message ?? ""} ${e?.message ?? ""}`)?.[1]
  if (e?.error || e?.code === "OAUTH_RESPONSE_BODY_ERROR") return `${title} did not say who you are (${e.error_description ?? e.error ?? e.status ?? "no answer"}).`
  if (claim === "iss") return `${title} answered for another issuer.`
  if (claim === "aud" || claim === "azp") return `${title}'s answer was not for this app entry.`
  if (claim === "exp" || claim === "iat") return `${title}'s answer ran out. Try again.`
  if (claim === "nonce") return "That sign-in was not started here. Try again."
  if (e?.cause?.code || e?.code === "ECONNREFUSED") return `${title} could not be reached: ${e?.cause?.code ?? e.code}`
  return `${title} did not say who you are (${String(e?.message ?? e).slice(0, 120)}).`
}


/** A work-account service's sign-in addresses, from its own description of itself. */
async function oidc(issuer: string): Promise<{ authorize: string; token: string; issuer: string }> {
  const at = `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`
  const r = await fetch(at, { headers: { accept: "application/json" }, redirect: "manual" }).catch((e) => {
    throw new Error(`${hostOf(issuer)} could not be reached: ${e?.cause?.code ?? e?.message ?? e}`)
  })
  const j: any = r.ok ? await r.json().catch(() => ({})) : {}
  if (!j.authorization_endpoint || !j.token_endpoint || !j.issuer) throw new Error(`${hostOf(issuer)} does not describe a sign-in at ${at}. Check the address.`)
  return { authorize: j.authorization_endpoint, token: j.token_endpoint, issuer: j.issuer }
}
