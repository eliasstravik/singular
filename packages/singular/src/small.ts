// Small secrets: a webhook's signing secret, a member's code-app secret, the key approval cards are signed with. The
// vault keeps them and does the checking itself, so Singular never holds the values: not in the database, not in a
// backup, not in an answer to a tool. Singular asks "does this signature match webhook X", "does this code match
// member Y", "sign this card"; it gets yes or no, or the signature.
//
// Without a vault (a test, or a plugin's own checks), the same store lives in a file in the data folder: never the
// database, never a backup.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { Webhook } from "standardwebhooks"
import fs from "node:fs"
import path from "node:path"
import { codeAt, newSecret as newCodeSecret, stepNow } from "../base/members/secrets.ts"

/** whsec: a webhook's secret, the standard way's own form. code: a code app's secret. key: a random key for signing. */
export type SmallKind = "whsec" | "code" | "key"

type One = { value: string; kind: SmallKind; confirmed?: boolean; shown?: boolean }
export type SmallStore = Record<string, One>

const make = (kind: SmallKind) => (kind === "whsec" ? "whsec_" + randomBytes(32).toString("base64") : kind === "code" ? newCodeSecret() : randomBytes(32).toString("base64url"))
/** A Standard Webhooks signature, by the standard's own library: "ok", or why not in a few words. */
export function checkStandard(key: Buffer, body: Buffer, headers: Record<string, string>): string {
  try {
    new Webhook(new Uint8Array(key), { format: "raw" }).verify(body, { "webhook-id": headers["webhook-id"] ?? "", "webhook-timestamp": headers["webhook-timestamp"] ?? "", "webhook-signature": headers["webhook-signature"] ?? "" }, { jsonParse: false })
    return "ok"
  } catch (e: any) {
    const m = String(e?.message ?? e)
    if (/too old|too new|timestamp/i.test(m)) return "Its time is too far from now."
    if (/missing/i.test(m)) return "It is not signed: webhook-id, webhook-timestamp and webhook-signature are needed."
    return "The signature does not match."
  }
}

/** A secret's HMAC key: a standard webhook secret's own bytes, else the text itself. */
const keyOf = (v: string) => (v.startsWith("whsec_") ? Buffer.from(v.slice(6), "base64") : Buffer.from(v, "utf8"))

export type SmallOp =
  | { op: "make"; name: string; kind: SmallKind }
  | { op: "set"; name: string; value: string; kind?: SmallKind }
  | { op: "remove"; name: string }
  | { op: "has"; name: string }
  | { op: "mac"; name: string; data: string; algo?: "sha256" | "sha1"; text?: boolean }
  | { op: "standard"; name: string; data: string; headers: Record<string, string> }
  | { op: "code"; name: string; code: string; after: number }
  | { op: "setup"; name: string }
  | { op: "names"; prefix: string }

/** One operation on the store. Changes it in place; says whether it changed, and the answer. */
export function smallOp(s: SmallStore, o: SmallOp): { changed: boolean; answer: any } {
  // The names under a prefix ("erased:"), never a value: what must outlive a restore of the database.
  if (o.op === "names") {
    const prefix = String(o.prefix ?? "")
    if (!/^[A-Za-z0-9:_./-]{1,60}$/.test(prefix)) throw new Error("A prefix is letters, digits and :_./- only.")
    return { changed: false, answer: { names: Object.keys(s).filter((n) => n.startsWith(prefix)) } }
  }
  const name = String((o as { name?: string }).name ?? "")
  if (!/^[A-Za-z0-9:_./-]{1,200}$/.test(name)) throw new Error("A small secret's name is letters, digits and :_./- only.")
  const one = s[name]
  switch (o.op) {
    case "make":
      if (one) return { changed: false, answer: { made: false } }
      s[name] = { value: make(o.kind), kind: o.kind }
      return { changed: true, answer: { made: true } }
    case "set": {
      const v = String(o.value ?? "")
      if (v.length < 16 || v.length > 500) throw new Error("A secret is at least 16 characters.")
      s[name] = { value: v, kind: o.kind ?? "key", confirmed: true, shown: true }
      return { changed: true, answer: { set: true } }
    }
    case "remove":
      if (!one) return { changed: false, answer: { removed: false } }
      delete s[name]
      return { changed: true, answer: { removed: true } }
    case "has":
      return { changed: false, answer: { has: !!one } }
    case "mac": {
      if (!one) return { changed: false, answer: { mac: null } }
      return { changed: false, answer: { mac: createHmac(o.algo ?? "sha256", o.text ? Buffer.from(one.value, "utf8") : keyOf(one.value)).update(Buffer.from(String(o.data ?? ""), "base64")).digest("base64") } }
    }
    case "standard": {
      // A Standard Webhooks signature, checked by the standard's own library where the secret is kept.
      if (!one) return { changed: false, answer: { standard: "none" } }
      return { changed: false, answer: { standard: checkStandard(keyOf(one.value), Buffer.from(String(o.data ?? ""), "base64"), o.headers ?? {}) } }
    }
    case "code": {
      // A code from a code app: the step it belongs to (now, or one either side), later than `after`, or none.
      if (!one || one.kind !== "code") return { changed: false, answer: { step: null } }
      const c = String(o.code ?? "").replace(/\s+/g, "")
      if (!/^\d{6}$/.test(c)) return { changed: false, answer: { step: null } }
      const now = stepNow()
      for (const step of [now - 1, now, now + 1]) {
        if (step <= Number(o.after ?? 0)) continue
        if (timingSafeEqual(Buffer.from(codeAt(one.value, step)), Buffer.from(c))) {
          const changed = !one.confirmed
          one.confirmed = true
          return { changed, answer: { step } }
        }
      }
      return { changed: false, answer: { step: null } }
    }
    case "setup":
      // A code app's secret is shown while it is being set up, to draw its code to scan; never once a code matched.
      if (!one || one.kind !== "code" || one.confirmed) return { changed: false, answer: { value: null } }
      return { changed: false, answer: { value: one.value } }
  }
  throw new Error("Not an operation on small secrets.")
}

/** Show a webhook's secret once, on the vault's own page: the second time it is gone from view. */
export function showOnce(s: SmallStore, name: string): string | undefined {
  const one = s[name]
  if (!one || one.shown) return undefined
  one.shown = true
  return one.value
}

/** What Singular's code uses: the vault's store when there is a vault, else a file in the data folder. */
export type Small = {
  make: (name: string, kind: SmallKind) => Promise<boolean>
  set: (name: string, value: string, kind?: SmallKind) => Promise<void>
  remove: (name: string) => Promise<void>
  has: (name: string) => Promise<boolean>
  /** The HMAC of these bytes with the named secret (base64), or undefined when there is none. */
  mac: (name: string, data: Buffer, opts?: { algo?: "sha256" | "sha1"; text?: boolean }) => Promise<Buffer | undefined>
  /** A Standard Webhooks signature checked with the named secret: "ok", why not, or "none" when there is no secret. */
  standard: (name: string, data: Buffer, headers: Record<string, string>) => Promise<string>
  /** A code app's code: the step it matched, or undefined. */
  code: (name: string, code: string, after: number) => Promise<number | undefined>
  /** A code app's secret while it is being set up, to draw its code to scan. */
  setup: (name: string) => Promise<string | undefined>
  /** The names under a prefix, never a value. */
  names: (prefix: string) => Promise<string[]>
  /** A link to the vault's page that shows a webhook's secret once, or takes the sender's own. Undefined without a vault. */
  link?: (i: { name: string; title: string; mark?: string; address: string }) => Promise<{ link: string; endsAt: string }>
}

export function smallOver(run: (o: SmallOp) => Promise<any>, link?: Small["link"]): Small {
  return {
    make: async (name, kind) => (await run({ op: "make", name, kind })).made,
    set: async (name, value, kind) => void (await run({ op: "set", name, value, kind })),
    remove: async (name) => void (await run({ op: "remove", name })),
    has: async (name) => (await run({ op: "has", name })).has,
    mac: async (name, data, opts) => {
      const m = (await run({ op: "mac", name, data: data.toString("base64"), ...opts })).mac
      return m ? Buffer.from(m, "base64") : undefined
    },
    standard: async (name, data, headers) => String((await run({ op: "standard", name, data: data.toString("base64"), headers })).standard),
    code: async (name, code, after) => (await run({ op: "code", name, code, after })).step ?? undefined,
    setup: async (name) => (await run({ op: "setup", name })).value ?? undefined,
    names: async (prefix) => (await run({ op: "names", prefix })).names ?? [],
    ...(link ? { link } : {}),
  }
}

/** The store without a vault: a file in the data folder, readable by this user only. */
export function localSmall(dataDir: string): Small {
  const file = path.join(dataDir, "small-secrets.json")
  const read = (): SmallStore => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"))
    } catch {
      return {}
    }
  }
  return smallOver(async (o) => {
    const s = read()
    const r = smallOp(s, o)
    if (r.changed) {
      fs.mkdirSync(dataDir, { recursive: true })
      fs.writeFileSync(file, JSON.stringify(s), { mode: 0o600 })
    }
    return r.answer
  })
}
