// Where files are kept: the data folder on this machine's disk, or object storage that speaks the S3 API (any
// service: a bucket at an endpoint, a key id and a secret), so several copies of Singular share one set of files.
// SINGULAR_FILES_S3="s3://bucket/prefix?endpoint=https://…&region=…" with SINGULAR_FILES_S3_KEY_ID and
// SINGULAR_FILES_S3_SECRET picks object storage; without it, the disk. With object storage a browser sends a big file
// straight there and fetches it from there, by a signed address that ends within minutes.
import fs from "node:fs"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { AwsClient } from "aws4fetch"
import { webBytes } from "./byte-stream.ts"

export type FileStore = {
  kind: "disk" | "s3"
  /** Where the files are, in words. */
  where: () => string
  put: (key: string, bytes: Buffer, type?: string) => Promise<void>
  get: (key: string) => Promise<Buffer | undefined>
  /** A file to stream: its whole size, and the bytes from start to end (both included) when a range is given. */
  open: (key: string, range?: { start: number; end: number }) => Promise<{ size: number; stream: Readable } | undefined>
  saveTo: (key: string, file: string) => Promise<boolean>
  putFile: (key: string, file: string, type?: string) => Promise<void>
  /** Its size, or undefined when there is no such file. */
  head: (key: string) => Promise<{ size: number } | undefined>
  remove: (key: string) => Promise<void>
  /** Every key under a prefix ("notes/"). */
  list: (prefix: string) => Promise<string[]>
  /** A signed address a browser sends the file to with PUT; undefined on the disk (the app takes it itself). */
  uploadUrl: (key: string, type: string, seconds: number) => Promise<string | undefined>
  /** A signed address a browser fetches the file from; undefined on the disk (the app sends it itself). */
  downloadUrl: (key: string, name: string, type: string, seconds: number) => Promise<string | undefined>
}

const safe = (key: string) => {
  if (!/^[a-z][a-z0-9-]*\/f_[A-Za-z0-9_-]+$/.test(key)) throw new Error(`"${key}" is not a file's key.`)
  return key
}

export function diskStore(dir: string): FileStore {
  const at = (key: string) => path.join(dir, ...safe(key).split("/"))
  return {
    kind: "disk",
    where: () => dir,
    put: async (key, bytes) => {
      fs.mkdirSync(path.dirname(at(key)), { recursive: true })
      fs.writeFileSync(at(key), bytes)
    },
    get: async (key) => {
      try {
        return fs.readFileSync(at(key))
      } catch {
        return undefined
      }
    },
    open: async (key, range) => {
      try {
        const file = await fs.promises.open(at(key))
        try {
          const { size } = await file.stat()
          return { size, stream: file.createReadStream(range ? { start: range.start, end: range.end } : {}) }
        } catch (e) {
          await file.close()
          throw e
        }
      } catch (e: any) {
        if (e.code === "ENOENT") return undefined
        throw e
      }
    },
    saveTo: async (key, file) => {
      try {
        await fs.promises.copyFile(at(key), file)
        return true
      } catch (e: any) {
        if (e.code === "ENOENT") return false
        throw e
      }
    },
    putFile: async (key, file) => {
      fs.mkdirSync(path.dirname(at(key)), { recursive: true })
      await fs.promises.copyFile(file, at(key))
    },
    head: async (key) => {
      try {
        return { size: fs.statSync(at(key)).size }
      } catch {
        return undefined
      }
    },
    remove: async (key) => fs.rmSync(at(key), { force: true }),
    list: async (prefix) => {
      const d = path.join(dir, prefix)
      if (!fs.existsSync(d)) return []
      return fs.readdirSync(d).filter((f) => f.startsWith("f_")).map((f) => `${prefix.replace(/\/?$/, "/")}${f}`)
    },
    uploadUrl: async () => undefined,
    downloadUrl: async () => undefined,
  }
}

/** Object storage's place, from SINGULAR_FILES_S3 and its key. */
export type S3Place = { endpoint: string; bucket: string; prefix: string; region: string; keyId: string; secret: string }

export function s3PlaceFromEnv(env: NodeJS.ProcessEnv = process.env, name = "SINGULAR_FILES_S3"): S3Place | undefined {
  const at = env[name]
  if (!at) return undefined
  const u = new URL(at)
  if (u.protocol !== "s3:" || !u.hostname) throw new Error(`${name} is "s3://bucket/prefix?endpoint=https://…&region=…", not "${at}".`)
  const keyId = env[`${name}_KEY_ID`] ?? ""
  const secret = env[`${name}_SECRET`] ?? ""
  if (!keyId || !secret) throw new Error(`${name} needs ${name}_KEY_ID and ${name}_SECRET.`)
  return { endpoint: (u.searchParams.get("endpoint") ?? "https://s3.amazonaws.com").replace(/\/+$/, ""), bucket: u.hostname, prefix: u.pathname.replace(/^\/+|\/+$/g, ""), region: u.searchParams.get("region") ?? "us-east-1", keyId, secret }
}

/**
 * The origin a browser fetches files from and sends them to when they are in object storage (signed links go
 * straight there), for the screens' content security policy; undefined when files are on the disk (the app's own).
 */
export function filesOrigin(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const at = env.SINGULAR_FILES_S3
  if (!at) return undefined
  try {
    const endpoint = new URL(at).searchParams.get("endpoint") ?? "https://s3.amazonaws.com"
    const u = new URL(endpoint)
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : undefined
  } catch {
    return undefined
  }
}

export function s3Store(o: S3Place): FileStore {
  const aws = new AwsClient({ accessKeyId: o.keyId, secretAccessKey: o.secret, service: "s3", region: o.region, retries: 2 })
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/")
  const full = (key: string) => [o.prefix, key].filter(Boolean).join("/")
  const url = (key: string) => `${o.endpoint}/${encodeURIComponent(o.bucket)}/${enc(full(safe(key)))}`
  const fail = async (r: Response, what: string) => new Error(`object storage said ${r.status} to ${what}: ${(await r.text()).slice(0, 200)}`)
  const presign = async (u: string, method: string, seconds: number, headers: Record<string, string> = {}) => {
    const q = new URL(u)
    q.searchParams.set("X-Amz-Expires", String(seconds))
    const signed = await aws.sign(q.toString(), { method, headers, aws: { signQuery: true, allHeaders: true } })
    return signed.url
  }
  return {
    kind: "s3",
    where: () => `s3://${o.bucket}${o.prefix ? "/" + o.prefix : ""} at ${new URL(o.endpoint).host}`,
    put: async (key, bytes, type = "application/octet-stream") => {
      const r = await aws.fetch(url(key), { method: "PUT", body: new Uint8Array(bytes), headers: { "content-type": type, "content-length": String(bytes.length) } })
      if (!r.ok) throw await fail(r, `saving ${key}`)
    },
    get: async (key) => {
      const r = await aws.fetch(url(key))
      if (r.status === 404) return undefined
      if (!r.ok) throw await fail(r, `reading ${key}`)
      return Buffer.from(await r.arrayBuffer())
    },
    open: async (key, range) => {
      const r = await aws.fetch(url(key), range ? { headers: { range: `bytes=${range.start}-${range.end}` } } : {})
      if (r.status === 404) { await r.body?.cancel(); return undefined }
      if (!r.ok || !r.body) throw await fail(r, `reading ${key}`)
      const total = Number(/\/(\d+)$/.exec(r.headers.get("content-range") ?? "")?.[1] ?? r.headers.get("content-length") ?? 0)
      return { size: total, stream: Readable.from(r.body) }
    },
    saveTo: async (key, file) => {
      const r = await aws.fetch(url(key))
      if (r.status === 404) return false
      if (!r.ok) throw await fail(r, `reading ${key}`)
      await storeResponse(r, file)
      return true
    },
    putFile: async (key, file, type) => {
      const r = await uploadFile(aws, url(key), file, type)
      if (!r.ok) throw await fail(r, `saving ${key}`)
      await r.body?.cancel()
    },
    head: async (key) => {
      const r = await aws.fetch(url(key), { method: "HEAD" })
      if (r.status === 404) return undefined
      if (!r.ok) throw new Error(`object storage said ${r.status} to looking at ${key}`)
      return { size: Number(r.headers.get("content-length") ?? 0) }
    },
    remove: async (key) => {
      const r = await aws.fetch(url(key), { method: "DELETE" })
      if (!r.ok && r.status !== 404) throw await fail(r, `removing ${key}`)
    },
    list: async (prefix) => {
      const keys: string[] = []
      let token: string | undefined
      const base = o.prefix ? o.prefix + "/" : ""
      for (let page = 0; page < 1000; page++) {
        const q = new URLSearchParams({ "list-type": "2", prefix: base + prefix, ...(token ? { "continuation-token": token } : {}) })
        const r = await aws.fetch(`${o.endpoint}/${encodeURIComponent(o.bucket)}?${q}`)
        if (!r.ok) throw await fail(r, `listing ${prefix}`)
        const xml = await r.text()
        for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) keys.push(unxml(m[1]!).slice(base.length))
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? unxml(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "") : undefined
        if (!token) break
      }
      return keys
    },
    uploadUrl: (key, type, seconds) => presign(url(key), "PUT", seconds, { "content-type": type }),
    downloadUrl: (key, name, type, seconds) => {
      const u = new URL(url(key))
      u.searchParams.set("response-content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
      u.searchParams.set("response-content-type", type)
      return presign(u.toString(), "GET", seconds)
    },
  }
}

const SINGLE_UPLOAD_MAX = 5 * 1024 ** 3

export async function uploadFile(aws: AwsClient, url: string, file: string, type = "application/octet-stream") {
  const size = fs.statSync(file).size
  if (size <= SINGLE_UPLOAD_MAX) return putFilePart(aws, url, file, type, size)
  // Large archives exceed the single PUT limit. One signed request per part keeps memory independent of size.
  const partSize = Math.max(64 * 1024 ** 2, Math.ceil(size / 10_000))
  const begin = await aws.fetch(`${url}?uploads`, { method: "POST", headers: { "content-type": type } })
  if (!begin.ok) return begin
  const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(await begin.text())?.[1]
  if (!uploadId) throw new Error("The storage returned no multipart upload ID.")
  const query = new URLSearchParams({ uploadId: unxml(uploadId) })
  let complete = false
  try {
    const parts: string[] = []
    for (let start = 0, number = 1; start < size; start += partSize, number++) {
      const length = Math.min(partSize, size - start)
      const part = await putFilePart(aws, `${url}?${query}&partNumber=${number}`, file, type, length, start)
      if (!part.ok) return part
      const tag = part.headers.get("etag")
      await part.body?.cancel()
      if (!tag) throw new Error(`The storage returned no ETag for part ${number}.`)
      parts.push(`<Part><PartNumber>${number}</PartNumber><ETag>${xmlText(tag)}</ETag></Part>`)
    }
    const result = await aws.fetch(`${url}?${query}`, {
      method: "POST",
      headers: { "content-type": "application/xml" },
      body: `<CompleteMultipartUpload>${parts.join("")}</CompleteMultipartUpload>`,
    })
    if (!result.ok) return result
    const xml = await result.text()
    if (!/<CompleteMultipartUploadResult(?:\/?>|\s)/.test(xml)) throw new Error("The storage failed to finish the multipart upload.")
    complete = true
    return new Response(null, { status: 200 })
  } finally {
    if (!complete) {
      const aborted = await aws.fetch(`${url}?${query}`, { method: "DELETE" }).catch(() => undefined)
      await aborted?.body?.cancel().catch(() => {})
    }
  }
}

async function putFilePart(aws: AwsClient, url: string, file: string, type: string, length: number, start?: number) {
  const headers = { "content-type": type, "content-length": String(length) }
  const signed = await aws.sign(url, { method: "PUT", headers })
  const stream = fs.createReadStream(file, start === undefined ? undefined : { start, end: start + length - 1 })
  try {
    return await fetch(signed, { body: webBytes(stream), duplex: "half" } as RequestInit)
  } finally {
    stream.destroy()
  }
}

const xmlText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

export async function storeResponse(r: Response, file: string) {
  if (!r.body) throw new Error("The response had no file.")
  try {
    await pipeline(Readable.from(r.body), fs.createWriteStream(file, { mode: 0o600 }))
  } catch (e) {
    fs.rmSync(file, { force: true })
    throw e
  }
}

const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")

/** The store this Singular uses: object storage when SINGULAR_FILES_S3 is set, else the data folder's files/. */
export function fileStoreFromEnv(filesDir: string, env: NodeJS.ProcessEnv = process.env): FileStore {
  const o = s3PlaceFromEnv(env)
  return o ? s3Store(o) : diskStore(filesDir)
}
