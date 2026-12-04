// A stand-in for object storage on 127.0.0.1: the S3 API's PUT, GET, HEAD, DELETE and ListObjectsV2 on one bucket,
// in memory. It checks every request's signature (AWS Signature Version 4, signed again here with the same key and
// time and compared), in the Authorization header or in a signed address's query, and refuses an expired address.
import http from "node:http"
import { AwsV4Signer } from "aws4fetch"

export type StandIn = { url: string; bucket: string; keyId: string; secret: string; objects: Map<string, { body: Buffer; type: string }>; refused: number; seen: { method: string; key: string; how: "header" | "query" }[]; close: () => Promise<void> }

export async function startS3(o: { bucket?: string; keyId?: string; secret?: string; region?: string } = {}): Promise<StandIn> {
  const bucket = o.bucket ?? "files"
  const keyId = o.keyId ?? "AKSTANDIN0000000001"
  const secret = o.secret ?? "stand-in-secret-0123456789abcdef"
  const region = o.region ?? "us-east-1"
  const objects = new Map<string, { body: Buffer; type: string }>()
  const state = { refused: 0, seen: [] as StandIn["seen"] }
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks)
    const u = new URL(req.url ?? "/", `http://${req.headers.host}`)
    const deny = (why: string) => {
      state.refused++
      res.writeHead(403, { "content-type": "application/xml" })
      res.end(`<Error><Code>AccessDenied</Code><Message>${why}</Message></Error>`)
    }
    // The signature, signed again here.
    const signedQuery = u.searchParams.has("X-Amz-Signature")
    try {
      if (signedQuery) {
        const given = u.searchParams.get("X-Amz-Signature")!
        const date = u.searchParams.get("X-Amz-Date")!
        const expires = Number(u.searchParams.get("X-Amz-Expires") ?? 0)
        const at = Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +date.slice(9, 11), +date.slice(11, 13), +date.slice(13, 15))
        if (Date.now() > at + expires * 1000) return deny("Request has expired")
        const q = new URL(u)
        for (const k of ["X-Amz-Signature", "X-Amz-Algorithm", "X-Amz-Credential", "X-Amz-Date", "X-Amz-SignedHeaders"]) q.searchParams.delete(k)
        const names = (u.searchParams.get("X-Amz-SignedHeaders") ?? "host").split(";")
        const headers = Object.fromEntries(names.filter((n) => n !== "host").map((n) => [n, String(req.headers[n] ?? "")]))
        const s = new AwsV4Signer({ method: req.method!, url: q.toString(), headers, accessKeyId: keyId, secretAccessKey: secret, service: "s3", region, datetime: date, signQuery: true, allHeaders: true })
        const again = new URL((await s.sign()).url).searchParams.get("X-Amz-Signature")
        if (again !== given) return deny("The request signature we calculated does not match the signature you provided.")
      } else {
        const auth = String(req.headers.authorization ?? "")
        const date = String(req.headers["x-amz-date"] ?? "")
        if (!auth.startsWith("AWS4-HMAC-SHA256 ") || !date) return deny("Missing signature")
        const names = /SignedHeaders=([^,]+)/.exec(auth)?.[1]?.split(";") ?? []
        const headers = Object.fromEntries(names.filter((n) => n !== "host").map((n) => [n, String(req.headers[n] ?? "")]))
        const s = new AwsV4Signer({ method: req.method!, url: u.toString(), headers, body: body.length ? new Uint8Array(body) : undefined, accessKeyId: keyId, secretAccessKey: secret, service: "s3", region, datetime: date })
        const again = (await s.sign()).headers.get("authorization")
        if (again !== auth) return deny("The request signature we calculated does not match the signature you provided.")
      }
    } catch (e: any) {
      return deny(String(e?.message ?? e))
    }
    const [, b, ...rest] = u.pathname.split("/")
    if (decodeURIComponent(b ?? "") !== bucket) return deny("No such bucket")
    const key = rest.map(decodeURIComponent).join("/")
    state.seen.push({ method: req.method!, key, how: signedQuery ? "query" : "header" })
    if (!key && req.method === "GET" && u.searchParams.get("list-type") === "2") {
      const prefix = u.searchParams.get("prefix") ?? ""
      const keys = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort()
      res.writeHead(200, { "content-type": "application/xml" })
      return res.end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</Key></Contents>`).join("")}</ListBucketResult>`)
    }
    if (req.method === "PUT") {
      objects.set(key, { body, type: String(req.headers["content-type"] ?? "application/octet-stream") })
      res.writeHead(200, { etag: '"x"' })
      return res.end()
    }
    const obj = objects.get(key)
    if (req.method === "DELETE") {
      objects.delete(key)
      res.writeHead(204)
      return res.end()
    }
    if (!obj) {
      res.writeHead(404, { "content-type": "application/xml" })
      return res.end("<Error><Code>NoSuchKey</Code></Error>")
    }
    const headers: Record<string, string> = { "content-type": u.searchParams.get("response-content-type") ?? obj.type, "content-length": String(obj.body.length) }
    const disp = u.searchParams.get("response-content-disposition")
    if (disp) headers["content-disposition"] = disp
    res.writeHead(200, headers)
    res.end(req.method === "HEAD" ? undefined : obj.body)
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const url = `http://127.0.0.1:${(server.address() as any).port}`
  return {
    url,
    bucket,
    keyId,
    secret,
    objects,
    get refused() {
      return state.refused
    },
    get seen() {
      return state.seen
    },
    close: () => new Promise<void>((r) => {
      server.closeAllConnections()
      server.close(() => r())
    }),
  }
}

/** The settings that point Singular's files at the stand-in. */
export function s3Env(s: StandIn, prefix = "acme"): Record<string, string> {
  return { SINGULAR_FILES_S3: `s3://${s.bucket}/${prefix}?endpoint=${s.url}`, SINGULAR_FILES_S3_KEY_ID: s.keyId, SINGULAR_FILES_S3_SECRET: s.secret }
}
