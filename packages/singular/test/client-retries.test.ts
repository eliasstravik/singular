import assert from "node:assert/strict"
import fs from "node:fs"
import type http from "node:http"
import { Readable } from "node:stream"
import { test } from "node:test"
import { PGlite } from "@electric-sql/pglite"
import { httpDoor } from "../base/clients/api.ts"
import type { Handler, PluginCtx } from "../src/types.ts"
import { DEV_OWNER } from "../src/loader.ts"

test("five parallel retries take one turn across two client doors, and a wide client cannot grant access", async () => {
  const pg = new PGlite()
  try {
    const dir = new URL("../base/clients/migrations/", import.meta.url)
    for (const file of fs.readdirSync(dir).sort()) await pg.exec(fs.readFileSync(new URL(file, dir), "utf8"))
    let count = 0
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const doors: Handler[] = []
    const db = {
      query: async (sql: string, values?: unknown[]) => (await pg.query(sql, values)).rows,
      one: async (sql: string, values?: unknown[]) => (await pg.query(sql, values)).rows[0],
    }
    const ctx = {
      from: () => db,
      need: () => undefined,
      plugins: () => [{ name: "notes", state: "running" }, { name: "agent", state: "running", from: "base" }],
      tools: () => [
        { name: "notes.add", plugin: "notes", does: "Edit" },
        { name: "notes.list", plugin: "notes", does: "View" },
        { name: "agent.make_link", plugin: "agent", does: "Edit" },
      ],
      route: (_: string, handler: Handler) => doors.push(handler),
      address: () => "http://127.0.0.1",
      mode: "dev",
      log: () => {},
      call: async () => {
        count++
        entered.resolve()
        await release.promise
        return { count }
      },
    } as unknown as PluginCtx
    for (let i = 0; i < 2; i++) httpDoor(ctx, {
      byName: () => undefined,
      all: () => [],
      conn: () => ({ who: async () => ({ person: DEV_OWNER, scope: { id: "client:desktop" }, client: "desktop", via: "person" }) }) as any,
      approvals: () => undefined,
      title: () => "Example",
    })
    async function send(i: number, tool = "notes/add", body = '{"text":"One note"}') {
      const req = Object.assign(Readable.from([Buffer.from(body)]), { headers: { "idempotency-key": "same" }, method: "POST" }) as unknown as http.IncomingMessage
      let status = 0
      let result: any
      const res = {
        writeHead: (code: number) => { status = code },
        end: (data: string) => { result = JSON.parse(data) },
      } as unknown as http.ServerResponse
      await doors[i]!(req, res, new URL(`http://127.0.0.1/api/v1/tools/${tool}`))
      return { status, result }
    }
    const first = send(0)
    await entered.promise
    try {
      const trials = Promise.all([send(1), send(0), send(1), send(0)])
      let limit: ReturnType<typeof setTimeout> | undefined
      const wait = new Promise<never>((_, reject) => {
        limit = setTimeout(() => reject(new Error(`The four retries did not return. Tool calls started: ${count}.`)), 2000)
      })
      const retried = await Promise.race([trials, wait]).finally(() => clearTimeout(limit))
      assert.ok(retried.every((r) => r.status === 409 && r.result.code === "idempotency_pending"))
      assert.equal(count, 1)
    } finally {
      release.resolve()
    }
    assert.deepEqual(await first, { status: 200, result: { result: { count: 1 } } })
    assert.deepEqual(await send(1), await first)
    assert.equal((await send(1, "notes/list")).result.code, "idempotency_conflict")
    assert.equal((await send(1, "notes/add", '{"text":"Another note"}')).result.code, "idempotency_conflict")
    assert.equal((await send(1, "agent/make_link", '{"build":true}')).status, 403)
    assert.equal(count, 1)
  } finally {
    await pg.close()
  }
})
