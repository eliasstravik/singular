// The nudge: an installed app that allowed it gets "Something is waiting for you" when an approval waits for them. The vault
// sends it, with a key of its own (vapid.key in its key folder), to the browser makers' push services and nowhere else.
// The push carries nothing: the app's own worker shows the fixed words, so nothing about the item leaves the business.
import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { SignJWT } from "jose"

/** The push services of the browsers people install the app from. A subscription to any other address is refused. */
export const PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"]

/** Is this a push service's address (https, on the list)? `more` adds hosts (a stand-in in tests). */
export function pushAddress(endpoint: string, more: string[] = []): boolean {
  try {
    const u = new URL(endpoint)
    const host = u.port ? `${u.hostname}:${u.port}` : u.hostname
    if (more.includes(host)) return u.protocol === "http:" || u.protocol === "https:"
    if (u.protocol !== "https:" || u.port) return false
    return PUSH_HOSTS.some((h) => (h.startsWith(".") ? u.hostname.endsWith(h) && u.hostname.length > h.length : u.hostname === h))
  } catch {
    return false
  }
}

export class Pusher {
  private key: import("node:crypto").KeyObject
  /** The public half, as the browser wants it: the raw point, base64url. */
  readonly publicKey: string

  constructor(keyDir: string) {
    const file = path.join(keyDir, "vapid.key")
    if (!fs.existsSync(file)) {
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      fs.writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 })
    }
    this.key = createPrivateKey(fs.readFileSync(file, "utf8"))
    const jwk = createPublicKey(this.key).export({ format: "jwk" }) as { x: string; y: string }
    this.publicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64url")
  }

  /** The sender's proof for one push service: a short signed token (VAPID). */
  private async proof(endpoint: string, contact: string) {
    const token = await new SignJWT({})
      .setProtectedHeader({ typ: "JWT", alg: "ES256" })
      .setAudience(new URL(endpoint).origin)
      .setSubject(contact)
      .setExpirationTime("12h")
      .sign(this.key)
    return `vapid t=${token}, k=${this.publicKey}`
  }

  /** Send one empty push. "gone" when the browser no longer takes them (the person turned it off or uninstalled). */
  async send(endpoint: string, contact: string): Promise<{ ok: boolean; status: number; gone: boolean }> {
    const r = await fetch(endpoint, { method: "POST", headers: { authorization: await this.proof(endpoint, contact), ttl: "86400", urgency: "normal", topic: "waiting", "content-length": "0" }, redirect: "manual" })
    await r.arrayBuffer().catch(() => {})
    return { ok: r.status >= 200 && r.status < 300, status: r.status, gone: r.status === 404 || r.status === 410 || r.status === 403 }
  }
}
