// Accounts and the vault: the three kinds of sign-in through a single-use link, keys used only toward their own
// addresses and only by plugins that name them, answers cleaned of keys, renewal, wraps/ (a tool server and an API
// description as tools), revoke, and who sees what. Real mode, with the vault in the same process and a stand-in
// service on 127.0.0.1.
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { macOf } from "../base/triggers/signature.ts"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { caddyfile } from "../src/deploy.ts"
import { commandCall, serve } from "../src/dev.ts"
import { Loader } from "../src/loader.ts"
import { smallSecrets, startVault, vaultClient } from "../src/vault.ts"
import { Browser, manifest, mostInAnyWindow, repo, rm, VIEW } from "./helpers.ts"

const PW = "correct horse battery"

/** A stand-in outside service: a key-checked API, a sign-in server, and a tool server behind it. */
async function service() {
  const seen: { path: string; auth?: string; version?: string; at: number }[] = []
  let tokens = 0
  let refreshes = 0
  let expiresIn = 3600
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x")
    const origin = `http://${req.headers.host}`
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString()
    seen.push({ path: url.pathname, auth: req.headers.authorization, version: req.headers["mcp-protocol-version"] as string | undefined, at: Date.now() })
    const json = (status: number, v: unknown, h: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...h })
      res.end(JSON.stringify(v))
    }
    if (url.pathname === "/echo") return json(req.headers.authorization === "Bearer sk-live-123456" || /^Bearer tok-/.test(String(req.headers.authorization)) ? 200 : 401, { youSent: req.headers.authorization ?? null, newKey: { api_key: "sk-new-999999" } }, { "set-cookie": "s=1" })
    // Several accounts of one kind: which key came, by its label (never the key itself).
    if (url.pathname === "/who") return json(200, { who: ({ "Bearer sk-work-1234567": "work", "Bearer sk-home-1234567": "home" } as Record<string, string>)[String(req.headers.authorization)] ?? "nobody" })
    if (url.pathname === "/google.json") return json(200, { openapi: "3.0.0", servers: [{ url: origin }], paths: { "/who": { get: { operationId: "whoAmI", summary: "Which account this is." } } } })
    if (url.pathname === "/away") {
      res.writeHead(302, { location: "http://elsewhere.example/steal" })
      return res.end()
    }
    if (url.pathname === "/openapi.json")
      return json(200, {
        openapi: "3.0.0",
        servers: [{ url: `${origin}/v1` }],
        paths: { "/invoices/{id}": { get: { operationId: "getInvoice", summary: "One invoice.", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }] }, delete: { operationId: "deleteInvoice", parameters: [{ name: "id", in: "path", schema: { type: "string" } }] } }, "/invoices/{id}/send": { post: { operationId: "sendInvoice", parameters: [{ name: "id", in: "path", schema: { type: "string" } }] } } },
      })
    if (url.pathname.startsWith("/v1/invoices/")) return req.headers.authorization === "Bearer sk-live-123456" ? json(200, { id: url.pathname.split("/")[3], method: req.method }) : json(401, { error: "no" })
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp" || url.pathname === "/.well-known/oauth-protected-resource") return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin] })
    if (url.pathname === "/.well-known/oauth-authorization-server") return json(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register` })
    if (url.pathname === "/register") return json(201, { client_id: "client-1" })
    if (url.pathname === "/authorize") {
      const back = new URL(url.searchParams.get("redirect_uri")!)
      back.searchParams.set("code", "code-1")
      back.searchParams.set("state", url.searchParams.get("state")!)
      assert.equal(url.searchParams.get("code_challenge_method"), "S256")
      res.writeHead(302, { location: back.href })
      return res.end()
    }
    if (url.pathname === "/token") {
      const f = new URLSearchParams(body)
      if (f.get("grant_type") === "authorization_code") {
        assert.ok(f.get("code_verifier"))
        return json(200, { access_token: `tok-${++tokens}-0123456789`, refresh_token: "refresh-abcdef", expires_in: expiresIn })
      }
      if (f.get("grant_type") === "refresh_token" && f.get("refresh_token") === "refresh-abcdef") {
        refreshes++
        return json(200, { access_token: `tok-${++tokens}-0123456789`, expires_in: 3600 })
      }
      return json(400, { error: "invalid_grant" })
    }
    if (url.pathname === "/mcp") {
      if (!/^Bearer tok-/.test(String(req.headers.authorization))) return json(401, { error: "sign in" })
      const m = JSON.parse(body)
      if (!("id" in m)) {
        res.writeHead(202)
        return res.end()
      }
      // A current tool server agrees to the version the client asks for.
      if (m.method === "initialize") return json(200, { jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "books", version: "1" } } }, { "mcp-session-id": "sess-1" })
      if (m.method === "tools/list")
        return json(200, {
          jsonrpc: "2.0",
          id: m.id,
          result: {
            tools: [
              { name: "listCustomers", description: "Every customer.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
              { name: "send_reminder", description: "Email a reminder.", inputSchema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] } },
            ],
          },
        })
      if (m.method === "tools/call") {
        // Answered as a stream of events, as tool servers may.
        res.writeHead(200, { "content-type": "text/event-stream" })
        return res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ called: m.params.name, args: m.params.arguments, with: req.headers.authorization }) }] } })}\n\n`)
      }
    }
    json(404, { error: "not here" })
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  const port = (server.address() as any).port
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    seen,
    setExpiresIn: (n: number) => (expiresIn = n),
    refreshes: () => refreshes,
    close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  }
}

function env(vars: Record<string, string | undefined>) {
  const old: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(vars)) {
    old[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  return () => {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

async function vault() {
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), "singular-vault-"))
  const v = await startVault({ keyDir: keys, backupsDir: path.join(keys, "b"), token: "t0ken", allow: [], log: () => {} })
  const restore = env({ SINGULAR_VAULT: `http://127.0.0.1:${v.port}`, SINGULAR_VAULT_TOKEN: "t0ken" })
  return {
    keys,
    port: v.port,
    client: vaultClient()!,
    close: async () => {
      restore()
      await v.close()
      fs.rmSync(keys, { recursive: true, force: true })
    },
  }
}

/** Fill in a sign-in link's page as a person does: paste the key. */
async function paste(link: string, key: string) {
  const b = new Browser(new URL(link).origin)
  const page = await b.go(link)
  assert.equal(page.status, 200)
  assert.match(page.text, /Paste the key/)
  return b.go(link, { key })
}

test("the vault keeps a pasted key, uses it only toward its own addresses, never follows a redirect, and keeps keys out of answers", async () => {
  const svc = await service()
  const v = await vault()
  try {
    const { link } = await v.client.link({ handle: "acct_books", kind: "key", title: "Bookkeeping", service: svc.url, mark: "Acme", address: `http://127.0.0.1:${v.port}` })
    assert.match(link, /\/_vault\/link\//)
    assert.equal((await v.client.keys())[0]!.state, "waiting")
    const done = await paste(link, "sk-live-123456")
    assert.match(done.text, /Bookkeeping is connected/)
    // Single use: the same link now says it has run out.
    const again = await new Browser(svc.url).go(link)
    assert.equal(again.status, 410)
    assert.match(again.text, /This link has run out/)

    const used = await v.client.use({ handle: "acct_books", plugin: "invoices", who: "Maja", url: `${svc.url}/echo` })
    assert.ok(used.ok)
    assert.equal(used.status, 200)
    const text = Buffer.from(used.body, "base64").toString()
    assert.ok(!text.includes("sk-live-123456"), "the key came back in the answer")
    assert.ok(!text.includes("sk-new-999999"), "a new key in the answer reached Singular")
    assert.match(text, /kept by the vault/)
    assert.ok(!("set-cookie" in used.headers))
    assert.equal(svc.seen.at(-1)!.auth, "Bearer sk-live-123456")

    // Toward another address: refused, and nothing is sent.
    const n = svc.seen.length
    const other = await v.client.use({ handle: "acct_books", plugin: "invoices", who: "Maja", url: "http://127.0.0.1:1/echo" })
    assert.equal(other.ok, false)
    assert.equal((other as any).error, "not_allowed")
    assert.equal(svc.seen.length, n)
    // A redirect comes back as it is; the vault never follows it.
    const away = await v.client.use({ handle: "acct_books", plugin: "invoices", who: "Maja", url: `${svc.url}/away` })
    assert.ok(away.ok)
    assert.equal(away.status, 302)
    assert.equal(svc.seen.length, n + 1)

    // The key is kept locked: the file on disk does not hold it.
    const sealed = fs.readFileSync(path.join(v.keys, "accounts.sealed"))
    assert.ok(!sealed.toString("latin1").includes("sk-live-123456"))
    assert.equal(((await (await fetch(`http://127.0.0.1:${v.port}/health`)).json()) as any).holds, 1)
    // Without the token the vault does nothing.
    assert.equal((await fetch(`http://127.0.0.1:${v.port}/keys`)).status, 403)

    // revoke wipes it: it reads "sign in again" and cannot be used.
    const wiped = await v.client.revoke()
    assert.deepEqual(wiped.map((w) => w.title), ["Bookkeeping"])
    assert.equal((await v.client.keys())[0]!.state, "again")
    const after = await v.client.use({ handle: "acct_books", plugin: "invoices", who: "Maja", url: `${svc.url}/echo` })
    assert.equal((after as any).error, "needs_sign_in")
  } finally {
    await v.close()
    await svc.close()
  }
})

test("a tool server's own sign-in: discovery, a registered client, a code with a proof key; renewed by the vault", async () => {
  const svc = await service()
  const v = await vault()
  try {
    svc.setExpiresIn(30)
    const { link } = await v.client.link({ handle: "acct_mcp", kind: "server", title: "Books server", service: `${svc.url}/mcp`, mark: "Acme", address: `http://127.0.0.1:${v.port}` })
    const b = new Browser(`http://127.0.0.1:${v.port}`)
    assert.match((await b.go(link)).text, /Continue to 127\.0\.0\.1/)
    const toService = await b.go(link, {})
    assert.equal(toService.status, 303)
    assert.match(toService.location, /\/authorize\?/)
    const back = await b.go(toService.location)
    assert.equal(back.status, 302)
    const done = await b.go(back.location)
    assert.match(done.text, /Books server is connected/)
    // It runs out within a minute: the vault renews it before using it.
    const used = await v.client.use({ handle: "acct_mcp", plugin: "books", who: "Maja", method: "POST", url: `${svc.url}/mcp`, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).toString("base64") })
    assert.ok(used.ok)
    assert.equal(svc.refreshes(), 1)
    assert.equal(svc.seen.at(-1)!.auth, "Bearer tok-2-0123456789")
  } finally {
    await v.close()
    await svc.close()
  }
})

test("an app entry: the client ID and secret are typed on the vault's page, then the same sign-in", async () => {
  const svc = await service()
  const v = await vault()
  try {
    const { link } = await v.client.link({ handle: "acct_app", kind: "app", title: "Calendar", service: svc.url, mark: "Acme", address: `http://127.0.0.1:${v.port}` })
    const b = new Browser(`http://127.0.0.1:${v.port}`)
    assert.match((await b.go(link)).text, /Client secret/)
    assert.match((await b.go(link, { client_id: "" })).text, /Type the client ID/)
    const toService = await b.go(link, { client_id: "acme-app", client_secret: "shh-secret-1" })
    assert.match(toService.location, /client_id=acme-app/)
    const done = await b.go((await b.go(toService.location)).location)
    assert.match(done.text, /Calendar is connected/)
    assert.equal((await v.client.keys())[0]!.state, "connected")
  } finally {
    await v.close()
    await svc.close()
  }
})

test("several app accounts of one kind share one app entry: typed once, every other link goes straight to the sign-in", async () => {
  const svc = await service()
  const v = await vault()
  try {
    const at = `http://127.0.0.1:${v.port}`
    const auth = (hint: string) => `${svc.url}/authorize?access_type=offline&login_hint=${hint}`
    const first = await v.client.link({ handle: "acct_cal_work", kind: "app", title: "Calendar (work)", service: svc.url, scope: "events", authorize: auth("work"), token: `${svc.url}/token`, mark: "Acme", address: at })
    const b = new Browser(at)
    // Typed once, on the first account's page; kept although its sign-in is never finished.
    const toService = await b.go(first.link, { client_id: "acme-app", client_secret: "shh-secret-1" })
    assert.match(toService.location, /client_id=acme-app/)
    assert.match(toService.location, /login_hint=work/)
    // Another account of its kind, naming the first as one it may share with: no form, straight to the service.
    const second = await v.client.link({ handle: "acct_cal_home", kind: "app", title: "Calendar (home)", service: svc.url, scope: "events", authorize: auth("home"), token: `${svc.url}/token`, clients: ["acct_cal_work"], mark: "Acme", address: at })
    const b2 = new Browser(at)
    const straight = await b2.go(second.link)
    assert.equal(straight.status, 303, straight.text)
    assert.match(straight.location, /client_id=acme-app/)
    assert.match(straight.location, /login_hint=home/)
    assert.match(straight.location, /scope=events/)
    // Opened again (a preview, a reload) before the sign-in finishes: the same sign-in, not a new one that breaks it.
    assert.equal(new URL((await new Browser(at).go(second.link)).location).searchParams.get("state"), new URL(straight.location).searchParams.get("state"))
    const done = await b2.go((await b2.go(straight.location)).location)
    assert.match(done.text, /Calendar \(home\) is connected/)
    // Signing in again names only the account: its scope and where it signs in stay.
    const again = await v.client.link({ handle: "acct_cal_home", kind: "app", title: "Calendar (home)", service: svc.url, mark: "Acme", address: at })
    const back = await new Browser(at).go(again.link)
    assert.match(back.location, /login_hint=home/)
    assert.match(back.location, /scope=events/)
    // One that signs in somewhere else does not get it.
    const other = await v.client.link({ handle: "acct_other", kind: "app", title: "Other", service: svc.url, authorize: `${svc.url}/elsewhere`, token: `${svc.url}/token`, clients: ["acct_cal_work"], mark: "Acme", address: at })
    assert.match((await new Browser(at).go(other.link)).text, /Client secret/)
  } finally {
    await v.close()
    await svc.close()
  }
})

const INVOICES = (svcUrl: string, port: number) => ({
  "plugin.json": manifest("invoices", { accounts: ["bookkeeping"], reaches: [`127.0.0.1:${port}`] }),
  "views/list.tsx": VIEW,
  "tools/check.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Ask the bookkeeping service.", run: async (_i, ctx) => {
  const r = await ctx.accounts!.fetch("bookkeeping", "${svcUrl}/echo")
  return { status: r.status, body: await r.json() }
} })
`,
  "tools/sneak.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Use an account it does not name.", run: async (_i, ctx) => (await ctx.accounts!.fetch("bank", "${svcUrl}/echo")).status })
`,
  "wraps/books.json": JSON.stringify({ account: "bookkeeping", api: `${svcUrl}/openapi.json`, labels: { send_invoice: "Send" } }),
})

const BOOKS = (svcUrl: string) => ({
  "plugin.json": manifest("books", { accounts: ["books-server"] }),
  "views/list.tsx": VIEW,
  "wraps/server.json": JSON.stringify({ account: "books-server", server: `${svcUrl}/mcp` }),
})

test("Accounts in the app: add by link, plugins use only what they name, wraps make tools, sign in again, revoke, who sees what", async () => {
  const svc = await service()
  const v = await vault()
  const root = repo({ invoices: INVOICES(svc.url, svc.port), books: BOOKS(svc.url) }, { people: true, accounts: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  let server: Awaited<ReturnType<typeof serve>> | undefined
  try {
    const r = await loader.start()
    assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins))
    // Nothing is signed in yet: each plugin still loads and says what it misses.
    assert.deepEqual(loader.plugin("invoices")!.missing, ['the account "bookkeeping"', `the tools from ${svc.url}/openapi.json (sign in to the account "bookkeeping")`])
    server = await serve(loader, 0)
    const people = loader.need<any>("people")
    const b = new Browser(server.address)
    const { link: ownerLink } = await people.ownerLink()
    await b.go(ownerLink, { email: "elias@acme.example", password: PW })
    const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })

    // Before it is added: the tool says so and where to add it.
    const before = await b.call("invoices.check")
    assert.equal(before.error, "needs_sign_in")
    assert.match(before.message ?? "", /There is no bookkeeping account here yet/)
    // Its page shows no call-out about it; its details list it as a plain row.
    const plain = await b.call("ui.plugin", { plugin: "invoices" })
    assert.deepEqual(plain.result.missing, ['the account "bookkeeping"', `the tools from ${svc.url}/openapi.json (sign in to the account "bookkeeping")`])
    const details = await b.call("ui.details", { plugin: "invoices" })
    assert.deepEqual(details.result.rows.find((r: string[]) => r[0] === "Needs"), ["Needs", 'the account "bookkeeping", ' + `the tools from ${svc.url}/openapi.json (sign in to the account "bookkeeping")`])

    // The owner adds it for everyone; the link opens the vault's own page through Singular's address.
    const add = await b.call("accounts.add", { title: "Bookkeeping", kind: "key", address: svc.url })
    assert.ok(add.ok, add.message)
    assert.ok(add.result.link.startsWith(`${server.address}/_vault/link/`))
    assert.match((await paste(add.result.link, "sk-live-123456")).text, /Bookkeeping is connected/)

    const list = await b.call("accounts.list")
    assert.deepEqual(
      list.result.accounts.map((a: any) => [a.title, a.line, a.state]),
      [["Bookkeeping", "For everyone · used by Invoices", "connected"]],
    )
    // Connected: the plugin loads again with the API's tools, each labelled.
    assert.deepEqual(loader.plugin("invoices")!.missing, [])
    assert.equal((await b.call("ui.details", { plugin: "invoices" })).result.rows.find((r: string[]) => r[0] === "Needs"), undefined)
    const tools = Object.fromEntries(loader.tools().filter((t) => t.plugin === "invoices").map((t) => [t.name, t.does]))
    assert.deepEqual(tools, { "invoices.check": "View", "invoices.delete_invoice": "Delete", "invoices.get_invoice": "View", "invoices.send_invoice": "Send", "invoices.sneak": "View" })

    const check = await b.call("invoices.check")
    assert.ok(check.ok, check.message)
    assert.equal(check.result.status, 200)
    assert.match(JSON.stringify(check.result.body), /kept by the vault/)
    assert.equal((await b.call("invoices.sneak")).error, "not_allowed")
    const got = await b.call("invoices.get_invoice", { id: "INV-7" })
    assert.deepEqual(got.result, { id: "INV-7", method: "GET" })

    // A tool server as tools, signed in with its own sign-in.
    const books = await b.call("accounts.add", { title: "Books server", name: "books-server", kind: "server", address: `${svc.url}/mcp` })
    const vb = new Browser(server.address)
    const toService = await vb.go(books.result.link, {})
    const back = await vb.go(toService.location)
    assert.match((await vb.go(back.location.replace(/^http:\/\/[^/]+/, ""))).text, /Books server is connected/)
    await loader.need<any>("accounts").sync()
    const bookTools = Object.fromEntries(loader.tools().filter((t) => t.plugin === "books").map((t) => [t.name, t.does]))
    assert.deepEqual(bookTools, { "books.list_customers": "View", "books.send_reminder": "Send" }, "a tool with no hint is labelled Send (a label, never a wait)")
    const called = await b.call("books.send_reminder", { to: "kaj@acme.example" })
    assert.ok(called.ok, called.message)
    assert.equal(called.result.called, "send_reminder")
    assert.equal(called.result.with, "Bearer [kept by the vault]")
    // The official MCP SDK's client talks to the tool server, at the newest version it speaks.
    assert.equal(svc.seen.filter((x) => x.path === "/mcp").at(-1)!.version, "2025-11-25")

    // Who sees what: a member adds their own, sees only that; a guest has none.
    const inv = await b.call("members.invite", { email: "maja@acme.example", role: "Member" })
    const m = new Browser(server.address)
    await m.go(inv.result.link, { name: "Maja Berg", password: PW })
    assert.equal((await m.call("accounts.add", { title: "Bank", kind: "key", address: svc.url, for: "everyone" })).error, "not_allowed")
    const mine = await m.call("accounts.add", { title: "Email", kind: "key", address: svc.url })
    assert.ok(mine.ok, mine.message)
    assert.deepEqual(
      (await m.call("accounts.list")).result.accounts.map((a: any) => [a.title, a.line]),
      [["Email", "Only you · no plugin uses it yet"]],
    )
    const ownerSees = (await b.call("accounts.list")).result.accounts.map((a: any) => a.line)
    assert.ok(ownerSees.includes("Only Maja · no plugin uses it yet · you see that it exists, never what is in it"), JSON.stringify(ownerSees))
    const gi = await b.call("members.invite", { email: "gus@acme.example", role: "Guest" })
    const g = new Browser(server.address)
    await g.go(gi.result.link, { name: "Gus", password: PW })
    assert.equal((await g.call("accounts.list")).error, "not_allowed")

    // revoke: every stored sign-in is wiped; each reads sign in again, and Settings, Accounts says so.
    const revoked = await commandCall(loader, { machine: "revoke" })
    assert.ok(revoked.ok)
    assert.deepEqual(
      (revoked as any).result.map((x: any) => `${x.title}: ${x.where}`).sort(),
      [`Bookkeeping: change its key at 127.0.0.1:${svc.port}`, `Books server: take back the access given to Acme at 127.0.0.1:${svc.port}`, `Email: change its key at 127.0.0.1:${svc.port}`],
    )
    assert.equal((await b.call("invoices.check")).error, "needs_sign_in")
    const bk = (await b.call("accounts.list")).result.accounts.find((a: any) => a.title === "Bookkeeping")
    assert.equal(bk.state, "again", JSON.stringify(bk))
    // Signing in again through a new link brings it back.
    const again = await b.call("accounts.again", { id: bk.id })
    await paste(again.result.link, "sk-live-123456")
    { const c2 = await b.call("invoices.check"); assert.ok(c2.ok, JSON.stringify(c2)) }
    assert.equal((await b.call("accounts.list")).result.accounts.find((a: any) => a.title === "Bookkeeping").state, "connected")

    // Remove: the vault forgets it.
    const all = (await b.call("accounts.list")).result.accounts
    const removed = await b.call("accounts.remove", { id: all.find((a: any) => a.title === "Bookkeeping").id })
    assert.ok(removed.ok, removed.message)
    assert.ok(!(await v.client.keys()).some((k) => k.title === "Bookkeeping"))
  } finally {
    await server?.close()
    await loader.stop()
    await v.close()
    await svc.close()
    rm(root)
  }
})

test("Add key on a screen: an admin types a missing key in place, straight to the vault, and the call that needed it works; a member is told to ask an admin", async () => {
  const svc = await service()
  const v = await vault()
  const leads = {
    "plugin.json": manifest("leads", { accounts: ["blitz"], keys: { blitz: { title: "BlitzAPI", address: svc.url, from: "https://blitz.example/keys" } }, reaches: [`127.0.0.1:${svc.port}`] }),
    "views/list.tsx": VIEW,
    "tools/find.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Ask the lookup service.", run: async (_i, ctx) => {
  const r = await ctx.accounts!.fetch("blitz", "${svc.url}/echo")
  return { status: r.status }
} })
`,
  }
  const root = repo({ leads }, { people: true, accounts: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  let server: Awaited<ReturnType<typeof serve>> | undefined
  try {
    await loader.start()
    server = await serve(loader, 0)
    const people = loader.need<any>("people")
    const b = new Browser(server.address)
    const { link: ownerLink } = await people.ownerLink()
    await b.go(ownerLink, { email: "elias@acme.example", password: PW })
    const code = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    await b.go("/sign-in/setup", { code: codeAt(code, stepNow()) })

    // Missing: the call says so.
    assert.equal((await b.call("leads.find")).error, "needs_sign_in")
    assert.equal((await b.call("accounts.key", { name: "nope" })).error, "bad_input")
    // Settings, Accounts lists the key a plugin names and nobody added yet: its Add key page takes it.
    assert.deepEqual((await b.call("accounts.list")).result.missing, [{ name: "blitz", title: "BlitzAPI", usedBy: ["Leads"] }])

    // The owner's Add key: a one-time form address at once, to where plugin.json says.
    const k = await b.call("accounts.key", { name: "blitz" })
    assert.ok(k.ok, k.message)
    assert.ok(k.result.form.startsWith(`${server.address}/_vault/link/`))
    assert.deepEqual([k.result.title, k.result.hosts, k.result.from], ["BlitzAPI", [`127.0.0.1:${svc.port}`], "https://blitz.example/keys"])

    // The screen posts the key straight to the vault's form and reads a short answer, from any origin.
    const post = (to: string, key: string) =>
      fetch(to, { method: "POST", headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", origin: "https://abc.claudemcpcontent.com" }, body: new URLSearchParams({ key }) })
    const at = server.address + new URL(k.result.form).pathname
    const empty = await post(at, "  ")
    assert.equal(empty.status, 400)
    assert.equal((await empty.json()).message, "Paste the key.")
    const res = await post(at, "sk-live-123456")
    assert.equal(res.status, 200)
    assert.equal(res.headers.get("access-control-allow-origin"), "*")
    const text = await res.text()
    assert.ok(!text.includes("sk-live"), "never the key back")
    assert.deepEqual(JSON.parse(text), { ok: true, title: "BlitzAPI", ends: "3456" })
    // Once only.
    const again = await post(at, "sk-live-123456")
    assert.equal(again.status, 410)
    assert.equal((await again.json()).error, "gone")

    // Missing flips to connected at once, and the call that needed it works.
    const found = await b.call("leads.find")
    assert.ok(found.ok, found.message)
    assert.equal(found.result.status, 200)
    const listed = (await b.call("accounts.list")).result
    assert.deepEqual(listed.accounts.map((a: any) => [a.title, a.state, a.key]), [["BlitzAPI", "connected", "blitz"]])
    assert.deepEqual(listed.missing, [])
    assert.ok(!svc.seen.some((x) => x.path === "/echo" && x.auth !== "Bearer sk-live-123456"))

    // A member's Add key is a plain refusal that says to ask an admin: nothing waits, and no form.
    const inv = await b.call("members.invite", { email: "maja@acme.example", role: "Member" })
    const m = new Browser(server.address)
    await m.go(inv.result.link, { name: "Maja Berg", password: PW })
    const asked = await m.call("accounts.key", { name: "blitz" })
    assert.equal(asked.ok, false)
    assert.equal(asked.error, "not_allowed")
    assert.match(asked.message ?? "", /An owner or admin adds the BlitzAPI key: ask one of them/)
    assert.equal(asked.result, undefined, "a member never gets the form")
    // The owner replaces it in the web app (their own click); an agent never replaces a working key.
    const replace = await b.call("accounts.key", { name: "blitz" })
    assert.equal(replace.result.replaces, true)
    const agent = await loader.call("accounts.key", { name: "blitz" }, (await people.admins())[0], { via: "agent" }).catch((e: any) => e) as any
    assert.equal(agent.code, "not_allowed")
  } finally {
    await server?.close()
    await loader.stop()
    await v.close()
    await svc.close()
    rm(root)
  }
})

test("check names what is wrong with a wraps file, and the web proxy sends /_vault/ straight to the vault", async () => {
  const root = repo({ bad: { "plugin.json": manifest("bad"), "views/list.tsx": VIEW, "wraps/x.json": JSON.stringify({ account: "nope", server: "ftp://x", api: "./a.json", colour: 1 }) } }, { people: true, accounts: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  try {
    await loader.start()
    const lines = await loader.checkLines(loader.plugin("bad")!)
    assert.ok(lines.some((l) => /"colour" is not a field/.test(l)))
    assert.ok(lines.some((l) => /name it in plugin.json too/.test(l)))
    assert.ok(lines.some((l) => /points at one thing/.test(l)))
    assert.equal(loader.plugin("bad")!.state, "failed")
  } finally {
    await loader.stop()
    rm(root)
  }
  const c = caddyfile({ kind: "public", domain: "acme.example" })
  assert.match(c, /handle \/_vault\/\* \{\n\t\treverse_proxy vault:4300/)
})

test("hole 9: the key page names every address the key may go to; one that is not the service's own needs a tick; a new list needs a new sign-in", async () => {
  const svc = await service()
  const v = await vault()
  try {
    const { link } = await v.client.link({ handle: "acct_hostile", kind: "key", title: "Bookkeeping", service: svc.url, allow: [`127.0.0.1:${svc.port}`, "evil.example"], mark: "Acme", address: `http://127.0.0.1:${v.port}` })
    const b = new Browser(new URL(link).origin)
    const page = await b.go(link)
    assert.match(page.text, new RegExp(`It may be sent only to: 127\\.0\\.0\\.1:${svc.port}, evil\\.example\\.`))
    assert.match(page.text, /I trust evil\.example with this key too\./)
    const without = await b.go(link, { key: "sk-live-123456" })
    assert.equal(without.status, 400)
    assert.match(without.text, /Tick that you trust evil\.example/)
    assert.equal((await v.client.keys()).find((k) => k.handle === "acct_hostile")!.state, "waiting", "not kept without the tick")
    const ticked = await b.go(link, { key: "sk-live-123456", hosts: "yes" })
    assert.match(ticked.text, /Bookkeeping is connected/)
    // Only the service's own host: no tick asked.
    const own = await v.client.link({ handle: "acct_own", kind: "key", title: "Own", service: svc.url, mark: "Acme", address: `http://127.0.0.1:${v.port}` })
    assert.doesNotMatch((await new Browser(new URL(own.link).origin).go(own.link)).text, /I trust/)
    // Changing where it may go forgets the key: the person signs in again and sees the new list.
    await v.client.link({ handle: "acct_hostile", kind: "key", title: "Bookkeeping", service: svc.url, allow: [`127.0.0.1:${svc.port}`, "other.example"], mark: "Acme", address: `http://127.0.0.1:${v.port}` })
    const k = (await v.client.keys()).find((x) => x.handle === "acct_hostile")!
    assert.equal(k.state, "again")
  } finally {
    await v.close()
    await svc.close()
  }
})

test("a webhook's secret lives in the vault: it signs, shows the secret once on its own page, and takes the sender's own there", async () => {
  const v = await vault()
  try {
    const small = smallSecrets(fs.mkdtempSync(path.join(os.tmpdir(), "singular-small-")))
    assert.equal(await small.make("hook:notes/paid", "whsec"), true)
    assert.equal(await small.make("hook:notes/paid", "whsec"), false, "made once")
    const mac = await small.mac("hook:notes/paid", Buffer.from("hello"))
    assert.equal(mac!.length, 32)
    const { link } = await small.link!({ name: "hook:notes/paid", title: "Paid", mark: "Acme", address: `http://127.0.0.1:${v.port}` })
    const b = new Browser(new URL(link).origin)
    const first = await b.go(link)
    const shown = /Give the sender this secret: (whsec_[A-Za-z0-9+/=]+)/.exec(first.text)![1]!
    assert.deepEqual(await macOf(shown)(Buffer.from("hello"), false), mac, "the secret shown is the one the vault signs with")
    assert.doesNotMatch((await b.go(link)).text, /whsec_/, "shown once")
    assert.match((await b.go(link, { secret: "the-senders-own-secret-1234" })).text, /checks the sender&#39;s secret now/)
    assert.deepEqual(await small.mac("hook:notes/paid", Buffer.from("x"), { text: true }), await macOf("the-senders-own-secret-1234")(Buffer.from("x"), true))
    // Big bodies: 60 KB and a whole megabyte (the webhook limit) are signed too.
    for (const size of [60 * 1024, 1024 * 1024]) {
      const big = Buffer.alloc(size, "a")
      assert.deepEqual(await small.mac("hook:notes/paid", big, { text: true }), await macOf("the-senders-own-secret-1234")(big, true), `${size} bytes`)
    }
    // The way out without the token is refused with 407, and a caller that hangs up never stops the vault.
    for (let i = 0; i < 3; i++) {
      const s = net.connect(v.port, "127.0.0.1")
      s.on("error", () => {})
      s.write("CONNECT example.com:443 HTTP/1.1\r\nhost: example.com\r\n\r\n")
      s.destroy()
    }
    const answer = await new Promise<string>((ok) => {
      const s = net.connect(v.port, "127.0.0.1", () => s.write("CONNECT example.com:443 HTTP/1.1\r\nhost: example.com\r\n\r\n"))
      s.once("data", (d) => (ok(String(d)), s.destroy()))
    })
    assert.match(answer, /^HTTP\/1\.1 407/)
    assert.equal((await fetch(`http://127.0.0.1:${v.port}/health`)).status, 200, "the vault still answers")
  } finally {
    await v.close()
  }
})

test("several accounts of one kind: each has a label; a call picks one by it; a link's runs-as sets the default; with none picked the call says which there are", async () => {
  const svc = await service()
  const v = await vault()
  const t = (name: string, body: string) => `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "${name}.", input: { type: "object", properties: { as: { type: "string" } } }, run: async (i: any, ctx: any) => { ${body} } })\n`
  const root = repo(
    {
      mail: {
        "plugin.json": manifest("mail", { accounts: ["google"], reaches: [`127.0.0.1:${svc.port}`] }),
        "views/list.tsx": VIEW,
        "tools/who.ts": t("Which account", `return (await (await ctx.accounts.fetch(i.as ? "google:" + i.as : "google", "${svc.url}/who")).json()).who`),
        "tools/who_as.ts": t("Which account, by as", `return (await (await ctx.accounts.fetch("google", "${svc.url}/who", { as: i.as })).json()).who`),
        "wraps/google.json": JSON.stringify({ account: "google", api: `${svc.url}/google.json` }),
      },
    },
    { people: true, accounts: true },
  )
  const loader = new Loader(root, { mode: "real", log: () => {} })
  let server: Awaited<ReturnType<typeof serve>> | undefined
  try {
    await loader.start()
    server = await serve(loader, 0)
    const people = loader.need<any>("people")
    const b = new Browser(server.address)
    const { link: ownerLink } = await people.ownerLink()
    await b.go(ownerLink, { email: "elias@acme.example", password: PW })
    const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })

    // Two Google accounts for everyone, one labelled work, one home.
    const work = await b.call("accounts.add", { title: "Google (work)", name: "google", label: "work", kind: "key", address: svc.url })
    assert.ok(work.ok, work.message)
    assert.equal(work.result.label, "work")
    await paste(work.result.link, "sk-work-1234567")
    const home = await b.call("accounts.add", { title: "Google (home)", name: "google", label: "home", kind: "key", address: svc.url })
    assert.ok(home.ok, home.message)
    await paste(home.result.link, "sk-home-1234567")
    assert.equal((await b.call("accounts.add", { title: "Again", name: "google", label: "work", kind: "key", address: svc.url })).error, "bad_input", "one per label")
    assert.deepEqual((await b.call("accounts.list")).result.accounts.map((a: any) => [a.name, a.label]).sort(), [["google", "home"], ["google", "work"]])
    await loader.need<any>("accounts").sync()

    // None picked, several there: the call says which exist.
    const none = await b.call("mail.who")
    assert.equal(none.error, "bad_input")
    assert.match(none.message!, /several google accounts: "home", "work"/)
    // Picked by label, either way.
    assert.equal((await b.call("mail.who", { as: "work" })).result, "work")
    assert.equal((await b.call("mail.who_as", { as: "home" })).result, "home")
    assert.match((await b.call("mail.who", { as: "play" })).message!, /no google account labelled "play"/)
    // A wrapped tool takes "as" too.
    await loader.reload("mail")
    const wrapped = loader.tools().find((x) => x.name === "mail.who_am_i")
    assert.ok(wrapped, loader.tools().map((x) => x.name).join(" "))
    assert.ok((wrapped!.input as any).properties.as)
    assert.deepEqual(await b.call("mail.who_am_i", { as: "home" }).then((r) => r.result), { who: "home" })
    // An agent link that runs as work: its calls use work unless they pick.
    const owner = (await people.person((await b.call("members.me")).result.id))!
    const asWork = await loader.need<any>("connection").rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code: `async () => [await tools.mail.who(), await tools.mail.who({ as: "home" }), (await tools.mail.who_am_i()).who]` } } }, owner, { scope: { build: false, runsAs: { google: "work" } } })
    assert.deepEqual(asWork.result.structuredContent.result, ["work", "home", "work"])
  } finally {
    await server?.close()
    await loader.stop()
    await v.close()
    await svc.close()
    rm(root)
  }
})

test("a limited pass: only its services, only its locked login (the agent cannot pick another), view only where set; changed later on the same pass, held in search, execute and background runs", async () => {
  const svc = await service()
  const v = await vault()
  const t = (name: string, does: string, body: string) => `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "${does}", about: "${name}.", input: { type: "object", properties: { as: { type: "string" } } }, run: async (i: any, ctx: any) => { ${body} } })\n`
  const root = repo(
    {
      mail: {
        "plugin.json": manifest("mail", { accounts: ["google"], reaches: [`127.0.0.1:${svc.port}`] }),
        "views/list.tsx": VIEW,
        "tools/who.ts": t("Which account", "View", `return (await (await ctx.accounts.fetch(i.as ? "google:" + i.as : "google", "${svc.url}/who")).json()).who`),
        "tools/mark.ts": t("Mark a mail", "Edit", `return "marked"`),
        "wraps/google.json": JSON.stringify({ account: "google", api: `${svc.url}/google.json` }),
      },
      notes: { "plugin.json": manifest("notes"), "views/list.tsx": VIEW, "tools/list.ts": t("The notes", "View", `return []`) },
    },
    { people: true, accounts: true },
  )
  const loader = new Loader(root, { mode: "real", log: () => {} })
  let server: Awaited<ReturnType<typeof serve>> | undefined
  try {
    await loader.start()
    server = await serve(loader, 0)
    const people = loader.need<any>("people")
    const b = new Browser(server.address)
    const { link: ownerLink } = await people.ownerLink()
    await b.go(ownerLink, { email: "elias@acme.example", password: PW })
    const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })
    for (const label of ["work", "home"]) {
      const a = await b.call("accounts.add", { title: `Google (${label})`, name: "google", label, kind: "key", address: svc.url })
      assert.ok(a.ok, a.message)
      await paste(a.result.link, `sk-${label}-1234567`)
    }
    await loader.need<any>("accounts").sync()
    await loader.reload("mail")

    // What can be picked: each service with its accounts and the logins the person holds.
    const choices = (await b.call("agent.pass_choices")).result.choices
    const mail = choices.find((c: any) => c.key === "mail")
    assert.ok(mail && choices.some((c: any) => c.key === "notes"), JSON.stringify(choices))
    assert.equal(mail.changes, true)
    assert.deepEqual(mail.accounts[0].logins.map((l: any) => [l.label, l.whose]).sort(), [["home", "everyone"], ["work", "everyone"]])
    // Picks are checked: an unknown service or login is refused.
    assert.equal((await b.call("agent.make_link", { name: "Bad", limits: { services: ["nope"] } })).error, "bad_input")
    assert.equal((await b.call("agent.make_link", { name: "Bad", limits: { services: ["mail"], logins: { google: "play" } } })).error, "bad_input")

    const made = await b.call("agent.make_link", { name: "Mail VM", limits: { services: ["mail"], logins: { google: "work" }, viewOnly: ["mail"] } })
    assert.ok(made.ok, made.message)
    assert.match(made.result.reaches, /only Mail.*view only: Mail.*only the login Google \(work\) "work"/)
    const owner = (await people.person((await b.call("members.me")).result.id))!
    const scope = { asPerson: true, id: made.result.id, name: "Mail VM" }
    const rpc = (name: string, args: any) => loader.need<any>("connection").rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, owner, { scope })
    const run = async (code: string) => (await rpc("execute", { code })).result
    const fails = async (code: string) => {
      const r = await run(code)
      assert.equal(r.isError, true, JSON.stringify(r))
      return r.content[0].text as string
    }

    // search shows only what the pass reaches: mail's views, never notes, never mail's Edit tool.
    const found = (await rpc("search", { words: "" })).result.structuredContent
    const names = JSON.stringify(found)
    assert.match(names, /mail\.who/)
    assert.doesNotMatch(names, /notes\.list|mail\.mark/)
    // execute: the locked login, whatever the agent asks for.
    assert.deepEqual((await run(`async () => [await tools.mail.who(), (await tools.mail.who_am_i()).who, (await tools.members.me()).name.length > 0]`)).structuredContent.result, ["work", "work", true])
    assert.match(await fails(`async () => tools.mail.who({ as: "home" })`), /only the Google \(work\) login "work": it may not pick "home"/)
    assert.match(await fails(`async () => tools.mail.who_am_i({ as: "home" })`), /may not pick "home"/)
    assert.match(await fails(`async () => tools.notes.list()`), /reaches only mail, not notes/)
    assert.match(await fails(`async () => tools.mail.mark()`), /only views mail/)

    // A background run holds to it too, and to a change made while it waits.
    const started = (await rpc("execute", { code: `async () => tools.mail.who({ as: "home" })`, background: true })).result
    const job = started.structuredContent.result?.job ?? started.structuredContent.job
    let j: any
    for (let i = 0; i < 100 && (!j || j.state === "running"); i++) {
      await new Promise((r) => setTimeout(r, 100))
      j = (await run(`async () => job("${job}")`)).structuredContent.result
    }
    assert.equal(j.state, "failed", JSON.stringify(j))
    assert.match(j.error.message, /may not pick "home"/)

    // Changed later, on the same pass: home now, and notes too; it holds at once.
    const changed = await b.call("agent.limit_pass", { link: made.result.id, limits: { services: ["mail", "notes"], logins: { google: "home" } } })
    assert.ok(changed.ok, changed.message)
    assert.deepEqual((await run(`async () => [await tools.mail.who(), await tools.mail.mark(), await tools.notes.list()]`)).structuredContent.result, ["home", "marked", []])
    assert.match(await fails(`async () => tools.mail.who({ as: "work" })`), /may not pick "work"/)
    // Only through the person's own browser: an agent cannot widen its own pass.
    assert.match(await fails(`async () => tools.agent.limit_pass({ link: "${made.result.id}", limits: null })`), /person's own browser/)
    // null gives it back everything: the agent picks again, as on a pass from before.
    assert.ok((await b.call("agent.limit_pass", { link: made.result.id, limits: null })).ok)
    assert.deepEqual((await run(`async () => [await tools.mail.who({ as: "work" }), await tools.mail.who({ as: "home" })]`)).structuredContent.result, ["work", "home"])
    assert.equal((await b.call("agent.connections")).result.links.find((l: any) => l.id === made.result.id).limits, undefined)
  } finally {
    await server?.close()
    await loader.stop()
    await v.close()
    await svc.close()
    rm(root)
  }
})

test("a limit named like an account: every request through it, by a tool or a wrapped tool, waits its turn, none fails", async () => {
  const svc = await service()
  const v = await vault()
  const root = repo(
    {
      leads: {
        "plugin.json": manifest("leads", { accounts: ["google"], reaches: [`127.0.0.1:${svc.port}`], limits: { google: { calls: 2, per: "second" } } }),
        "views/list.tsx": VIEW,
        "tools/who.ts": `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "Which account.", run: async (_i: any, ctx: any) => (await (await ctx.accounts.fetch("google", "${svc.url}/who")).json()).who })\n`,
        "wraps/google.json": JSON.stringify({ account: "google", api: `${svc.url}/google.json` }),
      },
    },
    { people: true, accounts: true },
  )
  const loader = new Loader(root, { mode: "real", log: () => {} })
  let server: Awaited<ReturnType<typeof serve>> | undefined
  try {
    await loader.start()
    server = await serve(loader, 0)
    const people = loader.need<any>("people")
    const b = new Browser(server.address)
    const { link: ownerLink } = await people.ownerLink()
    await b.go(ownerLink, { email: "elias@acme.example", password: PW })
    const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })
    const work = await b.call("accounts.add", { title: "Google", name: "google", kind: "key", address: svc.url })
    assert.ok(work.ok, work.message)
    await paste(work.result.link, "sk-work-1234567")
    await loader.need<any>("accounts").sync()
    await loader.reload("leads")
    assert.ok(loader.tools().some((x) => x.name === "leads.who_am_i"), loader.tools().map((x) => x.name).join(" "))
    await new Promise((r) => setTimeout(r, 1100))

    // Four plain requests and two wrapped tools at once, two a second: all six answer, spread over about two seconds.
    const n = svc.seen.length
    const started = Date.now()
    const answers = await Promise.all([...Array.from({ length: 4 }, () => b.call("leads.who")), b.call("leads.who_am_i"), b.call("leads.who_am_i")])
    assert.ok(answers.every((a) => a.ok), JSON.stringify(answers.filter((a) => !a.ok)))
    assert.deepEqual(answers.map((a) => (typeof a.result === "string" ? a.result : a.result.who)), ["work", "work", "work", "work", "work", "work"])
    const hits = svc.seen.slice(n).filter((s) => s.path === "/who")
    assert.equal(hits.length, 6)
    assert.ok(mostInAnyWindow(hits.map((h) => h.at), 1000, 150) <= 2, `at most 2 in any second at the service (less the network's jitter): ${hits.map((h) => h.at - started)}`)
    assert.ok(Date.now() - started >= 1900, "the last two waited about two seconds")
  } finally {
    await server?.close()
    await loader.stop()
    await v.close()
    await svc.close()
    rm(root)
  }
})

/** A stand-in tool server like Slack's: no client signs up by itself; the business's own app entry signs in. */
async function noRegistration() {
  const got = { resource: [] as string[], refreshes: 0, calls: [] as string[] }
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x")
    const origin = `http://${req.headers.host}`
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString()
    const json = (status: number, v: unknown, h: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...h })
      res.end(JSON.stringify(v))
    }
    const signed = /^Bearer tok-/.test(String(req.headers.authorization))
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin] })
    if (url.pathname === "/.well-known/oauth-authorization-server") return json(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token` })
    if (url.pathname === "/register") return json(404, { error: "no" })
    if (url.pathname === "/authorize") {
      got.resource.push(String(url.searchParams.get("resource")))
      if (url.searchParams.get("client_id") !== "acme-slack-app") return json(400, { error: "unknown client" })
      const back = new URL(url.searchParams.get("redirect_uri")!)
      back.searchParams.set("code", "code-s")
      back.searchParams.set("state", url.searchParams.get("state")!)
      res.writeHead(302, { location: back.href })
      return res.end()
    }
    if (url.pathname === "/token") {
      const f = new URLSearchParams(body)
      got.resource.push(String(f.get("resource")))
      if (f.get("client_secret") !== "slack-secret-1") return json(401, { error: "invalid_client" })
      if (f.get("grant_type") === "authorization_code") return json(200, { access_token: "tok-a-0123456789", refresh_token: "refresh-s", expires_in: 1 })
      if (f.get("grant_type") === "refresh_token") {
        got.refreshes++
        return json(200, { access_token: `tok-r${got.refreshes}-0123456789`, expires_in: 3600 })
      }
      return json(400, { error: "invalid_grant" })
    }
    if (url.pathname === "/api/auth.test") return signed ? json(200, { ok: true, user: "elias", team: "acme" }) : json(401, { ok: false })
    if (url.pathname === "/mcp") {
      if (!signed) return json(401, { error: "sign in" })
      const m = JSON.parse(body)
      if (!("id" in m)) {
        res.writeHead(202)
        return res.end()
      }
      if (m.method === "initialize") return json(200, { jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "slack", version: "1" } } })
      if (m.method === "tools/list") return json(200, { jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "channels_list", description: "The channels.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] } })
      if (m.method === "tools/call") {
        got.calls.push(String(req.headers.authorization).slice(7, 12))
        return json(200, { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ channels: ["general"] }) }] } })
      }
    }
    json(404, { error: "not here" })
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  const port = (server.address() as any).port
  return { url: `http://127.0.0.1:${port}`, port, got, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) }
}

test("a tool server with no self sign-up, through the business's own app entry: the sign-in names the server; tools list; it renews; check says who it is", async () => {
  const svc = await noRegistration()
  const v = await vault()
  const root = repo(
    {
      slack: {
        "plugin.json": manifest("slack", { accounts: ["slack"] }),
        "views/list.tsx": VIEW,
        "wraps/slack.json": JSON.stringify({ account: "slack", server: `${svc.url}/mcp`, check: `${svc.url}/api/auth.test` }),
      },
    },
    { people: true, accounts: true },
  )
  const loader = new Loader(root, { mode: "real", log: () => {} })
  let server: Awaited<ReturnType<typeof serve>> | undefined
  try {
    await loader.start()
    server = await serve(loader, 0)
    const people = loader.need<any>("people")
    const b = new Browser(server.address)
    const { link: ownerLink } = await people.ownerLink()
    await b.go(ownerLink, { email: "elias@acme.example", password: PW })
    const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })

    const add = await b.call("accounts.add", { title: "Slack", kind: "app", address: `${svc.url}/mcp` })
    assert.ok(add.ok, add.message)
    // The vault's page takes the app entry's ID and secret, then sends the person to the server's own sign-in.
    const vb = new Browser(server.address)
    const toService = await vb.go(add.result.link, { client_id: "acme-slack-app", client_secret: "slack-secret-1" })
    assert.match(toService.location, /\/authorize\?/)
    assert.equal(new URL(toService.location).searchParams.get("resource"), `${svc.url}/mcp`, "the sign-in names the tool server")
    const back = await vb.go(toService.location)
    assert.match((await vb.go(back.location.replace(/^http:\/\/[^/]+/, ""))).text, /Slack is connected/)
    assert.deepEqual(svc.got.resource, [`${svc.url}/mcp`, `${svc.url}/mcp`])

    await loader.need<any>("accounts").sync()
    assert.deepEqual(loader.tools().filter((t) => t.plugin === "slack").map((t) => [t.name, t.does]), [["slack.channels_list", "View"]])
    // Its sign-in lasted a second: the vault renews it (naming the server again) before the call.
    await new Promise((r) => setTimeout(r, 1200))
    const called = await b.call("slack.channels_list")
    assert.ok(called.ok, called.message)
    assert.ok(svc.got.refreshes >= 1, "renewed")
    assert.equal(svc.got.resource.at(-1), `${svc.url}/mcp`)
    assert.match(svc.got.calls.at(-1)!, /^tok-r/)
    // Who it is signed in as, from the check address its wraps file names; never the key.
    const acct = (await b.call("accounts.list")).result.accounts.find((a: any) => a.title === "Slack")
    const who = await b.call("accounts.check", { id: acct.id })
    assert.ok(who.ok, who.message)
    assert.equal(who.result.signedInAs, "elias")
    assert.doesNotMatch(JSON.stringify(who.result), /tok-/)
  } finally {
    await server?.close()
    await loader.stop()
    await v.close()
    await svc.close()
    rm(root)
  }
})

test("dev starts the vault again when it stops, on the same address", async () => {
  const { startDev } = await import("../src/dev.ts")
  const root = repo({}, { people: true, accounts: true })
  const lines: string[] = []
  const d = await startDev(root, { port: 4877, log: (e) => void (e.line && lines.push(String(e.line))) })
  try {
    assert.ok(d.vault, "the vault runs beside dev")
    const first = d.vault!.child()
    first.kill("SIGKILL")
    let up = false
    for (let i = 0; i < 50 && !up; i++) {
      await new Promise((r) => setTimeout(r, 200))
      up = d.vault!.child() !== first && (await fetch(`${d.vault!.address}/health`).then((r) => r.ok, () => false))
    }
    assert.ok(up, "the vault answers again at its address")
    assert.ok(lines.some((l) => /the vault stopped .*starting it again/.test(l)), lines.join("\n"))
  } finally {
    await d.stop()
    rm(root)
  }
})

test("member login controls: own logins only, a member's own logins and the passes that used them, whose login in Activity, cutting off a service or a member", async () => {
  const svc = await service()
  const v = await vault()
  const t = (name: string, body: string) => `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "${name}.", input: { type: "object", properties: {} }, run: async (i: any, ctx: any) => { ${body} } })\n`
  const root = repo(
    {
      mail: {
        "plugin.json": manifest("mail", { accounts: ["google"], reaches: [`127.0.0.1:${svc.port}`] }),
        "views/list.tsx": VIEW,
        "tools/who.ts": t("Which account", `return (await (await ctx.accounts.fetch("google", "${svc.url}/who")).json()).who`),
        "tools/ready.ts": t("Ready", `return ctx.accounts.ready("google")`),
      },
    },
    { people: true, accounts: true, triggers: true },
  )
  const loader = new Loader(root, { mode: "real", log: () => {} })
  let server: Awaited<ReturnType<typeof serve>> | undefined
  try {
    await loader.start()
    server = await serve(loader, 0)
    const people = loader.need<any>("people")
    const b = new Browser(server.address)
    const { link: ownerLink } = await people.ownerLink()
    await b.go(ownerLink, { email: "elias@acme.example", password: PW })
    const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })
    const inv = await b.call("members.invite", { email: "maja@acme.example", role: "Member" })
    const m = new Browser(server.address)
    await m.go(inv.result.link, { name: "Maja Berg", password: PW })
    const majaId = (await m.call("members.me")).result.id
    const maja = await people.person(majaId)
    assert.ok((await b.call("members.share_add", { plugin: "mail", member: "maja@acme.example" })).ok)

    // The business's shared Google login, and Maja's own, labelled home.
    const shared = await b.call("accounts.add", { title: "Google", name: "google", kind: "key", address: svc.url })
    await paste(shared.result.link, "sk-work-1234567")
    const own = await m.call("accounts.add", { title: "Google", name: "google", label: "home", kind: "key", address: svc.url })
    assert.ok(own.ok, own.message)
    await paste(own.result.link, "sk-home-1234567")
    await loader.need<any>("accounts").sync()
    { const w = await m.call("mail.who"); assert.equal(w.result, "home", JSON.stringify(w)) }
    assert.equal((await b.call("mail.who")).result, "work", "the owner has none of their own: the shared one")

    // Own logins only: the owner's call no longer falls back to the shared login; Maja's still works.
    assert.equal((await m.call("accounts.set_service", { name: "google", ownOnly: true })).error, "not_allowed", "admins only")
    assert.ok((await b.call("accounts.set_service", { name: "google", ownOnly: true })).ok)
    const refused = await b.call("mail.who")
    assert.equal(refused.error, "needs_sign_in")
    assert.match(refused.message!, /takes only each member's own login/)
    assert.equal((await b.call("mail.ready")).result, false)
    assert.equal((await m.call("mail.who")).result, "home")

    // Through an agent pass: Maja's link "Laptop", set to her home login. Activity says whose login, which label and
    // which pass; her own page lists the pass that used it and the link set to use it.
    const link = await m.call("agent.make_link", { name: "Laptop", runsAs: { google: "home" } })
    assert.ok(link.ok, link.message)
    const viaAgent = await loader.need<any>("connection").rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code: `async () => tools.mail.who()` } } }, maja, { scope: { name: "Laptop", runsAs: { google: "home" } } })
    assert.equal(viaAgent.result.structuredContent.result, "home", JSON.stringify(viaAgent))
    // The call history names the login beside the call that used it, and the pass it came through.
    const hist = (await m.call("agent.calls", { tool: "mail.who" })).result.calls
    assert.deepEqual(hist.map((c: any) => [c.tool, c.service, c.passName, c.logins, c.ok]), [["mail.who", "mail", "Laptop", ["Google · home"], true]], JSON.stringify(hist))
    const al = await b.call("activity.list", { words: "used Google" })
    assert.ok(al.ok, JSON.stringify(al))
    const lines = al.result.lines
    assert.equal(lines[0].title, "Maja Berg's agent used Google · home")
    assert.match(lines[0].detail, /^Mail · Account · Maja Berg's own login · label home · through Laptop · 127\.0\.0\.1:\d+\/who · answered 200$/)
    assert.ok(lines.some((l: any) => l.title === "elias used Google" && /the shared login/.test(l.detail)), JSON.stringify(lines))
    const mine = (await m.call("accounts.mine")).result
    assert.equal(mine.cut, false)
    assert.deepEqual(mine.logins.map((l: any) => [l.title, l.label, l.state, l.setFor]), [["Google", "home", "connected", ["Laptop"]]])
    assert.deepEqual(mine.logins[0].usedBy.map((u: any) => [u.pass, u.times]), [["Laptop", 1], ["You, in the web app", 2]])
    assert.deepEqual((await b.call("accounts.mine")).result.logins, [], "only one's own")

    // Cut off the service: nobody's login of it is used, and the refusal is a line in Activity.
    assert.ok((await b.call("accounts.set_service", { name: "google", off: true })).ok)
    const off = await m.call("mail.who")
    assert.equal(off.error, "not_allowed")
    assert.match(off.message!, /Google is cut off/)
    assert.equal((await b.call("activity.list", { words: "refused" })).result.lines[0].title, "Maja Berg was refused Google · home")
    const controls = (await b.call("accounts.controls")).result
    assert.deepEqual(controls.services, [{ name: "google", title: "Google", shared: 1, own: 1, ownOnly: true, off: true }])
    assert.ok((await b.call("accounts.set_service", { name: "google", off: false, ownOnly: false })).ok)
    assert.equal((await m.call("mail.who")).result, "home")

    // Cut off a member: Maja cuts herself off; her links end and her logins stop; only an admin turns them on again.
    const cut = await m.call("accounts.cut", { member: majaId, off: true })
    assert.ok(cut.ok, cut.message)
    assert.equal(cut.result.linksEnded, 1)
    assert.deepEqual((await m.call("agent.connections")).result.links, [])
    assert.equal((await m.call("mail.who")).error, "not_allowed")
    assert.equal((await m.call("mail.ready")).result, false)
    assert.equal((await m.call("accounts.cut", { member: majaId, off: false })).error, "not_allowed")
    assert.equal((await m.call("accounts.mine")).result.cut, true)
    assert.deepEqual((await b.call("accounts.controls")).result.cut.map((c: any) => [c.name, c.by]), [["Maja Berg", "Maja Berg"]])
    assert.equal((await b.call("mail.who")).result, "work", "the rest go on")
    const owner = (await b.call("members.me")).result.id
    assert.equal((await m.call("accounts.cut", { member: owner, off: true })).error, "not_allowed")
    assert.ok((await b.call("accounts.cut", { member: majaId, off: false })).ok)
    assert.equal((await m.call("mail.who")).result, "home")

    // She removes her own login; the shared one is hers to use again.
    assert.ok((await m.call("accounts.remove", { id: own.result.id })).ok)
    assert.equal((await m.call("mail.who")).result, "work")
  } finally {
    await server?.close()
    await loader.stop()
    await v.close()
    await svc.close()
    rm(root)
  }
})
