// What Members keeps beside the sign-in engine: the password rule, one-time link tokens, the code app's codes (the
// vault checks them, src/small.ts) and the limits on tries. Passwords and sessions are the engine's (base/members/auth.ts).
import { createHash, randomBytes } from "node:crypto"
import { decodeBase32IgnorePadding, encodeBase32NoPadding } from "@oslojs/encoding"
import { generateHOTP } from "@oslojs/otp"

const COMMON = new Set(["123456789012", "passwordpassword", "password1234", "qwertyuiopas", "111111111111", "123412341234", "iloveyou1234", "letmeinletmein", "adminadminadmin", "welcomewelcome"])

/** What is wrong with a new password, or undefined. At least 12 characters; no other rules (current common practice). */
export function passwordProblem(password: unknown, email?: string): string | undefined {
  if (typeof password !== "string" || password.length < 12) return "Choose a password of at least 12 characters. A few words in a row work well."
  if (password.length > 256) return "That password is too long: at most 256 characters."
  const low = password.toLowerCase()
  if (COMMON.has(low) || new Set(low).size < 4) return "That password is too easy to guess. A few words in a row work well."
  if (email && low.includes(email.toLowerCase().split("@")[0]!) && email.split("@")[0]!.length >= 4) return "Choose a password that does not hold your email."
  return undefined
}

/** A random token for a link, and the hash that is kept: the token itself is never stored. */
export function token(prefix = ""): { token: string; hash: string } {
  const t = prefix + randomBytes(32).toString("base64url")
  return { token: t, hash: hashToken(t) }
}

export function hashToken(t: string): string {
  return createHash("sha256").update(t).digest("base64url")
}

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString("base64url")}`
}

// ---------- the second step: time-based codes, as every code app makes them (RFC 6238, by @oslojs/otp) ----------

export function newSecret(): string {
  return encodeBase32NoPadding(randomBytes(20))
}

/** The 6-digit code for a 30-second step. */
export function codeAt(secret: string, step: number): string {
  return generateHOTP(decodeBase32IgnorePadding(secret.toUpperCase().replace(/[^A-Z2-7]/g, "")), BigInt(step), 6)
}

export const stepNow = (now = Date.now()) => Math.floor(now / 30_000)

export function otpauth(secret: string, account: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`)
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`
}

/**
 * At most `max` tries per key in a window of `ms`. With a database (the plugin's own `limits` table), the count lives
 * there: it holds across a restart and across every box on that database. The key is kept only as a hash.
 */
export class Limiter {
  private hits = new Map<string, number[]>()
  private max: number
  private ms: number
  private bucket: string
  private db?: { query: (sql: string, params?: unknown[]) => Promise<any[]> }
  constructor(max: number, ms: number, bucket = "limit", db?: { query: (sql: string, params?: unknown[]) => Promise<any[]> }) {
    this.max = max
    this.ms = ms
    this.bucket = bucket
    this.db = db
  }
  private k(key: string) {
    return createHash("sha256").update(key).digest("base64url")
  }
  async blocked(key: string, now = Date.now()): Promise<boolean> {
    if (this.db) {
      const r = await this.db.query("select count(*)::int as n from limits where bucket = $1 and key = $2 and at > $3", [this.bucket, this.k(key), new Date(now - this.ms).toISOString()])
      return (r[0]?.n ?? 0) >= this.max
    }
    const h = (this.hits.get(key) ?? []).filter((t) => now - t < this.ms)
    this.hits.set(key, h)
    return h.length >= this.max
  }
  /**
   * Take one try, in one statement: it counts only while under the limit, so two tries at once never both slip past
   * the last free one. Answers whether it was taken (false: blocked) and how many there were before it.
   */
  async take(key: string, now = Date.now()): Promise<{ ok: boolean; before: number }> {
    if (this.db) {
      const r = await this.db.query(
        "with before as (select count(*)::int as n from limits where bucket = $1 and key = $2 and at > $4), took as (insert into limits (bucket, key, at) select $1, $2, $3 from before where n < $5 returning 1) select (select n from before) as n, exists (select 1 from took) as ok",
        [this.bucket, this.k(key), new Date(now).toISOString(), new Date(now - this.ms).toISOString(), this.max],
      )
      return { ok: !!r[0]?.ok, before: r[0]?.n ?? 0 }
    }
    const h = (this.hits.get(key) ?? []).filter((t) => now - t < this.ms)
    const before = h.length
    if (before < this.max) h.push(now)
    this.hits.set(key, h)
    return { ok: before < this.max, before }
  }
  /** How many tries in the window now. */
  async count(key: string, now = Date.now()): Promise<number> {
    if (this.db) return (await this.db.query("select count(*)::int as n from limits where bucket = $1 and key = $2 and at > $3", [this.bucket, this.k(key), new Date(now - this.ms).toISOString()]))[0]?.n ?? 0
    return (this.hits.get(key) ?? []).filter((t) => now - t < this.ms).length
  }
  async hit(key: string, now = Date.now()) {
    if (this.db) {
      await this.db.query("insert into limits (bucket, key, at) values ($1, $2, $3)", [this.bucket, this.k(key), new Date(now).toISOString()])
      // Now and then, tries older than a day go.
      if (Math.random() < 0.02) await this.db.query("delete from limits where at < $1", [new Date(now - 86_400_000).toISOString()])
      return
    }
    const h = (this.hits.get(key) ?? []).filter((t) => now - t < this.ms)
    h.push(now)
    this.hits.set(key, h)
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (!v.some((t) => now - t < this.ms)) this.hits.delete(k)
  }
  async clear(key: string) {
    if (this.db) return void (await this.db.query("delete from limits where bucket = $1 and key = $2", [this.bucket, this.k(key)]))
    this.hits.delete(key)
  }
}
