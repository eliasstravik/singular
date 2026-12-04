// The web server on Hono's router: the same answers as before. Its own names only (421 elsewhere, "up" for a health
// check), HEAD as GET without a body, the longest address first with fall-through, a plain 500 on a throw, a
// plugin's body read by the plugin itself, and a JSON 404 when nothing answers.
import assert from "node:assert/strict"
import http from "node:http"
import { Readable } from "node:stream"
import { test } from "node:test"
import { serve } from "../src/dev.ts"
import { Loader } from "../src/loader.ts"
import { BodyTooLarge, FORM_BYTES, readBody } from "../src/page.ts"
import { dispatch, pluginRouter, type Route } from "../src/router.ts"
import { repo, rm } from "./helpers.ts"

/** A request with a Host of our own choosing (fetch does not let a page pick it). */
function ask(port: number, o: { method?: string; path?: string; host?: string; body?: string; type?: string }): Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method: o.method ?? "GET", path: o.path ?? "/", headers: { host: o.host ?? `127.0.0.1:${port}`, ...(o.body ? { "content-type": o.type ?? "application/json" } : {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => resolve({ status: res.statusCode!, text: Buffer.concat(chunks).toString("utf8"), headers: res.headers }))
    })
    r.on("error", reject)
    r.end(o.body)
  })
}

test("the server: its own names only, HEAD as GET, a JSON 404", async () => {
  const root = repo({})
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  const s = await serve(loader, 4790)
  const port = Number(new URL(s.address).port)
  try {
    const status = await ask(port, { path: "/_singular/status" })
    assert.equal(status.status, 200)
    assert.deepEqual(JSON.parse(status.text), { ok: true })
    const tooBig = await ask(port, { method: "POST", path: "/sign-in", type: "application/x-www-form-urlencoded", body: "email=" + "a".repeat(FORM_BYTES) })
    assert.equal(tooBig.status, 413)

    assert.equal(status.headers["content-type"], "application/json; charset=utf-8")

    // Another name pointed at this machine: nothing, but a health check still hears "up".
    const evil = await ask(port, { path: "/", host: "evil.example" })
    assert.equal(evil.status, 421)
    assert.match(evil.text, /answers only at its own address/)
    assert.match(evil.text, /not at evil\.example/)
    const health = await ask(port, { path: "/_singular/status", host: "evil.example" })
    assert.deepEqual([health.status, JSON.parse(health.text)], [200, { ok: true }])
    // A Host no address can be made of: refused the same way.
    assert.equal((await ask(port, { path: "/", host: "a b" })).status, 421)

    const head = await ask(port, { method: "HEAD", path: "/_singular/status" })
    assert.equal(head.status, 200)
    assert.equal(head.text, "")

    const none = await ask(port, { path: "/nothing-here" })
    assert.equal(none.status, 404)
    assert.deepEqual(JSON.parse(none.text), { error: "not_found", message: "No plugin answers at this address." })
    // The command's own way in needs its key.
    const nokey = await ask(port, { method: "POST", path: "/_singular/call", body: "{}" })
    assert.deepEqual([nokey.status, JSON.parse(nokey.text).error], [403, "not_allowed"])
  } finally {
    await s.close()
    await loader.stop()
    rm(root)
  }
})

test("failures are told: every request has an id; ready means the database answers; the log's levels; an alert posted to SINGULAR_ALERT_URL", async () => {
  const { realLog } = await import("../src/logline.ts")
  const { alertOut } = await import("../src/alert.ts")
  const root = repo({})
  const logs: any[] = []
  const loader = new Loader(root, { mode: "dev", log: realLog((l) => logs.push(JSON.parse(l)), "singular") })
  await loader.start()
  const s = await serve(loader, 4795)
  const port = Number(new URL(s.address).port)
  const posted: any[] = []
  const hook = http.createServer((req, res) => {
    let b = ""
    req.on("data", (c) => (b += c))
    req.on("end", () => (posted.push(JSON.parse(b)), res.end("ok")))
  })
  await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r))
  try {
    const st = await ask(port, { path: "/_singular/status?ticket=temporary" })
    assert.match(String(st.headers["x-request-id"]), /^[0-9a-f]{16}$/)
    const logged = logs.filter((l) => l.requestId === st.headers["x-request-id"])
    assert.equal(logged.length, 1)
    assert.deepEqual([logged[0].level, logged[0].method, logged[0].path, logged[0].status], ["info", "GET", "/_singular/status", 200])
    const ready = await ask(port, { path: "/_singular/ready" })
    assert.deepEqual([ready.status, JSON.parse(ready.text)], [200, { ready: true }])
    assert.equal((await ask(port, { path: "/_singular/ready", host: "health.internal" })).status, 200, "a host's check reaches ready by any name")
    // The database gone: not ready, and a 503 to try again.
    const storage = loader.need<{ ping: () => Promise<void> }>("storage")!
    const was = storage.ping
    storage.ping = async () => {
      throw new Error("Connection terminated unexpectedly")
    }
    const gone = await ask(port, { path: "/_singular/ready" })
    storage.ping = was
    assert.equal(gone.status, 503)
    assert.match(gone.text, /does not answer/)

    await assert.rejects(loader.call("missing.tool", {}, { id: "owner", name: "Owner", role: "Owner" }))
    const failed = logs.find((l) => l.tool === "missing.tool")
    assert.deepEqual([failed.level, failed.actor, failed.code], ["error", "owner", "no_such_tool"])

    assert.equal(await alertOut({ title: "The backup failed", detail: "disk full", source: "hosting" }, {}), false, "nothing is posted without an address")
    assert.equal(await alertOut({ title: "The backup failed", detail: "disk full", source: "hosting" }, { SINGULAR_ALERT_URL: `http://127.0.0.1:${(hook.address() as any).port}/hook`, SINGULAR_PROJECT: "singular-acme" }), true)
    assert.deepEqual([posted[0].name, posted[0].title, posted[0].text], ["singular-acme", "The backup failed", "The backup failed: disk full"])
  } finally {
    hook.close()
    await s.close()
    await loader.stop()
    rm(root)
  }
})

test("plugin routes on the router: longest first, fall-through, 500 on a throw, the body left for the plugin", async () => {
  const seen: string[] = []
  const logs: any[] = []
  const route = (owner: string, prefix: string, handler: Route["value"]["handler"]): Route => ({ owner, value: { prefix, handler } })
  const routes: Route[] = [
    route("site", "/", (_req, res, url) => {
      seen.push(`/ ${url.pathname}`)
      if (url.pathname !== "/root") return false
      res.end("root")
      return true
    }),
    route("short", "/a", (_req, res, url) => {
      seen.push(`/a ${url.pathname}`)
      res.end("short")
      return true
    }),
    // Longer: tried first, and passes when it does not know the address.
    route("long", "/a/b", async (req, res, url) => {
      seen.push(`/a/b ${url.pathname}`)
      if (url.pathname === "/a/b/boom") throw new Error("boom")
      if (url.pathname === "/a/b/away") throw Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED" })
      if (url.pathname === "/a/b/echo" && req.method === "POST") {
        res.end(JSON.stringify(await readBody(req)))
        return true
      }
      if (url.pathname === "/a/b/sent") {
        res.end("sent, though it said false")
        return false
      }
      return false
    }),
    route("slash", "/s/", (_req, res) => {
      seen.push("/s/")
      res.end("slash")
      return true
    }),
  ]
  const app = pluginRouter(routes, (_l, level, fields) => logs.push({ ...fields, level }))
  const server = http.createServer(async (req, res) => {
    if (!(await dispatch(app, req, res))) {
      res.writeHead(404)
      res.end("none")
    }
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const port = (server.address() as any).port
  const go = async (path: string, method = "GET", body?: string) => {
    seen.length = 0
    const r = await ask(port, { path, method, body })
    return { ...r, seen: [...seen] }
  }
  try {
    assert.deepEqual(await go("/a/b/x").then((r) => [r.text, r.seen]), ["short", ["/a/b /a/b/x", "/a /a/b/x"]])
    assert.deepEqual(await go("/a").then((r) => [r.text, r.seen]), ["short", ["/a /a"]])
    assert.deepEqual(await go("/ab").then((r) => [r.text, r.seen]), ["none", ["/ /ab"]], "/ab is not under /a")
    assert.deepEqual(await go("/root").then((r) => [r.text, r.seen]), ["root", ["/ /root"]])
    assert.deepEqual(await go("/s").then((r) => [r.text, r.seen]), ["none", ["/ /s"]], "/s/ takes what is below it, not /s")
    assert.equal((await go("/s/x")).text, "slash")
    assert.equal((await go("/%61")).text, "none", "the path as written, never decoded into another plugin's")
    assert.equal((await go("/a/b/sent")).text, "sent, though it said false")
    const boom = await go("/a/b/boom")
    assert.equal(boom.status, 500)
    assert.match(boom.text, /^Something went wrong here\. It is written down on the computer that runs it, as request [0-9a-f]{16}\.$/)
    assert.equal(logs[0].level, "error")
    assert.equal(logs[0].plugin, "long")
    assert.match(logs[0].requestId, /^[0-9a-f]{16}$/)
    // The database away for a moment (a restart, a blink): a 503 to try again, not a failure.
    const away = await go("/a/b/away")
    assert.equal(away.status, 503)
    assert.equal(away.headers["retry-after"], "5")
    assert.match(away.text, /database is away/)
    const echo = await go("/a/b/echo", "POST", JSON.stringify({ hello: "there" }))
    assert.deepEqual(JSON.parse(echo.text), { hello: "there" })
  } finally {
    server.close()
  }
})

test("where to go after a sign-in is a path on this site only; an origin is checked with its scheme", async () => {
  const { safeNext, sameOrigin } = await import("../src/page.ts")
  for (const ok of ["/", "/settings/you", "/agent/authorize?x=1&y=%2F"]) assert.equal(safeNext(ok, "/home"), ok)
  for (const bad of ["//evil.example", "/\\evil.example", "/\t/evil.example", "/x\u0000y", "https://evil.example", "evil", "/a\\b", undefined, 5]) assert.equal(safeNext(bad, "/home"), "/home", String(bad))
  const req = (origin: string, proto?: string) => ({ headers: { origin, host: "acme.example", ...(proto ? { "x-forwarded-proto": proto } : {}) }, socket: {} }) as any
  process.env.SINGULAR_TRUST_PROXY = "1"
  try {
    assert.equal(sameOrigin(req("https://acme.example", "https")), true)
    assert.equal(sameOrigin(req("http://acme.example", "https")), false, "an http page may not post to the https site")
  } finally {
    delete process.env.SINGULAR_TRUST_PROXY
  }
  assert.equal(sameOrigin(req("https://evil.example")), false)
})

test("a form over its size limit is refused without breaking the stream", async () => {
  const request = Object.assign(Readable.from([Buffer.alloc(FORM_BYTES), Buffer.from("extra")]), {
    headers: { "content-type": "application/x-www-form-urlencoded" },
  }) as http.IncomingMessage
  await assert.rejects(readBody(request), BodyTooLarge)
  assert.equal(request.readableAborted, false)
})
