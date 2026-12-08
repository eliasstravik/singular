// Services: an outside service added at runtime, with no file in the repo. A tool server (its own sign-in, the
// business's app entry, or a key, found by asking it), an API description with a key, and the catalog. Its tools show
// to the people who hold one of its accounts, labelled when several, and go through the vault. Real mode, with the
// vault in the same process and stand-in services on 127.0.0.1.
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { CATALOG, entry, familyOf } from "../base/services/catalog.ts"
import { serve } from "../src/dev.ts"
import { Loader } from "../src/loader.ts"
import { enableParts } from "../src/new.ts"
import { startVault, vaultClient } from "../src/vault.ts"
import { Browser, repo, rm } from "./helpers.ts"

const PW = "correct horse battery"

/** A stand-in service: a tool server (with or without its own sign-in) and a key-checked API with its description. */
async function service(opts: { signIn?: "own" | "app" | "none" } = {}) {
  const signIn = opts.signIn ?? "own"
  const calls: { tool: string; auth?: string }[] = []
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
    const auth = String(req.headers.authorization ?? "")
    if (signIn !== "none") {
      if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin] })
      if (url.pathname === "/.well-known/oauth-authorization-server") return json(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, ...(signIn === "own" ? { registration_endpoint: `${origin}/register` } : {}) })
    }
    if (url.pathname === "/register") return json(201, { client_id: "client-1" })
    if (url.pathname === "/authorize") {
      const back = new URL(url.searchParams.get("redirect_uri")!)
      back.searchParams.set("code", "code-1")
      back.searchParams.set("state", url.searchParams.get("state")!)
      res.writeHead(302, { location: back.href })
      return res.end()
    }
    if (url.pathname === "/token") return json(200, { access_token: "tok-1-0123456789", refresh_token: "refresh-abcdef", expires_in: 3600 })
    if (url.pathname === "/openapi.json")
      return json(200, {
        openapi: "3.0.0",
        servers: [{ url: `${origin}/v1` }],
        paths: { "/invoices/{id}": { get: { operationId: "getInvoice", summary: "One invoice.", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }] } } },
      })
    if (url.pathname.startsWith("/v1/invoices/")) return auth === "Bearer sk-live-123456" ? json(200, { id: url.pathname.split("/")[3] }) : json(401, { error: "no" })
    if (url.pathname === "/mcp") {
      if (!/^Bearer (tok-|sk-)/.test(auth)) return json(401, { error: "sign in" })
      const m = JSON.parse(body)
      if (!("id" in m)) {
        res.writeHead(202)
        return res.end()
      }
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
        calls.push({ tool: m.params.name, auth })
        return json(200, { jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify({ called: m.params.name, args: m.params.arguments, key: auth.slice(7) }) }] } })
      }
    }
    json(404, { error: "not here" })
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  const port = (server.address() as any).port
  return { port, url: `http://127.0.0.1:${port}`, calls, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) }
}

async function vault() {
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), "singular-vault-"))
  const v = await startVault({ keyDir: keys, backupsDir: path.join(keys, "b"), token: "t0ken", allow: [], log: () => {} })
  const old = [process.env.SINGULAR_VAULT, process.env.SINGULAR_VAULT_TOKEN]
  process.env.SINGULAR_VAULT = `http://127.0.0.1:${v.port}`
  process.env.SINGULAR_VAULT_TOKEN = "t0ken"
  return {
    client: vaultClient()!,
    close: async () => {
      for (const [k, val] of [["SINGULAR_VAULT", old[0]], ["SINGULAR_VAULT_TOKEN", old[1]]] as const) {
        if (val === undefined) delete process.env[k]
        else process.env[k] = val
      }
      await v.close()
      fs.rmSync(keys, { recursive: true, force: true })
    },
  }
}

/** Paste a key on a sign-in link's page, as a person does. */
async function paste(link: string, key: string) {
  const b = new Browser(new URL(link).origin)
  assert.match((await b.go(link)).text, /Paste the key/)
  return b.go(link, { key })
}

/** Go through a tool server's own sign-in from its link: continue, the service's page, back. */
async function signIn(address: string, link: string) {
  const b = new Browser(address)
  const toService = await b.go(link, {})
  assert.equal(toService.status, 303, toService.text)
  const back = await b.go(toService.location)
  return b.go(back.location.replace(/^http:\/\/[^/]+/, ""))
}

async function app(root: string) {
  const loader = new Loader(root, { mode: "real", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins.filter((p) => p.state !== "running")))
  const server = await serve(loader, 0)
  const people = loader.need<any>("people")
  const b = new Browser(server.address)
  const { link } = await people.ownerLink()
  await b.go(link, { email: "elias@acme.example", password: PW })
  const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
  await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })
  const member = async (email: string, role = "Member") => {
    const inv = await b.call("members.invite", { email, role })
    const m = new Browser(server.address)
    await m.go(inv.result.link, { name: email.split("@")[0], password: PW })
    return m
  }
  return { loader, server, b, member }
}

const names = (loader: Loader, person?: any) =>
  loader
    .tools(person)
    .filter((t) => t.plugin === "services" && t.name.includes("_"))
    .map((t) => t.name)
    .sort()

test("a tool server added at runtime: its own sign-in found by asking it, tools for the people holding an account, labels, through the vault", async () => {
  const svc = await service()
  const v = await vault()
  const root = repo({}, { people: true, services: true })
  let a: Awaited<ReturnType<typeof app>> | undefined
  try {
    a = await app(root)
    const { loader, b, member } = a
    // No file in the repo: one call, and a link to sign in. The server has its own sign-in, so that is the way.
    const add = await b.call("services.add", { server: `${svc.url}/mcp`, title: "Books" })
    assert.ok(add.ok, add.message)
    assert.equal(add.result.kind, "server")
    assert.equal(add.result.name, "books")
    assert.match(add.result.message, /services\.books_<tool>/)
    assert.deepEqual(names(loader), [], "no tools before anyone signs in")
    assert.match((await signIn(a.server.address, add.result.link)).text, /Books is connected/)
    const listed = await b.call("services.list")
    assert.ok(listed.ok, listed.message)
    const books = listed.result.services.find((s: any) => s.name === "books")
    assert.deepEqual(books.accounts.map((x: any) => [x.forWhom, x.state]), [["everyone", "connected"]])
    assert.deepEqual(books.tools, ["services.books_list_customers", "services.books_send_reminder"])
    // Each says what it does: the server's read-only hint is View, the rest Send until someone sets it.
    const does = Object.fromEntries(loader.tools().filter((t) => t.name.startsWith("services.books_")).map((t) => [t.name, t.does]))
    assert.deepEqual(does, { "services.books_list_customers": "View", "services.books_send_reminder": "Send" })
    // A call goes through the vault: the service sees the key; Singular never does.
    const called = await b.call("services.books_send_reminder", { to: "anna@acme.example" })
    assert.ok(called.ok, called.message)
    assert.deepEqual(called.result, { called: "send_reminder", args: { to: "anna@acme.example" }, key: "[kept by the vault]" })
    assert.equal(svc.calls.at(-1)!.auth, "Bearer tok-1-0123456789")
    // The account says Services uses it.
    assert.match((await b.call("accounts.list")).result.accounts.find((x: any) => x.name === "books").line, /used by Services/)
    // An owner sets what a tool does; a read-only link then reaches only View.
    assert.ok((await b.call("services.label", { name: "books", tool: "send_reminder", does: "Edit" })).ok)
    assert.equal(loader.tools().find((t) => t.name === "services.books_send_reminder")!.does, "Edit")

    // A member sees everyone's service and calls it; a guest does not see it at all.
    const m = await member("maja@acme.example")
    assert.ok((await m.call("services.books_list_customers")).ok)
    const g = await member("gus@acme.example", "Guest")
    const gus = await g.call("services.books_list_customers")
    assert.equal(gus.error, "no_such_tool")
    assert.equal((await g.call("services.add", { server: `${svc.url}/mcp`, title: "Books" })).error, "not_allowed")

    // A member adds their own second account of it, labelled: only for them; calls pick one by label.
    assert.equal((await m.call("services.add", { server: `${svc.url}/mcp`, title: "Books", for: "everyone" })).error, "not_allowed")
    const own = await m.call("services.add", { server: `${svc.url}/mcp`, title: "Books", label: "mine" })
    assert.ok(own.ok, own.message)
    assert.equal(own.result.label, "mine")
    assert.match((await signIn(a.server.address, own.result.link)).text, /is connected/)
    await loader.need<any>("accounts").sync()
    assert.equal((await m.call("services.books_list_customers", { as: "mine" })).ok, true)
    // With none picked, their own comes first (as every account does).
    assert.ok((await m.call("services.books_list_customers")).ok)
    assert.match((await m.call("services.books_list_customers", { as: "work" })).message!, /no books account labelled "work"/)

    // Another address under the same name is refused.
    assert.equal((await b.call("services.add", { server: "https://elsewhere.example/mcp", title: "Books" })).error, "bad_input")
    // Through an agent: search finds the tools; removing one is for the person's own browser.
    const person = await loader.need<any>("people").person((await b.call("members.me")).result.id)
    const found = await loader.need<any>("connection").rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: { words: "customer" } } }, person, { scope: {} })
    assert.match(JSON.stringify(found.result.structuredContent), /services\.books_list_customers/)
    const viaAgent = await loader.need<any>("connection").rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "execute", arguments: { code: `async () => (await tools.services.books_list_customers()).called` } } }, person, { scope: {} })
    assert.equal(viaAgent.result.structuredContent.result, "listCustomers")
    const removeViaAgent = await loader.need<any>("connection").rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "execute", arguments: { code: `async () => tools.services.remove({ name: "books", all: true })` } } }, person, { scope: {} })
    assert.match(JSON.stringify(removeViaAgent), /never through an agent/)

    // A pass limited to this service: its view tools only, on its one locked login; the Services plugin's own tools are left out.
    const choice = (await b.call("agent.pass_choices")).result.choices.find((c: any) => c.key === "services.books")
    assert.ok(choice, "an added service is a choice of its own")
    assert.equal(choice.kind, "service")
    const login = choice.accounts[0].logins.find((l: any) => l.whose === "everyone")
    const pass = await b.call("agent.make_link", { name: "Books VM", limits: { services: ["services.books"], logins: { books: login.id }, viewOnly: ["services.books"] } })
    assert.ok(pass.ok, pass.message)
    const via = async (code: string) => (await loader.need<any>("connection").rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "execute", arguments: { code } } }, person, { scope: { asPerson: true, id: pass.result.id, name: "Books VM" } })).result
    assert.equal((await via(`async () => (await tools.services.books_list_customers()).called`)).structuredContent.result, "listCustomers")
    assert.match((await via(`async () => tools.services.books_list_customers({ as: "mine" })`)).content[0].text, /may not pick "mine"/)
    assert.match((await via(`async () => tools.services.books_send_reminder({ to: "a@b.example" })`)).content[0].text, /only views services\.books/)
    assert.match((await via(`async () => tools.services.list()`)).content[0].text, /reaches only services\.books, not services/)

    // Remove: the member's own goes; everyone's stays. The owner removes the rest and the tools go with it.
    const mine = await m.call("services.remove", { name: "books", label: "mine" })
    assert.ok(mine.ok, mine.message)
    assert.equal(mine.result.service, "kept")
    const all = await b.call("services.remove", { name: "books", all: true })
    assert.ok(all.ok, all.message)
    assert.equal(all.result.service, "removed")
    assert.deepEqual(names(loader), [])
    assert.deepEqual(await v.client.keys(), [])

    // It survives a restart: the tools kept from last time are there before the service answers.
    const again = await b.call("services.add", { server: `${svc.url}/mcp`, title: "Books" })
    await signIn(a.server.address, again.result.link)
    await b.call("services.list")
    assert.equal(names(loader).length, 2)
    await svc.close()
    await a.server.close()
    await loader.stop()
    await loader.start()
    assert.deepEqual(names(loader), ["services.books_list_customers", "services.books_send_reminder"])
  } finally {
    await a?.server.close().catch(() => {})
    await a?.loader.stop()
    await v.close()
    await svc.close().catch(() => {})
    rm(root)
  }
})

test("how a tool server signs in is found by asking it: an app entry when it takes no new clients, a key when it names no sign-in", async () => {
  const appSvc = await service({ signIn: "app" })
  const keySvc = await service({ signIn: "none" })
  const v = await vault()
  const root = repo({}, { people: true, services: true })
  let a: Awaited<ReturnType<typeof app>> | undefined
  try {
    a = await app(root)
    const { b, loader } = a
    const viaApp = await b.call("services.add", { server: `${appSvc.url}/mcp`, title: "Crm" })
    assert.ok(viaApp.ok, viaApp.message)
    assert.equal(viaApp.result.kind, "app")
    assert.match(viaApp.result.message, /app entry/)
    const viaKey = await b.call("services.add", { server: `${keySvc.url}/mcp`, title: "Search" })
    assert.equal(viaKey.result.kind, "key")
    assert.match((await paste(viaKey.result.link, "sk-search-123456")).text, /is connected/)
    await b.call("services.list")
    assert.deepEqual(names(loader), ["services.search_list_customers", "services.search_send_reminder"])
    assert.ok((await b.call("services.search_list_customers")).ok)
    assert.equal(keySvc.calls.at(-1)!.auth, "Bearer sk-search-123456")
    // An API description with a key: its calls go where the description says, and the key may go there.
    const api = await b.call("services.add", { api: `${keySvc.url}/openapi.json`, title: "Invoices" })
    assert.ok(api.ok, api.message)
    assert.equal(api.result.kind, "key")
    await paste(api.result.link, "sk-live-123456")
    await b.call("services.list")
    const got = await b.call("services.invoices_get_invoice", { id: "7" })
    assert.ok(got.ok, got.message)
    assert.deepEqual(got.result, { id: "7" })
  } finally {
    await a?.server.close()
    await a?.loader.stop()
    await v.close()
    await appSvc.close()
    await keySvc.close()
    rm(root)
  }
})

/**
 * A stand-in API that signs in with the business's own app entry (its sign-in and token addresses named nowhere, so
 * they are given), with a REST description and a GraphQL endpoint. Its sign-ins last a second, so each call renews.
 */
async function signedApi() {
  const seen: { auth: string; query?: string; variables?: any; operationName?: string }[] = []
  const tokens: { grant: string; client: string; secret: string }[] = []
  let n = 0
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x")
    const origin = `http://${req.headers.host}`
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString()
    const json = (status: number, v: unknown) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(v))
    }
    const auth = String(req.headers.authorization ?? "")
    if (url.pathname === "/oauth/authorize") {
      const back = new URL(url.searchParams.get("redirect_uri")!)
      back.searchParams.set("code", "code-1")
      back.searchParams.set("state", url.searchParams.get("state")!)
      res.writeHead(302, { location: back.href })
      return res.end()
    }
    if (url.pathname === "/oauth/token") {
      const f = new URLSearchParams(body)
      tokens.push({ grant: f.get("grant_type")!, client: f.get("client_id")!, secret: f.get("client_secret") ?? "" })
      if (f.get("client_secret") !== "api-secret-1") return json(401, { error: "invalid_client" })
      return json(200, { access_token: `tok-${++n}-abcdef`, refresh_token: `refresh-${n}`, expires_in: 1 })
    }
    const signedIn = /^Bearer tok-\d+-abcdef$/.test(auth) && auth === `Bearer tok-${n}-abcdef`
    if (url.pathname === "/openapi.json") return json(200, { openapi: "3.0.0", servers: [{ url: `${origin}/v1` }], paths: { "/tasks": { get: { operationId: "listTasks", summary: "Every task." } } } })
    if (url.pathname === "/v1/tasks") {
      seen.push({ auth })
      return signedIn ? json(200, [{ id: "t1", title: "Call Anna" }]) : json(401, { error: "sign in" })
    }
    if (url.pathname === "/graphql" && req.method === "POST") {
      const q = JSON.parse(body)
      seen.push({ auth, query: q.query, variables: q.variables, operationName: q.operationName })
      if (!signedIn && auth !== "Bearer gql-key-123456") return json(401, { errors: [{ message: "not signed in" }] })
      if (/__schema/.test(q.query)) return json(200, { data: { __schema: GRAPHQL_SCHEMA } })
      if (/projectDelete/.test(q.query)) return json(200, { data: { projectDelete: true } })
      if (/projectCreate/.test(q.query)) return json(200, { data: { projectCreate: { id: "p9", name: q.variables.input.name } } })
      if (/projects/.test(q.query)) return json(200, { data: { projects: { edges: [{ node: { id: "p1", name: "Website" } }] } } })
      if (/project\(/.test(q.query)) return q.variables.id === "p1" ? json(200, { data: { project: { id: "p1", name: "Website" } } }) : json(200, { data: { project: null }, errors: [{ message: "Project not found" }] })
      return json(200, { errors: [{ message: "unknown" }] })
    }
    json(404, { error: "not here" })
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  const port = (server.address() as any).port
  return { url: `http://127.0.0.1:${port}`, seen, tokens, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) }
}

const t = (kind: string, name: string | null, ofType: any = null) => ({ kind, name, ofType })
const nn = (x: any) => t("NON_NULL", null, x)
const scalar = (name: string) => t("SCALAR", name)
const obj = (name: string) => t("OBJECT", name)
/** The stand-in's description of itself: Relay-style projects, one project by ID, and two mutations. */
const GRAPHQL_SCHEMA = {
  queryType: { name: "Query" },
  mutationType: { name: "Mutation" },
  types: [
    { kind: "OBJECT", name: "Query", fields: [
      { name: "projects", description: "Every project.", args: [{ name: "first", type: scalar("Int"), defaultValue: null }], type: nn(obj("ProjectConnection")) },
      { name: "project", description: "One project.", args: [{ name: "id", type: nn(scalar("ID")), defaultValue: null }], type: obj("Project") },
    ] },
    { kind: "OBJECT", name: "Mutation", fields: [
      { name: "projectCreate", description: "Make a project.", args: [{ name: "input", type: nn(t("INPUT_OBJECT", "ProjectCreateInput")), defaultValue: null }], type: nn(obj("Project")) },
      { name: "projectDelete", description: null, args: [{ name: "id", type: nn(scalar("ID")), defaultValue: null }], type: nn(scalar("Boolean")) },
    ] },
    { kind: "OBJECT", name: "ProjectConnection", fields: [{ name: "edges", args: [], type: nn(t("LIST", null, nn(obj("ProjectEdge")))) }] },
    { kind: "OBJECT", name: "ProjectEdge", fields: [{ name: "node", args: [], type: nn(obj("Project")) }] },
    { kind: "OBJECT", name: "Project", fields: [
      { name: "id", args: [], type: nn(scalar("ID")) },
      { name: "name", args: [], type: nn(scalar("String")) },
      { name: "state", args: [], type: t("ENUM", "State") },
      { name: "services", args: [{ name: "first", type: nn(scalar("Int")), defaultValue: null }], type: obj("ProjectConnection") },
    ] },
    { kind: "INPUT_OBJECT", name: "ProjectCreateInput", inputFields: [{ name: "name", type: nn(scalar("String")), defaultValue: null }, { name: "state", type: t("ENUM", "State"), defaultValue: null }] },
    { kind: "ENUM", name: "State", enumValues: [{ name: "ACTIVE" }, { name: "PAUSED" }] },
    { kind: "SCALAR", name: "ID" }, { kind: "SCALAR", name: "String" }, { kind: "SCALAR", name: "Int" }, { kind: "SCALAR", name: "Boolean" },
  ],
}

test("an API that signs in with the business's app entry: the addresses given, the entry typed once on the vault's page, sign-ins renewed", async () => {
  const api = await signedApi()
  const v = await vault()
  const root = repo({}, { people: true, services: true })
  let a: Awaited<ReturnType<typeof app>> | undefined
  try {
    a = await app(root)
    const { b, loader, member } = a
    // Half the addresses is refused; then the API, its sign-in and token addresses, and the rights to ask for.
    assert.equal((await b.call("services.add", { api: `${api.url}/openapi.json`, title: "Tasks", authorize: `${api.url}/oauth/authorize` })).error, "bad_input")
    const add = await b.call("services.add", { api: `${api.url}/openapi.json`, title: "Tasks", authorize: `${api.url}/oauth/authorize`, token: `${api.url}/oauth/token`, scope: "tasks" })
    assert.ok(add.ok, add.message)
    assert.equal(add.result.kind, "app")
    assert.match(add.result.message, /app entry/)
    // The vault's page takes the app entry's ID and secret, then sends the person to the service, with the rights asked.
    const page = new Browser(a.server.address)
    assert.match((await page.go(add.result.link)).text, /Client secret/)
    const toService = await page.go(add.result.link, { client_id: "acme-app", client_secret: "api-secret-1" })
    assert.equal(toService.status, 303, toService.text)
    const to = new URL(toService.location)
    assert.equal(to.pathname, "/oauth/authorize")
    assert.equal(to.searchParams.get("scope"), "tasks")
    const back = await page.go(toService.location)
    assert.match((await page.go(back.location.replace(/^http:\/\/[^/]+/, ""))).text, /Tasks is connected/)
    await b.call("services.list")
    assert.deepEqual(names(loader), ["services.tasks_list_tasks"])
    // Its sign-in lasts a second: the vault renews it with the refresh key before the call, and the call goes through.
    assert.deepEqual(await (await b.call("services.tasks_list_tasks")).result, [{ id: "t1", title: "Call Anna" }])
    assert.equal(api.tokens[0]!.grant, "authorization_code")
    assert.ok(api.tokens.some((x) => x.grant === "refresh_token" && x.client === "acme-app"), JSON.stringify(api.tokens))
    assert.match(api.seen.at(-1)!.auth, /^Bearer tok-\d+-abcdef$/)

    // A second account of it, a member's own: the same addresses, kept; only the service's sign-in, the entry not typed again.
    const m = await member("maja@acme.example")
    const own = await m.call("services.add", { api: `${api.url}/openapi.json`, title: "Tasks", for: "me" })
    assert.ok(own.ok, own.message)
    assert.equal(own.result.kind, "app")
    const straight = await new Browser(a.server.address).go(own.result.link)
    assert.equal(straight.status, 303, straight.text)
    assert.match(straight.location, /client_id=acme-app/)
    assert.match(straight.location, /scope=tasks/)
    // A member does not move where it signs in.
    assert.equal((await m.call("services.add", { api: `${api.url}/openapi.json`, title: "Tasks", for: "me", label: "x", authorize: `${api.url}/elsewhere`, token: `${api.url}/oauth/token` })).error, "not_allowed")

    // A GraphQL API of the same service, signing in with the Tasks app entry: no form, straight to the sign-in.
    const gql = await b.call("services.add", { graphql: `${api.url}/graphql`, title: "Projects", authorize: `${api.url}/oauth/authorize`, token: `${api.url}/oauth/token`, appFrom: "tasks" })
    assert.ok(gql.ok, gql.message)
    assert.equal(gql.result.kind, "app")
    assert.equal((await b.call("services.add", { graphql: `${api.url}/graphql`, title: "Other", authorize: `${api.url}/oauth/authorize`, token: `${api.url}/oauth/token`, appFrom: "nothing" })).error, "bad_input")
    const p2 = new Browser(a.server.address)
    const go = await p2.go(gql.result.link)
    assert.equal(go.status, 303, go.text)
    assert.match(go.location, /client_id=acme-app/)
    assert.match((await p2.go((await p2.go(go.location)).location.replace(/^http:\/\/[^/]+/, ""))).text, /Projects is connected/)
    await b.call("services.list")
    assert.deepEqual(names(loader).filter((x) => x.startsWith("services.projects_")), ["services.projects_project", "services.projects_project_create", "services.projects_project_delete", "services.projects_projects"])
    assert.ok((await b.call("services.projects_projects")).ok)
    assert.match(api.seen.at(-1)!.auth, /^Bearer tok-\d+-abcdef$/)
  } finally {
    await a?.server.close()
    await a?.loader.stop()
    await v.close()
    await api.close()
    rm(root)
  }
})

test("a GraphQL API with a key: one tool per query and mutation, what each does, the fields to get back, through an agent", async () => {
  const api = await signedApi()
  const v = await vault()
  const root = repo({}, { people: true, services: true })
  let a: Awaited<ReturnType<typeof app>> | undefined
  try {
    a = await app(root)
    const { b, loader } = a
    const add = await b.call("services.add", { graphql: `${api.url}/graphql`, title: "Deploys" })
    assert.ok(add.ok, add.message)
    assert.equal(add.result.kind, "key")
    // Another address under the same name, or two ways at once, is refused.
    assert.equal((await b.call("services.add", { graphql: `${api.url}/other`, title: "Deploys" })).error, "bad_input")
    assert.equal((await b.call("services.add", { graphql: `${api.url}/graphql`, api: `${api.url}/openapi.json` })).error, "bad_input")
    assert.match((await paste(add.result.link, "gql-key-123456")).text, /is connected/)
    await b.call("services.list")
    const tools = Object.fromEntries(loader.tools().filter((x) => x.name.startsWith("services.deploys_")).map((x) => [x.name.slice(17), x]))
    assert.deepEqual(Object.keys(tools).sort(), ["project", "project_create", "project_delete", "projects"])
    // A query is View; a mutation Send, or Delete when named so; both guessed until someone labels them.
    assert.deepEqual(Object.fromEntries(Object.entries(tools).map(([k, x]) => [k, [x.does, !!x.guessed]])), { projects: ["View", false], project: ["View", false], project_create: ["Send", true], project_delete: ["Delete", true] })
    // Its input is the field's arguments, input objects and enums included, plus the fields to get back.
    const create = tools.project_create!.input as any
    assert.deepEqual(create.required, ["input"])
    assert.deepEqual(create.properties.input.properties.state.enum, ["ACTIVE", "PAUSED"])
    assert.deepEqual(create.properties.input.required, ["name"])
    assert.match(create.properties.select.description, /id name state/)
    assert.equal(tools.project_delete!.input!.properties!.select, undefined, "a field that returns a plain value has nothing to select")

    // A call: the field with its arguments as variables, and the plain fields a few levels down (not one that needs an argument).
    const listed = await b.call("services.deploys_projects", { first: 5 })
    assert.ok(listed.ok, listed.message)
    assert.deepEqual(listed.result, { edges: [{ node: { id: "p1", name: "Website" } }] })
    const sent = api.seen.at(-1)!
    assert.equal(sent.auth, "Bearer gql-key-123456")
    assert.equal(sent.query, "query Call($first: Int) { projects(first: $first) { edges { node { id name state } }\n} }")
    assert.deepEqual(sent.variables, { first: 5 })
    assert.equal(sent.operationName, "Call")
    // The fields asked for; and a selection that would end the field (a mutation behind a View tool) is refused.
    assert.ok((await b.call("services.deploys_project", { id: "p1", select: 'id name # }' })).ok)
    assert.equal(api.seen.at(-1)!.query, 'query Call($id: ID!) { project(id: $id) { id name # }\n} }')
    for (const bad of ["id } } mutation M { projectDelete(id: \"p1\") } query Q { projects { edges", "id }", 'id name(x: "}")  }']) assert.equal((await b.call("services.deploys_project", { id: "p1", select: bad })).error, "bad_input", bad)
    assert.ok((await b.call("services.deploys_project", { id: "p1", select: 'id name(format: "{")' })).ok, "a brace inside a string is no brace")
    // The API's own errors come back as the call's.
    const missing = await b.call("services.deploys_project", { id: "nope" })
    assert.equal(missing.error, "failed")
    assert.match(missing.message!, /Project not found/)
    const made = await b.call("services.deploys_project_create", { input: { name: "Docs", state: "ACTIVE" } })
    assert.deepEqual(made.result, { id: "p9", name: "Docs" })
    assert.match(api.seen.at(-1)!.query!, /^mutation Call\(\$input: ProjectCreateInput!\) \{ projectCreate\(input: \$input\) \{ id name state\n\} \}$/)
    assert.equal((await b.call("services.deploys_project_create", { input: { state: "ACTIVE" } })).error, "bad_input", "the input is checked before it goes")

    // Through an agent: search finds them, execute runs them.
    const person = await loader.need<any>("people").person((await b.call("members.me")).result.id)
    const found = await loader.need<any>("connection").rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: { words: "project" } } }, person, { scope: {} })
    assert.match(JSON.stringify(found.result.structuredContent), /services\.deploys_projects/)
    const ran = await loader.need<any>("connection").rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "execute", arguments: { code: `async () => (await tools.services.deploys_project({ id: "p1", select: "name" })).name` } } }, person, { scope: {} })
    assert.equal(ran.result.structuredContent.result, "Website")
    // A label moves what one does.
    assert.ok((await b.call("services.label", { name: "deploys", tool: "project_create", does: "Edit" })).ok)
    assert.equal(loader.tools().find((x) => x.name === "services.deploys_project_create")!.does, "Edit")
  } finally {
    await a?.server.close()
    await a?.loader.stop()
    await v.close()
    await api.close()
    rm(root)
  }
})

test("the catalog: one pick, the right way to sign in, its tools at once; Google's share one app entry; Gmail sends plain words", async () => {
  const v = await vault()
  const root = repo({}, { people: true, services: true })
  let a: Awaited<ReturnType<typeof app>> | undefined
  try {
    a = await app(root)
    const { b, loader, member } = a
    const list = (await b.call("services.list")).result
    for (const id of ["gmail", "calendar", "drive", "slack", "github", "linear", "notion"]) assert.ok(list.catalog.some((c: any) => c.id === id), id)
    // Gmail: the business's own Google app entry, asked once for every Google service; its tools are written here.
    const gmail = await b.call("services.add", { catalog: "gmail", label: "work" })
    assert.ok(gmail.ok, gmail.message)
    assert.equal(gmail.result.kind, "app")
    assert.match(gmail.result.message, /console\.cloud\.google\.com/)
    const tools = names(loader).filter((t) => t.startsWith("services.gmail_"))
    assert.ok(tools.includes("services.gmail_send_email") && tools.includes("services.gmail_list_messages"), tools.join(" "))
    const does = Object.fromEntries(loader.tools().filter((t) => t.name.startsWith("services.gmail_")).map((t) => [t.name.slice(15), t.does]))
    assert.equal(does.send_email, "Send")
    assert.equal(does.list_messages, "View")
    assert.equal(does.trash_message, "Delete")
    assert.ok(!loader.tools().some((t) => t.name.startsWith("services.gmail_") && t.guessed), "every catalog tool says what it does")
    // Not signed in yet: a call says where to sign in.
    const early = await b.call("services.gmail_list_labels")
    assert.equal(early.error, "needs_sign_in")
    // Calendar shares Gmail's app entry: the vault is told so.
    assert.deepEqual(familyOf("calendar").sort(), ["drive", "gmail"])
    const cal = await b.call("services.add", { catalog: "calendar", label: "work" })
    assert.ok(cal.ok, cal.message)
    // A key service: its header is the catalog's.
    const brave = await b.call("services.add", { catalog: "brave" })
    assert.equal(brave.result.kind, "key")
    assert.ok(names(loader).includes("services.brave_web_search"))
    // Only some ways for each; and a member's catalog pick is their own.
    assert.equal((await b.call("services.add", { catalog: "notion", kind: "key" })).error, "bad_input")
    assert.equal((await b.call("services.add", { catalog: "nope" })).error, "bad_input")
    const m = await member("maja@acme.example")
    // The owner's Gmail is for everyone: a member sees its tools too, and is told it is not signed in yet.
    assert.equal((await m.call("services.gmail_list_labels")).error, "needs_sign_in")
    const mine = await m.call("services.add", { catalog: "github", for: "me" })
    assert.ok(mine.ok, mine.message)
    assert.equal(mine.result.kind, "key")
    assert.ok(!(await b.call("services.list")).result.services.find((s: any) => s.name === "github").tools.length, "the owner holds no GitHub account: its tools are not theirs")
  } finally {
    await a?.server.close()
    await a?.loader.stop()
    await v.close()
    rm(root)
  }
})

test("Gmail's send takes plain words and makes the message; every catalog API names its tools once", () => {
  const send = entry("gmail")!.extra!.send_email!.make({ to: ["anna@acme.example"], subject: "Hej då", text: "Vi ses." })
  assert.equal(send.path, "/gmail/v1/users/me/messages/send")
  const raw = Buffer.from((send.body as any).raw, "base64url").toString("utf8")
  assert.match(raw, /^To: anna@acme\.example\r\n/)
  assert.match(raw, /Subject: =\?UTF-8\?B\?/)
  assert.equal(Buffer.from(raw.split("\r\n\r\n")[1]!, "base64").toString("utf8"), "Vi ses.")
  for (const e of CATALOG) {
    assert.match(e.id, /^[a-z][a-z0-9]{0,29}$/)
    assert.ok(e.kinds.length && (!e.kinds.includes("app") || e.app), e.id)
    assert.ok(/^https:\/\//.test(e.address) && /^https:\/\//.test(e.from), e.id)
    assert.equal(!!e.spec, e.way === "api", e.id)
  }
})

test("enable services adds it to an older repo, after Accounts", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-enable-"))
  try {
    fs.writeFileSync(path.join(dir, "singular.json"), JSON.stringify({ name: "Old", plugins: ["base:storage", "base:members", "base:accounts", "base:mail", "base:ui"] }))
    const r = enableParts(dir, ["services"])
    assert.ok(r.ok, r.message)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "singular.json"), "utf8")).plugins.slice(0, 5), ["base:storage", "base:members", "base:accounts", "base:services", "base:mail"])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
