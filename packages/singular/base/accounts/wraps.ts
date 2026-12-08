// wraps/: one small file that turns an outside service into a plugin's tools. It points at a tool server or at an
// API description, and names the account its calls are signed with:
//
//   wraps/bookkeeping.json   { "account": "bookkeeping", "server": "https://mcp.bookkeeping.example/mcp" }
//   wraps/bank.json          { "account": "bank", "api": "./openapi.json", "labels": { "pay": "Spend" } }
//
// Tools are read when the plugin loads (and kept, so they stay while the service does not answer). Each is View, Edit,
// Send, Spend or Delete: a GET or a read-only hint is View, a DELETE or a destructive hint Delete, and everything else
// Send, so a read-only agent link never reaches it; "labels" in the same file sets one, and check lists the ones nobody set. Every call goes through the vault, as the person calling.
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { McpError } from "@modelcontextprotocol/sdk/types.js"
import { DOES, type Does, Refusal, type Schema, type ToolDef } from "../../src/types.ts"

export type WrapFile = {
  account: string
  /** A tool server's address (it answers the agent tool protocol over HTTP). */
  server?: string
  /** An API description (OpenAPI, JSON): an address, or a file in the plugin's folder. */
  api?: string
  /** For an API description: the address calls go to, when it does not say so itself. */
  base?: string
  /** Put before every tool's name, to keep two services' tools apart. */
  prefix?: string
  /** Change what a tool is said to do: { "<tool>": "Send" }. */
  labels?: Record<string, Does>
  /** An address that says who the account is signed in as (a GET with its key): accounts.check reads it. */
  check?: string
}

/** How a wraps file's calls are sent: through the vault, with one account record's key (its handle). */
export type Send = (handle: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<Response>

const FIELDS = ["account", "server", "api", "base", "prefix", "labels", "check"]

export function wrapFiles(dir: string): string[] {
  const w = path.join(dir, "wraps")
  if (!fs.existsSync(w)) return []
  return fs
    .readdirSync(w)
    .filter((f) => /^[a-z0-9][a-z0-9_-]*\.json$/.test(f))
    .sort()
}

/** Read one wraps file, or say what is wrong with it. */
export function readWrap(dir: string, file: string, accounts: string[]): { wrap?: WrapFile; problems: string[] } {
  let w: any
  try {
    w = JSON.parse(fs.readFileSync(path.join(dir, "wraps", file), "utf8"))
  } catch (e: any) {
    return { problems: [`wraps/${file} is not valid JSON: ${e.message}`] }
  }
  const out: string[] = []
  if (!w || typeof w !== "object" || Array.isArray(w)) return { problems: [`wraps/${file} must be one object.`] }
  for (const k of Object.keys(w)) if (!FIELDS.includes(k)) out.push(`wraps/${file}: "${k}" is not a field (it has: ${FIELDS.join(", ")}).`)
  if (typeof w.account !== "string" || !w.account) out.push(`wraps/${file}: "account" names the account its calls are signed with.`)
  else if (!accounts.includes(w.account)) out.push(`wraps/${file} uses the account "${w.account}": name it in plugin.json too ("accounts": ["${w.account}"]).`)
  if (!!w.server === !!w.api) out.push(`wraps/${file} points at one thing: "server" (a tool server's address) or "api" (an API description).`)
  for (const k of ["server", "base", "check"]) if (w[k] !== undefined && !/^https?:\/\//.test(String(w[k]))) out.push(`wraps/${file}: "${k}" is an address starting with https://.`)
  if (w.api !== undefined && (typeof w.api !== "string" || (!/^https?:\/\//.test(w.api) && (path.isAbsolute(w.api) || w.api.split(/[\\/]/).includes(".."))))) out.push(`wraps/${file}: "api" is an address, or a file inside the plugin's folder.`)
  if (w.prefix !== undefined && (typeof w.prefix !== "string" || !/^[a-z][a-z0-9_]*$/.test(w.prefix))) out.push(`wraps/${file}: "prefix" is lower case letters, digits and underscores.`)
  if (w.labels !== undefined) {
    if (!w.labels || typeof w.labels !== "object" || Array.isArray(w.labels)) out.push(`wraps/${file}: "labels" is { "<tool>": "View" | "Edit" | "Send" | "Spend" | "Delete" }.`)
    else for (const [t, d] of Object.entries(w.labels)) if (!DOES.includes(d as Does)) out.push(`wraps/${file}: the label for "${t}" must be one of ${DOES.join(", ")}.`)
  }
  return out.length ? { problems: out } : { wrap: w as WrapFile, problems: [] }
}

/** A tool as read from a service: kept as plain data, made into a tool when the plugin loads. */
export type Listed = {
  name: string
  remote: string
  does: Does
  guessed?: true
  about: string
  input?: Schema
  call?: { method: string; path: string; params: { name: string; in: string }[]; body: boolean }
  /** A GraphQL API's field (Services): which operation, the field, its arguments with their GraphQL types, and the fields it gets back by default. */
  graphql?: { op: "query" | "mutation"; field: string; args: { name: string; type: string }[]; select: string }
}

export function hashOf(dir: string, file: string, wrap: WrapFile): string {
  const h = createHash("sha256").update(JSON.stringify(wrap))
  if (wrap.api && !/^https?:/.test(wrap.api)) {
    try {
      h.update(fs.readFileSync(path.join(dir, wrap.api)))
    } catch {}
  }
  return h.digest("hex").slice(0, 16)
}

const toolName = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "")
    .slice(0, 60)

/**
 * What a tool does: the file's own label wins; else only what is clearly a read is View (a GET, or a tool server's
 * read-only hint) and clearly a delete is Delete. Everything else is Send (a read-only link never reaches it), until the wraps
 * file labels it ("not destructive" is not taken to mean safe). `guessed` marks a label nobody set: check lists them.
 */
export function label(w: Pick<WrapFile, "labels">, name: string, hint: { readOnly?: boolean; destructive?: boolean; method?: string }): { does: Does; guessed?: true } {
  const l = w.labels?.[name]
  if (l) return { does: l }
  if (hint.method) return hint.method === "GET" || hint.method === "HEAD" ? { does: "View" } : hint.method === "DELETE" ? { does: "Delete" } : { does: "Send", guessed: true }
  if (hint.readOnly === true) return { does: "View" }
  if (hint.destructive === true) return { does: "Delete" }
  if (/^(delete|remove|destroy|purge)(_|$)/.test(name)) return { does: "Delete", guessed: true }
  return { does: "Send", guessed: true }
}

/** A JSON Schema as far as a tool's input says it: the parts Singular checks, the rest left out. */
function schemaOf(s: any, refs: (r: string) => any, depth = 0): Schema {
  if (!s || typeof s !== "object" || depth > 8) return {}
  if (s.$ref) return schemaOf(refs(s.$ref), refs, depth + 1)
  const out: Schema = {}
  const t = Array.isArray(s.type) ? s.type.find((x: string) => x !== "null") : s.type
  if (["object", "string", "number", "integer", "boolean", "array", "null"].includes(t)) out.type = t
  if (typeof s.description === "string") out.description = s.description.slice(0, 500)
  if (Array.isArray(s.enum)) out.enum = s.enum
  if (s.properties && typeof s.properties === "object") out.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, schemaOf(v, refs, depth + 1)]))
  if (Array.isArray(s.required)) out.required = s.required.filter((x: unknown) => typeof x === "string")
  if (s.items) out.items = schemaOf(s.items, refs, depth + 1)
  return out
}

// ---------- a tool server ----------

/**
 * One conversation with a tool server per account handle, on the official MCP SDK's client: started once, then
 * reused. Every request goes out through the vault with that account's key (send), never with the key here.
 */
export class ToolServer {
  private clients = new Map<string, Promise<Client>>()
  private url: string
  private send: Send
  constructor(url: string, send: Send) {
    this.url = url
    this.send = send
  }

  /** The protocol version the last conversation agreed on, for a test to name. */
  version: string | undefined

  private client(account: string): Promise<Client> {
    let c = this.clients.get(account)
    if (!c) {
      const viaVault: FetchLike = async (url, init) => {
        // The vault sends one request and hands back its whole answer: no stream left open (the client takes 405 as
        // "this server keeps no stream", and asks with POST alone).
        if ((init?.method ?? "GET") === "GET") return new Response(null, { status: 405 })
        const headers = Object.fromEntries(new Headers(init?.headers).entries())
        const body = init?.body === undefined || init.body === null ? undefined : (typeof init.body === "string" ? Buffer.from(init.body) : Buffer.from(await new Response(init.body as BodyInit).arrayBuffer())).toString("base64")
        return this.send(account, String(url), { method: init?.method ?? "GET", headers, ...(body !== undefined ? { body } : {}) })
      }
      c = (async () => {
        const client = new Client({ name: "singular", version: "1" })
        await client.connect(new StreamableHTTPClientTransport(new URL(this.url), { fetch: viaVault }))
        this.version = (client.transport as StreamableHTTPClientTransport | undefined)?.protocolVersion
        return client
      })()
      c.catch(() => this.clients.delete(account))
      this.clients.set(account, c)
    }
    return c
  }

  /** One request, in plain words when it fails; a conversation the server forgot (404) starts again once. */
  private async ask<T>(account: string, fn: (c: Client) => Promise<T>, again = true): Promise<T> {
    const host = new URL(this.url).host
    try {
      return await fn(await this.client(account))
    } catch (e: any) {
      const status = e?.code ?? e?.status
      if (again && (status === 404 || /\b404\b|session/i.test(String(e?.message)))) {
        this.clients.delete(account)
        return this.ask(account, fn, false)
      }
      if (e instanceof Refusal) throw e
      const msg = String(e?.message ?? e).replace(/^(MCP error -?\d+: |Error POSTing to endpoint \(HTTP \d+\): )/, "")
      throw new Refusal("failed", e instanceof McpError ? `${host} said: ${msg}` : `${host} answered: ${msg.slice(0, 300)}`)
    }
  }

  async list(account: string, w: Pick<WrapFile, "prefix" | "labels">): Promise<Listed[]> {
    const out: Listed[] = []
    let cursor: string | undefined
    for (let page = 0; page < 20; page++) {
      const r = await this.ask(account, (c) => c.listTools(cursor ? { cursor } : {}))
      for (const t of r.tools ?? []) {
        const name = (w.prefix ?? "") + toolName(String(t.name))
        if (!name) continue
        out.push({ name, remote: String(t.name), ...label(w, name, { readOnly: t.annotations?.readOnlyHint, destructive: t.annotations?.destructiveHint }), about: String(t.description ?? t.title ?? t.name).slice(0, 1000), input: schemaOf(t.inputSchema, () => ({})) })
      }
      cursor = r.nextCursor
      if (!cursor) break
    }
    return out
  }

  /** Call one tool with an account handle (the calling person's own, or everyone's). */
  async call(account: string, remote: string, args: unknown): Promise<unknown> {
    const r: any = await this.ask(account, (c) => c.callTool({ name: remote, arguments: (args ?? {}) as Record<string, unknown> }))
    const text = (r?.content ?? [])
      .filter((c: any) => c?.type === "text")
      .map((c: any) => c.text)
      .join("\n")
    if (r?.isError) throw new Refusal("failed", text || `${remote} failed at ${new URL(this.url).host}.`)
    if (r?.structuredContent !== undefined) return r.structuredContent
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
}

// ---------- an API description ----------

export async function readApi(dir: string, w: WrapFile, fetchText: (url: string) => Promise<string>): Promise<{ base: string; tools: Listed[] }> {
  const local = !/^https?:/.test(w.api!)
  const text = local ? fs.readFileSync(path.join(dir, w.api!), "utf8") : await fetchText(w.api!)
  let spec: any
  try {
    spec = JSON.parse(text)
  } catch {
    throw new Error(`${w.api} is not a JSON API description.`)
  }
  if (!spec?.paths) throw new Error(`${w.api} has no "paths": it is not an API description.`)
  const server = w.base ?? spec.servers?.[0]?.url
  if (!server) throw new Error(`${w.api} names no address to call: add "base" to the wraps file.`)
  const base = local || /^https?:/.test(server) ? server : new URL(server, w.api).href
  return { base, tools: toolsOfSpec(spec, w) }
}

/** The tools an API description (OpenAPI, as an object) makes: one per operation. */
export function toolsOfSpec(spec: any, w: Pick<WrapFile, "prefix" | "labels">): Listed[] {
  const refs = (r: string) => (r.startsWith("#/") ? r.slice(2).split("/").reduce((o: any, k) => o?.[k.replace(/~1/g, "/").replace(/~0/g, "~")], spec) : undefined)
  const tools: Listed[] = []
  for (const [p, item] of Object.entries<any>(spec.paths)) {
    for (const method of ["get", "post", "put", "patch", "delete", "head"]) {
      const op = item?.[method]
      if (!op) continue
      const name = (w.prefix ?? "") + toolName(String(op.operationId ?? `${method}_${p.replace(/[{}]/g, "")}`))
      if (!name) continue
      const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((x: any) => (x.$ref ? refs(x.$ref) : x)).filter((x: any) => x?.name && ["path", "query", "header"].includes(x.in))
      const properties: Record<string, Schema> = {}
      const required: string[] = []
      for (const x of params) {
        properties[x.name] = { ...schemaOf(x.schema, refs), ...(x.description ? { description: String(x.description).slice(0, 500) } : {}) }
        if (x.required || x.in === "path") required.push(x.name)
      }
      const rb = op.requestBody?.$ref ? refs(op.requestBody.$ref) : op.requestBody
      const json = rb?.content?.["application/json"]?.schema
      if (json) {
        properties.body = schemaOf(json, refs)
        if (rb.required) required.push("body")
      }
      tools.push({
        name,
        remote: String(op.operationId ?? name),
        ...label(w, name, { method: method.toUpperCase() }),
        about: String(op.summary ?? op.description ?? `${method.toUpperCase()} ${p}`).slice(0, 1000),
        input: { type: "object", properties, required },
        call: { method: method.toUpperCase(), path: p, params: params.map((x: any) => ({ name: x.name, in: x.in })), body: !!json },
      })
    }
  }
  return tools
}

/** Run one call of an API description. */
export async function callApi(base: string, t: Listed, input: Record<string, any>, account: string, send: Send): Promise<unknown> {
  const c = t.call!
  let p = c.path
  const query = new URLSearchParams()
  const headers: Record<string, string> = { accept: "application/json" }
  for (const x of c.params) {
    const v = input[x.name]
    if (v === undefined || v === null) continue
    if (x.in === "path") p = p.replace(`{${x.name}}`, encodeURIComponent(String(v)))
    else if (x.in === "query") query.set(x.name, typeof v === "object" ? JSON.stringify(v) : String(v))
    else headers[x.name] = String(v)
  }
  const url = base.replace(/\/$/, "") + p + (query.size ? `?${query}` : "")
  let body: string | undefined
  if (c.body && input.body !== undefined) {
    headers["content-type"] = "application/json"
    body = Buffer.from(JSON.stringify(input.body)).toString("base64")
  }
  const r = await send(account, url, { method: c.method, headers, body })
  const text = await r.text()
  if (r.status >= 300) throw new Refusal("failed", `${new URL(url).host} answered ${r.status}: ${text.slice(0, 500)}`)
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export type { ToolDef }
