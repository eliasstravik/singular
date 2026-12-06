import assert from "node:assert/strict"
import { once } from "node:events"
import fs from "node:fs/promises"
import { IncomingMessage, ServerResponse } from "node:http"
import { Socket } from "node:net"
import { test } from "node:test"
import { PGlite } from "@electric-sql/pglite"
import { type Answers, Sessions } from "../base/agent/mcp.ts"
import type { Db } from "../src/types.ts"

test("twenty calls on one agent session can go to either copy", async () => {
  const pg = new PGlite()
  await pg.exec(await fs.readFile(new URL("../base/agent/migrations/011-shared-http.sql", import.meta.url), "utf8"))
  const db = {
    query: async (sql: string, params?: unknown[]) => (await pg.query(sql, params)).rows,
    one: async (sql: string, params?: unknown[]) => (await pg.query(sql, params)).rows[0],
  } as Db
  const answers: Answers = {
    name: "Example", version: "1.0", instructions: "",
    tools: (apps) => (apps ? ["search", "execute", "show", "screen"] : ["search", "execute", "show"]).map((name) => ({ name, inputSchema: { type: "object" } })),
    call: async () => ({ content: [] }),
    resources: async () => [],
    read: async () => ({}),
    events: async () => ({}),
    skills: async () => [],
  }
  const copy = [new Sessions(() => answers, (c) => !!c?.experimental?.apps, () => db), new Sessions(() => answers, (c) => !!c?.experimental?.apps, () => db)]
  async function send(i: number, body: unknown, session?: string, method = "POST", person = "member") {
    const socket = new Socket({ writable: true })
    const sent: Buffer[] = []
    socket._write = (chunk, _encoding, done) => { sent.push(Buffer.from(chunk)); done() }
    socket._writev = undefined as any
    const req = new IncomingMessage(socket)
    req.url = "/agent"
    req.method = method
    req.headers = { host: "127.0.0.1", "content-type": "application/json", ...(session ? { "mcp-session-id": session } : {}) }
    req.rawHeaders = Object.entries(req.headers).flat() as string[]
    const res = new ServerResponse(req)
    res.assignSocket(socket)
    const ended = once(res, "finish")
    try {
      await copy[i]!.handle(req, res, body, { person: { id: person } })
      await ended
      return { status: res.statusCode, session: res.getHeader("mcp-session-id"), written: Buffer.concat(sent).toString() }
    } finally {
      res.emit("close")
      socket.destroy()
    }
  }
  const msg = (method: string, params = {}) => ({ jsonrpc: "2.0", id: 1, method, params })
  try {
    const start = await send(0, msg("initialize", { protocolVersion: "2025-03-26", capabilities: { experimental: { apps: {} } }, clientInfo: { name: "app", version: "1.0" } }))
    assert.equal(start.status, 200)
    assert.equal(typeof start.session, "string")
    for (let i = 0; i < 20; i++) {
      const call = await send(i % 2, msg("tools/list"), String(start.session))
      assert.equal(call.status, 200, call.written)
      assert.match(call.written, /"name":"screen"/)
    }
    assert.equal((await send(1, msg("tools/list"), String(start.session), "POST", "other")).status, 404)
    assert.equal((await send(1, undefined, String(start.session), "DELETE")).status, 200)
    assert.equal((await send(0, msg("tools/list"), String(start.session))).status, 404)
  } finally {
    await pg.close()
  }
})

test("one agent file link serves the same file six times across two copies", async () => {
  const agent = (await import("../base/agent/index.ts")).default
  const { Readable, Writable } = await import("node:stream")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const dir = await fs.mkdtemp(join(tmpdir(), "singular-file-copies-"))
  const pg = new PGlite()
  try {
    const migrations = new URL("../base/agent/migrations/", import.meta.url)
    for (const file of (await fs.readdir(migrations)).sort()) {
      await pg.exec(await fs.readFile(new URL(file, migrations), "utf8"))
    }
    const who = { id: "owner", name: "Owner", role: "Owner" as const }
    const file = { handle: "f_examplefileexamplefile11", name: "receipt.txt", type: "text/plain", size: 13 }
    const copies: { connection: import("../base/agent/index.ts").ConnectionApi; route: import("../src/types.ts").Handler }[] = []
    for (let i = 0; i < 2; i++) {
      let connection!: import("../base/agent/index.ts").ConnectionApi
      let route!: import("../src/types.ts").Handler
      await agent.start!({
        root: dir,
        dataDir: dir,
        address: () => "http://127.0.0.1",
        mode: "dev",
        from: () => ({ query: async (sql: string, args: any[]) => (await pg.query(sql, args)).rows, one: async (sql: string, args: any[]) => (await pg.query(sql, args)).rows[0] }),
        need: (name: string) => name === "people" ? {
          onRemoved: () => {}, person: async (id: string) => id === who.id ? who : undefined,
          mayUse: async () => true,
        } : name === "storage" ? {
          fileStream: async () => ({ ...file, stream: Readable.from(["Share receipt"]) }),
        } : undefined,
        provide: (name: string, value: any) => { if (name === "connection") connection = value },
        give: () => {},
        route: (path: string, fn: import("../src/types.ts").Handler) => { if (path === "/agent") route = fn },
        tool: () => {},
        onStarted: () => {},
        onCheck: () => {},
        log: () => {},
        tools: () => [{ name: "notes.file", plugin: "notes", does: "View", about: "The receipt." }],
        plugins: () => [{ name: "notes", title: "Notes", state: "running" }],
        toolCtx: () => ({ files: { info: async () => file } }),
        call: async () => file,
      } as any)
      copies.push({ connection, route })
    }
    const reply = await copies[0]!.connection.rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "call", arguments: { tool: "notes.file" } } }, who)
    const link = reply.result.content.find((item: any) => item.type === "resource_link")
    assert.ok(link?.uri, JSON.stringify(reply))
    for (let i = 0; i < 6; i++) {
      const url = new URL(link.uri)
      let status = 0
      let data = ""
      const res = Object.assign(new Writable({ write(chunk, _, done) { data += chunk; done() } }), {
        writeHead: (code: number) => { status = code },
      }) as unknown as ServerResponse
      const response = await copies[i % 2]!.route({ method: "GET", headers: { host: "127.0.0.1" } } as IncomingMessage, res, url)
      assert.deepEqual([response, status, data], [true, 200, "Share receipt"])
    }
  } finally {
    await pg.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})
