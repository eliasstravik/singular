// An agent app's client ID metadata document: the app names itself by an https address whose small JSON page says its
// name and return addresses, instead of registering first. Better Auth's CIMD part checks the document; it is fetched
// by Better Auth's own transport for it (@better-auth/cimd/node: the name resolved once, a public address only, the
// connection pinned to that address, no redirects). On the real one the vault fetches it (the box has no other way
// out); in dev without a vault Singular does.
import { fetchClientMetadataResource } from "@better-auth/cimd/node"

/** A fetched document, as plain data the vault can hand back. */
export type FetchedDoc = { status: number; headers: Record<string, string>; body: string }

const MAX = 64 * 1024
const KEEP = ["content-type", "cache-control", "expires", "etag", "last-modified", "age", "date"]

/**
 * Fetch one client ID document (or a key set it names), at most 64 KB, five seconds. `standIns`: in tests, a host name
 * and the http address of a stand-in that answers for it (the vault's docHosts); never set on the real one.
 */
export async function fetchClientDoc(url: string, standIns?: Record<string, string>): Promise<FetchedDoc> {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new Error(`"${url}" is not an address.`)
  }
  if (u.protocol !== "https:") throw new Error("A client ID document is read only at an https address.")
  const init: RequestInit = { method: "GET", redirect: "manual", headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) }
  const standIn = standIns?.[u.hostname]
  const r = standIn ? await fetch(new URL(u.pathname + u.search, standIn), init) : await fetchClientMetadataResource(u, init)
  const headers: Record<string, string> = {}
  for (const k of KEEP) {
    const v = r.headers.get(k)
    if (v) headers[k] = v
  }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = r.body?.getReader()
  while (reader) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX) {
      await reader.cancel().catch(() => {})
      throw new Error("That document is bigger than 64 KB.")
    }
    chunks.push(value)
  }
  return { status: r.status, headers, body: Buffer.concat(chunks).toString("utf8") }
}
