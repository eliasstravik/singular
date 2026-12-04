import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { once } from "node:events"
import path from "node:path"
import { test } from "node:test"
import { setTimeout as pause } from "node:timers/promises"
import { promisify } from "node:util"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { BIN, Browser, freshDb, notes, repo, rm, write } from "./helpers.ts"
import { s3Env, startS3 } from "./s3.ts"

const exec = promisify(execFile)

function start(root: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, [BIN, "start"], { cwd: root, env })
  const exited = once(child, "exit")
  let output = ""
  child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString() })
  child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString() })
  return {
    async address() {
      for (let i = 0; i < 600 && child.exitCode === null && !child.signalCode; i++) {
        const address = output.match(/✓ Singular runs · (http:\/\/127\.0\.0\.1:\d+)/)?.[1]
        if (address && (await fetch(address + "/_singular/ready").catch(() => undefined))?.ok) return address
        await pause(100)
      }
      assert.fail(`The installed server did not start:\n${output}`)
    },
    logs: () => output,
    async stop() { if (child.exitCode === null && !child.signalCode) child.kill(); await exited },
  }
}

test("two installed servers share agent sessions, keys and file downloads", async () => {
  const db = await freshDb()
  const root = repo({ notes: {
    ...notes(),
    "tools/keep.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Keep a receipt.", run: (_, ctx) => ctx.files.save("One shared receipt", { name: "receipt.txt", type: "text/plain" }) })`,
    "tools/receipt.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Read a receipt.", run: async (_, ctx) => (await ctx.files.list())[0] })`,
  } }, { people: true, extra: ["base:clients"] })
  write(root, "clients/reports", { "client.json": JSON.stringify({
    name: "reports", title: "Reports", kind: "system", for: "members", reach: { plugins: ["notes"] },
  }) })
  const s3 = await startS3()
  const env = {
    ...process.env, ...s3Env(s3), NODE_OPTIONS: "", DATABASE_URL: db.url,
    SINGULAR_PORT: "0", SINGULAR_LISTEN: "127.0.0.1", SINGULAR_LOG: "",
  }
  const copies = [0, 1].map((i) => {
    const settings = { ...env, SINGULAR_DATA: path.join(root, `data-${i}`) }
    const server = start(root, settings)
    return {
      ...server,
      async command(...args: string[]) {
        const { stdout } = await exec(process.execPath, [BIN, ...args, "--json"], { cwd: root, env: settings })
        return JSON.parse(stdout)
      },
    }
  })
  try {
    const addresses = await Promise.all(copies.map((copy) => copy.address()))
    const [first, second] = copies
    const owner = new Browser(addresses[0])
    const invite = await first.command("owner-link")
    assert.equal((await owner.go(invite.link, { email: "shared-owner@example.test", password: "A throwaway long password" })).location, "/sign-in/setup")
    const setup = await owner.go("/sign-in/setup")
    const secret = /Or type this key: ([A-Z2-7 ]+)</.exec(setup.text)?.[1]?.replaceAll(" ", "")
    assert.ok(secret, "the owner gets a second sign-in step")
    assert.equal((await owner.go("/sign-in/setup", { code: codeAt(secret, stepNow()) })).location, "/")
    assert.ok((await owner.call("notes.keep")).ok)
    const invalid = await fetch(addresses[0] + "/_ui/call", {
      method: "POST",
      headers: {
        cookie: [...owner.jar].map(([key, value]) => `${key}=${value}`).join("; "),
        "content-type": "application/json", origin: addresses[0], "x-singular": "1",
      },
      body: JSON.stringify({ tool: "notes.add", input: {} }),
    })
    assert.equal((await invalid.json()).error, "bad_input")
    const requestId = invalid.headers.get("x-request-id")
    assert.ok(requestId)
    assert.ok((await owner.call("clients.list")).ok)
    const approvals = (await owner.call("approvals.list")).result.waiting
    const approval = approvals.find((item: { title: string; tool: string }) => item.tool === "clients.permit")
    assert.ok(approval, "the owner must let the client in")
    assert.ok((await owner.answer(approval.id, true)).ok)
    const client = await owner.call("clients.make_key", { client: "reports", name: "Reports" })
    assert.ok(client.ok, client.message)
    const retry = (address: string) => fetch(address + "/api/v1/tools/notes/add", {
      method: "POST",
      headers: { authorization: `Bearer ${client.result.key}`, "content-type": "application/json", "idempotency-key": "same-report" },
      body: JSON.stringify({ text: "One row after five tries" }),
    })
    const responses = await Promise.all(Array.from({ length: 5 }, (_, i) => retry(addresses[i % 2])))
    assert.ok(responses.some((response) => response.status === 200), JSON.stringify(responses.map((response) => response.status)))
    for (const response of responses) {
      const body = await response.json()
      if (response.status !== 200) assert.deepEqual([response.status, body.code], [409, "idempotency_pending"])
    }
    const replay = await retry(addresses[1])
    assert.equal(replay.status, 200, await replay.text())
    assert.deepEqual((await owner.call("notes.list")).result, [{ text: "One row after five tries" }])
    const link = await owner.call("agent.make_link", { name: "Reports" })
    assert.ok(link.ok, link.message)
    const browserKey = await owner.call("agent.make_key", { link: link.result.id, name: "Browser report" })
    assert.ok(browserKey.ok)
    const commandKey = await second.command("key", "new", link.result.id, "--name", "Server report")
    const call = (address: string, key: string, method: string, params = {}, session?: string) =>
      fetch(address + `/agent/l/${link.result.id}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`, "content-type": "application/json",
          accept: "application/json", "mcp-protocol-version": "2025-03-26",
          ...(session ? { "mcp-session-id": session } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })
    const init = { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "report", version: "1" } }
    for (const key of [commandKey.key, browserKey.result.key]) {
      const started = await call(addresses[0], key, "initialize", init)
      assert.equal(started.status, 200, await started.text())
      const session = started.headers.get("mcp-session-id")
      assert.ok(session)
      for (let i = 0; i < 20; i++) {
        const reply = await call(addresses[i % 2], key, "tools/list", {}, session)
        assert.equal(reply.status, 200)
        assert.deepEqual((await reply.json()).result.tools.map((tool: { name: string }) => tool.name), ["search", "execute", "show"])
      }
      const result = await call(addresses[1], key, "tools/call", { name: "execute", arguments: { code: "async () => tools.notes.receipt()" } }, session)
      assert.equal(result.status, 200)
      const reply = await result.json()
      const file = reply.result.content.find((item: { type: string }) => item.type === "resource_link")
      assert.ok(file, JSON.stringify(reply))
      for (const address of addresses) {
        const downloaded = await fetch(address + new URL(file.uri).pathname)
        assert.equal(downloaded.status, 200)
        assert.equal(await downloaded.text(), "One shared receipt")
      }
    }
    await first.command("key", "revoke", commandKey.id)
    for (const address of addresses) {
      assert.equal((await call(address, commandKey.key, "initialize", init)).status, 401)
      assert.equal((await call(address, browserKey.result.key, "initialize", init)).status, 200)
    }
    const logs = first.logs().split("\n").slice(0, -1).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line))
    const traced = logs.filter((line) => line.requestId === requestId)
    assert.equal(traced.filter((line) => line.msg === "Request completed" && line.path === "/_ui/call").length, 1)
    assert.equal(traced.filter((line) => line.msg === "Tool call failed" && line.tool === "notes.add" && line.level === "error").length, 1)
    console.log("Both keys made 20 alternating calls and downloaded the same file from both copies. Revocation took effect on both.")
    console.log("Five concurrent requests and a later replay left one database row.")
  } finally {
    await Promise.all(copies.map((copy) => copy.stop()))
    await s3.close()
    await db.drop()
    rm(root)
  }
})
