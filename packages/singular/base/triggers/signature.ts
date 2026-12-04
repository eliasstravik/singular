// A webhook's signature, checked before anything else is done with what came in. Two ways, both an HMAC with SHA-256
// over the exact bytes sent: the open Standard Webhooks way (webhook-id, webhook-timestamp, webhook-signature), and a
// plain one where the sender puts the body's HMAC in a header of its own choosing.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import type http from "node:http"
import { Webhook } from "standardwebhooks"
import { checkStandard } from "../../src/small.ts"

/**
 * A plain signature may also sign a time the sender sends in a header of its own (timestamp), with the text it signs
 * written out (signed, default "{timestamp}.{body}"): then an old one is refused, as the standard way does.
 */
export type Signature = "standard" | { header: string; prefix?: string; encoding?: "hex" | "base64"; timestamp?: string; signed?: string }

/** How long a standard signature's time may be off from ours. */
export const TOLERANCE_S = 5 * 60

export function signatureProblem(s: unknown): string | undefined {
  if (s === "standard" || s === true) return undefined
  if (!s || typeof s !== "object" || Array.isArray(s)) return `"on.webhook" is "standard", or { "header": "<the header holding the signature>", "prefix": "sha256=", "encoding": "hex" }.`
  const o = s as Record<string, unknown>
  if (typeof o.header !== "string" || !/^[a-z0-9-]+$/i.test(o.header)) return `"on.webhook.header" names the header that holds the signature, like "x-signature".`
  if (o.prefix !== undefined && typeof o.prefix !== "string") return `"on.webhook.prefix" is text, like "sha256=".`
  if (o.encoding !== undefined && o.encoding !== "hex" && o.encoding !== "base64") return `"on.webhook.encoding" is "hex" or "base64".`
  if (o.timestamp !== undefined && (typeof o.timestamp !== "string" || !/^[a-z0-9-]+$/i.test(o.timestamp))) return `"on.webhook.timestamp" names the header that holds the signed time, like "x-timestamp".`
  if (o.signed !== undefined && (typeof o.signed !== "string" || !o.signed.includes("{body}") || !o.signed.includes("{timestamp}") || o.timestamp === undefined)) return `"on.webhook.signed" is the text the sender signs, with {timestamp} and {body} in it, like "{timestamp}.{body}"; it needs "timestamp" too.`
  for (const k of Object.keys(o)) if (!["header", "prefix", "encoding", "timestamp", "signed"].includes(k)) return `"on.webhook.${k}" is not a field (it has: header, prefix, encoding, timestamp, signed).`
  return undefined
}

/** A new secret, made here: the standard way's own form. */
export function newSecret(): string {
  return "whsec_" + randomBytes(32).toString("base64")
}

const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b)

/** The HMAC of these bytes with the webhook's secret, made where the secret is kept (the vault). text: the secret's own text as the key, the plain way. */
export type Mac = (data: Buffer, text: boolean) => Promise<Buffer | undefined>

/**
 * Where a webhook's secret is kept, as the check needs it: the plain way's HMAC, and the standard way checked there
 * by the Standard Webhooks library ("ok", why not, or "none" when there is no secret yet).
 */
export type Keeper = { mac: Mac; standard: (data: Buffer, headers: Record<string, string>) => Promise<string> }

/** A secret held here, as a Keeper: for tests and a plugin's own checks. */
export const keeperOf = (secret: string): Keeper => ({
  mac: async (data, text) => createHmac("sha256", text || !secret.startsWith("whsec_") ? Buffer.from(secret, "utf8") : Buffer.from(secret.slice(6), "base64")).update(data).digest(),
  standard: async (data, headers) => checkStandard(secret.startsWith("whsec_") ? Buffer.from(secret.slice(6), "base64") : Buffer.from(secret, "utf8"), data, headers),
})

/** A secret held here, as a Mac. */
export const macOf = (secret: string): Mac => keeperOf(secret).mac

/**
 * Whether what came in was signed with this secret. Says why not, in a few words, for the sender's log. `slot` names
 * this one delivery, so the same one sent again runs once: the standard way's webhook-id, else the signature and the
 * body's hash (a plain sender that sends no id of its own).
 */
export async function verify(sig: Signature, keeper: Keeper, headers: http.IncomingHttpHeaders, body: Buffer, now = Date.now()): Promise<{ ok: true; slot: string } | { ok: false; why: string }> {
  const h = (n: string) => {
    const v = headers[n.toLowerCase()]
    return Array.isArray(v) ? v[0] : v
  }
  if (sig === "standard" || (sig as unknown) === true) {
    const id = h("webhook-id")
    const ts = h("webhook-timestamp")
    const given = h("webhook-signature")
    if (!id || !ts || !given) return { ok: false, why: "It is not signed: webhook-id, webhook-timestamp and webhook-signature are needed." }
    const t = Number(ts)
    // The library checks the time against the clock; a test's own "now" is checked here first.
    if (!Number.isFinite(t) || Math.abs(now / 1000 - t) > TOLERANCE_S) return { ok: false, why: "Its time is too far from now." }
    const r = await keeper.standard(body, { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": given })
    if (r === "none") return { ok: false, why: "It has no secret yet." }
    if (r !== "ok") return { ok: false, why: r }
    return { ok: true, slot: `hook:${id.slice(0, 200)}` }
  }
  const given = h(sig.header)
  if (!given) return { ok: false, why: `It is not signed: there is no ${sig.header} header.` }
  const prefix = sig.prefix ?? ""
  if (!given.startsWith(prefix)) return { ok: false, why: "The signature does not match." }
  const enc = sig.encoding ?? "hex"
  let signed = body
  if (sig.timestamp) {
    const ts = h(sig.timestamp)
    if (!ts) return { ok: false, why: `It is not signed: there is no ${sig.timestamp} header.` }
    const t = Number(ts)
    const seconds = t > 1e12 ? t / 1000 : t
    if (!Number.isFinite(t) || Math.abs(now / 1000 - seconds) > TOLERANCE_S) return { ok: false, why: "Its time is too far from now." }
    const [before, after] = (sig.signed ?? "{timestamp}.{body}").split("{body}") as [string, string]
    signed = Buffer.concat([Buffer.from(before.replaceAll("{timestamp}", ts)), body, Buffer.from((after ?? "").replaceAll("{timestamp}", ts))])
  }
  const want = await keeper.mac(signed, true)
  if (!want) return { ok: false, why: "It has no secret yet." }
  const got = Buffer.from(given.slice(prefix.length).trim(), enc)
  if (!same(got, want)) return { ok: false, why: "The signature does not match." }
  return { ok: true, slot: `sig:${createHash("sha256").update(want).update(body).digest("hex").slice(0, 40)}` }
}

/** Sign as a sender would, the standard way: for tests and for "try it" in a plugin's checks. */
export function signStandard(secret: string, id: string, body: string | Buffer, at = Date.now()): Record<string, string> {
  const key = secret.startsWith("whsec_") ? Buffer.from(secret.slice(6), "base64") : Buffer.from(secret, "utf8")
  const when = new Date(Math.floor(at / 1000) * 1000)
  return { "webhook-id": id, "webhook-timestamp": String(when.getTime() / 1000), "webhook-signature": new Webhook(new Uint8Array(key), { format: "raw" }).sign(id, when, typeof body === "string" ? body : new Uint8Array(body)) }
}
