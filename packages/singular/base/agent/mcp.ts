// The agent connection on the official MCP SDK: its Server answers every message (start, tools, resources, the events
// extension), its Streamable HTTP transport serves /agent (and dev's local /_singular/mcp), and its stdio transport
// serves `singular mcp`. What each tool does stays in index.ts; this file is only the protocol.
import { logActor } from "../../src/logline.ts"
import type http from "node:http"
import { randomBytes } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import {
  CallToolRequestSchema,
  ElicitResultSchema,
  ErrorCode,
  InitializeRequestSchema,
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type ClientCapabilities,
  type InitializeRequest,
  type JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"
import type { Db } from "../../src/types.ts"

/** A question asked in the chat itself (MCP elicitation), when the agent app can show one. */
export type Elicit = (q: { message: string; schema: { type: "object"; properties: Record<string, unknown>; required?: string[] } }) => Promise<{ action: "accept" | "decline" | "cancel"; content?: Record<string, unknown> }>

/** What the connection answers, for one person through one link. Each throws McpError for a protocol error. */
export type Answers = {
  name: string
  version: string
  instructions: string
  tools: (apps: boolean) => unknown[]
  call: (name: string, args: any, o: { apps: boolean; elicit?: Elicit }) => Promise<Record<string, unknown>>
  resources: () => Promise<unknown[]>
  read: (uri: string) => Promise<Record<string, unknown>>
  events: (method: string, params: any) => Promise<unknown>
  /** The skills extension (io.modelcontextprotocol/skills): every skill this link may read, as the extension lists it. */
  skills: () => Promise<SkillEntry[]>
}

/** One skill as the skills extension lists it: its SKILL.md's address, its header, and every file with its digest. */
export type SkillEntry = { uri: string; frontmatter: Record<string, string>; resources: { uri: string; digest: string; size: number }[] }

/** The skills extension's name, as servers declare it under capabilities.extensions. */
export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills"

export { ErrorCode, McpError }

const EVENT_METHODS = ["events/list", "events/subscribe", "events/unsubscribe"] as const

/** Whether the agent app said, when it connected, that it shows MCP Apps (the io.modelcontextprotocol/ui extension). */
export type ShowsApps = (caps: ClientCapabilities | undefined) => boolean

/** One SDK Server answering for a person. `apps` overrides what the app said (for a message that comes without a start). */
export function server(a: Answers, showsApps: ShowsApps, apps?: boolean): Server {
  const s = new Server(
    { name: a.name, version: a.version },
    {
      capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, extensions: { [SKILLS_EXTENSION]: {} }, experimental: { events: { methods: [...EVENT_METHODS], signature: "standard-webhooks" } } },
      instructions: a.instructions,
    },
  )
  const shows = () => apps ?? showsApps(s.getClientCapabilities())
  s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: a.tools(shows()) as any }))
  s.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const caps = s.getClientCapabilities()
    // Form questions in the chat itself, when the app said it can show them.
    const elicit: Elicit | undefined = caps?.elicitation
      ? async (q) => (await extra.sendRequest({ method: "elicitation/create", params: { mode: "form", message: q.message, requestedSchema: q.schema } as any }, ElicitResultSchema)) as any
      : undefined
    return (await a.call(req.params.name, req.params.arguments ?? {}, { apps: shows(), elicit })) as any
  })
  s.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: (await a.resources()) as any }))
  s.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({ resourceTemplates: [] }))
  s.setRequestHandler(ReadResourceRequestSchema, async (req) => (await a.read(req.params.uri)) as any)
  // The skills extension: the same skills as the resources, listed with their files, and one by its SKILL.md address.
  s.setRequestHandler(z.object({ method: z.literal("skills/list"), params: z.any().optional() }) as any, async () => ({ resultType: "complete", skills: await a.skills() }) as any)
  s.setRequestHandler(z.object({ method: z.literal("skills/get"), params: z.object({ uri: z.string() }).passthrough() }) as any, async (req: any) => {
    const skill = (await a.skills()).find((k) => k.uri === req.params.uri)
    if (!skill) throw new McpError(ErrorCode.InvalidParams, `There is no skill at "${req.params.uri}".`)
    return { resultType: "complete", skill } as any
  })
  for (const method of EVENT_METHODS) s.setRequestHandler(z.object({ method: z.literal(method), params: z.any().optional() }) as any, async (req: any) => (await a.events(method, req.params ?? {})) as any)
  return s
}

/**
 * One message, answered in this process: for tests, and for anything that has the message in hand. Notifications
 * answer nothing.
 */
export async function once(s: Server, msg: any): Promise<unknown> {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return { jsonrpc: "2.0", id: null, error: { code: ErrorCode.InvalidRequest, message: "Send one JSON-RPC message." } }
  const [mine, theirs] = InMemoryTransport.createLinkedPair()
  await s.connect(mine)
  try {
    if (msg.id === undefined || msg.id === null) {
      await theirs.send(msg)
      return undefined
    }
    const answered = new Promise<unknown>((resolve) => {
      theirs.onmessage = (m: any) => {
        if (m.id === msg.id && ("result" in m || "error" in m)) resolve(m)
      }
    })
    await theirs.start()
    await theirs.send(msg)
    return await answered
  } finally {
    await s.close().catch(() => {})
  }
}

type Session = { params: InitializeRequest["params"] }

/**
 * The Streamable HTTP side: a session per connection, made by its start (initialize) and bound to the person and the
 * link that signed in. A message with no session and no start is answered on its own (a script with a key).
 */
export class Sessions<W extends { person: { id: string; kind?: string }; link?: string }> {
  private db: () => Db
  private make: (who: W) => Answers
  private showsApps: ShowsApps
  constructor(make: (who: W) => Answers, showsApps: ShowsApps, db: () => Db) {
    this.make = make
    this.showsApps = showsApps
    this.db = db
  }

  /** Answer one request. `who` is the signed-in person and the link they came through; `body` the parsed JSON. */
  async handle(req: http.IncomingMessage, res: http.ServerResponse, body: unknown, who: W, headers: Record<string, string> = {}): Promise<void> {
    logActor(who.person.id)
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v)
    const given = String(req.headers["mcp-session-id"] ?? "")
    const accept = String(req.headers.accept ?? "")
    // An app that only takes JSON gets JSON; one that takes a stream gets one (questions in the chat need it).
    const json = !accept.includes("text/event-stream")
    req.headers.accept = "application/json, text/event-stream"
    const start = InitializeRequestSchema.safeParse(body)
    const endpoint = (req.url ?? "").split("?")[0]!
    const kind = who.person.kind ?? "member"
    const actor = [who.person.id, kind, who.link ?? null, endpoint]
    let session: Session | undefined
    if (given) {
      if (start.success) return sendError(res, 400, (body as any)?.id ?? null, -32600, "This session is already initialized.")
      if (/^[A-Za-z0-9_-]{24}$/.test(given)) session = await this.db().one<Session>(`update http_sessions set seen_at = now()
        where id = $1 and member = $2 and kind = $3 and link is not distinct from $4 and endpoint = $5
          and seen_at > now() - interval '24 hours' returning params`, [given, ...actor])
      if (!session) return sendError(res, 404, (body as any)?.id ?? null, -32001, "That session is over: connect again.")
      if (req.method === "DELETE") {
        await this.db().query("delete from http_sessions where id = $1", [given])
        res.writeHead(200).end()
        return
      }
    }
    const s = server(this.make(who), this.showsApps)
    // Re-create the SDK's negotiated client capabilities before attaching this request's HTTP transport.
    if (session) await once(s, { jsonrpc: "2.0", id: 0, method: "initialize", params: session.params })
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: start.success ? () => randomBytes(18).toString("base64url") : undefined,
      enableJsonResponse: json,
      onsessioninitialized: start.success ? async (id) => {
        await this.db().query("insert into http_sessions (id, member, kind, link, endpoint, params) values ($1, $2, $3, $4, $5, $6::jsonb)", [id, ...actor, JSON.stringify(start.data.params)])
        if (Math.random() < 0.02) await this.db().query("delete from http_sessions where seen_at < now() - interval '24 hours'")
      } : undefined,
    })
    const closed = new AbortController()
    if (session) {
      res.setHeader("mcp-session-id", given)
      this.questions(given, transport, closed.signal)
    }
    if (start.success || session) res.setHeader("access-control-expose-headers", "www-authenticate, mcp-session-id")
    await s.connect(transport)
    res.once("close", () => {
      closed.abort()
      void s.close().catch(() => {})
    })
    return transport.handleRequest(req, res, body)
  }

  /** Replies to questions can land on any copy while the originating request's stream stays open. */
  private questions(session: string, transport: StreamableHTTPServerTransport, signal: AbortSignal) {
    transport.onmessage = (m) => {
      if (!(isJSONRPCResultResponse(m) || isJSONRPCErrorResponse(m)) || typeof m.id !== "string" || !m.id.startsWith("ask_")) return
      void this.db().query("update http_questions set answer = $3::jsonb where session = $1 and id = $2 and answer is null", [session, m.id, JSON.stringify(m)]).catch(() => {})
    }
    const send = transport.send.bind(transport)
    transport.send = async (m, opts) => {
      if (!isJSONRPCRequest(m) || m.method !== "elicitation/create") return send(m, opts)
      const id = `ask_${randomBytes(18).toString("base64url")}`
      await this.db().query("insert into http_questions (session, id) values ($1, $2)", [session, id])
      const poll = async () => {
        try {
          for (let i = 0; i < 300 && !signal.aborted; i++) {
            const row = await this.db().one<{ answer: JSONRPCMessage | null }>("select answer from http_questions where session = $1 and id = $2", [session, id])
            if (!row) return
            if (row.answer && (isJSONRPCResultResponse(row.answer) || isJSONRPCErrorResponse(row.answer))) {
              transport.onmessage?.({ ...row.answer, id: m.id })
              return
            }
            await delay(200, undefined, { signal })
          }
        } finally {
          await this.db().query("delete from http_questions where session = $1 and id = $2", [session, id])
        }
      }
      await send({ ...m, id }, opts)
      void poll().catch(() => {})
    }
  }

  /** End every session of a member (they left, or their sign-in ended). */
  async endFor(member: string) {
    await this.db().query("delete from http_sessions where member = $1 and kind = 'member'", [member])
  }
}

function sendError(res: http.ServerResponse, status: number, id: unknown, code: number, message: string) {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }))
}
