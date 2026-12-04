// Backups off the machine: each locked backup file is also copied to S3-style storage (any service that speaks the S3
// way: a bucket at an endpoint, a key id and a secret), and both copies keep the same set: the newest of each of the
// last 7 days, of each of the last 4 weeks, and of each of the last 6 months. Only the vault talks to it: it holds the
// storage's key, and the files it sends are already locked with the backup passphrase.
import { storeResponse, uploadFile } from "./filestore.ts"
import { AwsClient } from "aws4fetch"

/** Where the copies go. From SINGULAR_BACKUP_S3 ("s3://bucket/prefix?endpoint=https://…&region=…") and its key. */
export type Offsite = { endpoint: string; bucket: string; prefix: string; region: string; keyId: string; secret: string }

export function offsiteFromEnv(env: NodeJS.ProcessEnv = process.env): Offsite | undefined {
  const at = env.SINGULAR_BACKUP_S3
  if (!at) return undefined
  const u = new URL(at)
  if (u.protocol !== "s3:" || !u.hostname) throw new Error(`SINGULAR_BACKUP_S3 is "s3://bucket/prefix?endpoint=https://…&region=…", not "${at}".`)
  const endpoint = (u.searchParams.get("endpoint") ?? "https://s3.amazonaws.com").replace(/\/+$/, "")
  const keyId = env.SINGULAR_BACKUP_S3_KEY_ID ?? ""
  const secret = env.SINGULAR_BACKUP_S3_SECRET ?? ""
  if (!keyId || !secret) throw new Error("SINGULAR_BACKUP_S3 needs SINGULAR_BACKUP_S3_KEY_ID and SINGULAR_BACKUP_S3_SECRET.")
  return { endpoint, bucket: u.hostname, prefix: u.pathname.replace(/^\/+|\/+$/g, ""), region: u.searchParams.get("region") ?? "us-east-1", keyId, secret }
}

/**
 * Which backups to keep: the newest of each of the last 7 days that have one, of each of the last 4 weeks, and of
 * each of the last 6 months. Days, weeks and months in UTC; a week starts on Monday.
 */
export function keepers(files: { name: string; at: Date }[], counts = { daily: 7, weekly: 4, monthly: 6 }, now = new Date()): Set<string> {
  const newest = [...files].sort((a, b) => b.at.getTime() - a.at.getTime())
  const keep = new Set<string>()
  // Everything from the last 48 hours, and the last three taken before an update (what a roll back restores).
  for (const f of newest) if (now.getTime() - f.at.getTime() < 48 * 3600_000) keep.add(f.name)
  for (const f of newest.filter((f) => f.name.includes("-before-update-")).slice(0, 3)) keep.add(f.name)
  const pick = (key: (d: Date) => string, n: number) => {
    const seen = new Set<string>()
    for (const f of newest) {
      const k = key(f.at)
      if (seen.has(k)) continue
      if (seen.size >= n) break
      seen.add(k)
      keep.add(f.name)
    }
  }
  const day = (d: Date) => d.toISOString().slice(0, 10)
  const week = (d: Date) => {
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)))
    return day(monday)
  }
  const month = (d: Date) => d.toISOString().slice(0, 7)
  pick(day, counts.daily)
  pick(week, counts.weekly)
  pick(month, counts.monthly)
  return keep
}

/** The S3-style storage, through its signed requests. */
export class OffsiteStore {
  private aws: AwsClient
  private o: Offsite
  constructor(o: Offsite) {
    this.o = o
    this.aws = new AwsClient({ accessKeyId: o.keyId, secretAccessKey: o.secret, service: "s3", region: o.region })
  }
  private url(name = "", query = "") {
    return `${this.o.endpoint}/${encodeURIComponent(this.o.bucket)}/${[this.o.prefix, name].filter(Boolean).map((p) => p.split("/").map(encodeURIComponent).join("/")).join("/")}${query}`
  }
  /** Where the copies are, in words. */
  where() {
    return `s3://${this.o.bucket}${this.o.prefix ? "/" + this.o.prefix : ""} at ${new URL(this.o.endpoint).host}`
  }
  async put(name: string, file: string) {
    const r = await uploadFile(this.aws, this.url(name), file)
    if (!r.ok) throw new Error(`the storage said ${r.status} to the copy of ${name}: ${(await r.text()).slice(0, 200)}`)
    await r.body?.cancel()
  }
  async get(name: string, out: string) {
    const r = await this.aws.fetch(this.url(name))
    if (!r.ok) throw new Error(`the storage said ${r.status} to ${name}`)
    await storeResponse(r, out)
  }
  async remove(name: string) {
    const r = await this.aws.fetch(this.url(name), { method: "DELETE" })
    if (!r.ok && r.status !== 404) throw new Error(`the storage said ${r.status} to removing ${name}`)
  }
  /** Every backup file there: its name and when it was made. */
  async list(): Promise<{ name: string; at: Date; size: number }[]> {
    const out: { name: string; at: Date; size: number }[] = []
    let token = ""
    for (let i = 0; i < 100; i++) {
      const q = new URLSearchParams({ "list-type": "2", ...(this.o.prefix ? { prefix: this.o.prefix + "/" } : {}), ...(token ? { "continuation-token": token } : {}) })
      const r = await this.aws.fetch(`${this.o.endpoint}/${encodeURIComponent(this.o.bucket)}?${q}`)
      if (!r.ok) throw new Error(`the storage said ${r.status} to listing the backups`)
      const xml = await r.text()
      for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = /<Key>([^<]*)<\/Key>/.exec(m[1]!)?.[1] ?? ""
        const name = decodeXml(key).slice(this.o.prefix ? this.o.prefix.length + 1 : 0)
        if (!name.endsWith(".backup") || name.includes("/")) continue
        out.push({ name, at: madeAt(name) ?? new Date(/<LastModified>([^<]*)<\/LastModified>/.exec(m[1]!)?.[1] ?? 0), size: Number(/<Size>(\d+)<\/Size>/.exec(m[1]!)?.[1] ?? 0) })
      }
      token = decodeXml(/<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "")
      if (!/<IsTruncated>true<\/IsTruncated>/.test(xml) || !token) break
    }
    return out
  }
}

function decodeXml(s: string) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")
}

/** When a backup was made, from its name ("acme-2026-12-02T02-00-00Z.backup"), else undefined. */
export function madeAt(name: string): Date | undefined {
  const m = /(\d{4}-\d{2}-\d{2})T(\d{2})[-:](\d{2})[-:](\d{2})/.exec(name)
  return m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`) : undefined
}
