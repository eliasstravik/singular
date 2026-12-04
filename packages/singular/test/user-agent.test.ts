// A user's own agent: it finds where to sign in from the Site's agent door, registers itself, signs in as the user
// through the sign-in engine's OAuth (PKCE, a yes on a page), and then sees search, execute and show with only the
// tools opened to users, on that user's own rows. A pass for another address, or a forged one, is refused.
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import { test } from "node:test"
import type { MailApi } from "../base/mail/index.ts"
import { serve } from "../src/dev.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { Browser, codeFor, notes, repo, rm } from "./helpers.ts"
import { classes } from "./site-fixtures.ts"

async function setup(port: number) {
  const root = repo({ bookings: classes(), notes: notes() }, { people: true, users: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins.filter((p) => p.state !== "running")))
  const server = await serve(loader, port)
  await loader.call("members.share_general", { plugin: "bookings", general: "link" }, DEV_OWNER)
  const mail = loader.need<MailApi>("mail")!
  const signUp = async (email: string, name: string) => {
    const b = new Browser(server.address)
    await b.go("/account/sign-in", { email })
    await b.go("/account/sign-in/code", { email, code: await codeFor(mail, email) })
    await b.go("/account/welcome", { name, terms: "yes" })
    return b
  }
  return { loader, address: server.address, signUp, close: async () => (await server.close(), await loader.stop(), rm(root)) }
}

const rpc = async (address: string, token: string, method: string, params: unknown = {}, id: number | null = 1) => {
  const r = await fetch(`${address}/account/agent`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }) })
  return { status: r.status, body: r.status === 200 ? await r.json() : undefined }
}
const execute = async (address: string, token: string, code: string) => (await rpc(address, token, "tools/call", { name: "execute", arguments: { code } })).body.result

/** An agent app signing in as the person in this browser, the way MCP asks: discovery, registration, PKCE, a yes. */
async function connect(address: string, b: Browser) {
  const none = await fetch(`${address}/account/agent`, { method: "POST", body: "{}" })
  assert.equal(none.status, 401)
  const meta = /resource_metadata="([^"]+)"/.exec(none.headers.get("www-authenticate") ?? "")![1]!
  const pr = await (await fetch(meta)).json()
  assert.equal(pr.resource, `${address}/account/agent`)
  const issuer = pr.authorization_servers[0] as string
  const as = await (await fetch(`${new URL(issuer).origin}/.well-known/oauth-authorization-server${new URL(issuer).pathname}`)).json()
  assert.equal(as.issuer, issuer)
  const reg = await (await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Anna's agent", redirect_uris: ["http://127.0.0.1:9/cb"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }) })).json()
  assert.ok(reg.client_id, JSON.stringify(reg))
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: "http://127.0.0.1:9/cb", code_challenge: challenge, code_challenge_method: "S256", scope: "openid profile offline_access", state: "s1", resource: pr.resource })
  // Signed in already on this browser: the engine sends it to the yes page.
  // The engine answers a redirect, or (asked by a script) the same address as { redirect, url }.
  const go = async (p: string) => {
    const x = await b.go(p)
    if (x.status === 200 && x.text.startsWith("{")) {
      const j = JSON.parse(x.text)
      if (j.redirect && j.url) return { ...x, status: 302, location: String(j.url) }
    }
    return x
  }
  let r = await go(`${as.authorization_endpoint.replace(address, "")}?${q}`)
  for (let i = 0; i < 4 && r.status >= 300 && r.status < 400 && !r.location.includes("/account/agent/consent"); i++) r = await go(r.location.replace(address, ""))
  assert.match(r.location, /\/account\/agent\/consent\?/, `${r.status} ${r.location} ${r.text.slice(0, 300)}`)
  const page = await b.go(r.location.replace(address, ""))
  assert.match(page.text, /Allow this connection to use .* as you/)
  const oauthQuery = /name="oauth_query" value="([^"]+)"/.exec(page.text)?.[1]?.replace(/&amp;/g, "&")
  assert.ok(oauthQuery, page.text.slice(0, 500))
  const yes = await b.go("/account/agent/consent", { accept: "yes", oauth_query: oauthQuery })
  assert.equal(yes.status, 302, yes.text.slice(0, 300))
  const back = new URL(yes.location)
  assert.equal(back.searchParams.get("state"), "s1")
  const code = back.searchParams.get("code")!
  const tok = await (await fetch(as.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: "http://127.0.0.1:9/cb", client_id: reg.client_id, code_verifier: verifier, resource: pr.resource }) })).json()
  assert.ok(tok.access_token, JSON.stringify(tok))
  return { access_token: String(tok.access_token), client: String(reg.client_id) }
}

test("a user's own agent signs in as them and sees only the tools opened to users, on their own rows", async () => {
  const s = await setup(4866)
  try {
    const anna = await s.signUp("anna@example.com", "Anna")
    const bo = await s.signUp("bo@example.com", "Bo")
    // Bo books Spin from his own page.
    const boId = ((await s.loader.call("users.list", { search: "bo@" }, DEV_OWNER)) as any).users[0].id
    await s.loader.call("bookings.book", { id: 2 }, (await s.loader.need<any>("users").person(boId))!)

    const t = await connect(s.address, anna)
    const init = await rpc(s.address, t.access_token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })
    assert.equal(init.status, 200)
    assert.match(init.body.result.instructions, /Anna/)
    const list = await rpc(s.address, t.access_token, "tools/list")
    assert.deepEqual(list.body.result.tools.map((x: any) => x.name), ["search", "execute", "show"])
    // search lists only the tools opened to users (and to anyone), nothing of the team's.
    const found = (await rpc(s.address, t.access_token, "tools/call", { name: "search", arguments: { query: "" } })).body.result.structuredContent
    const names = found.tools.map((x: any) => x.name).sort()
    assert.deepEqual(names, ["bookings.book", "bookings.class", "bookings.classes", "bookings.mine", "users.me", "users.my_data", "users.rename"])
    assert.ok(!found.skills?.some((x: any) => x.name === "building-plugins"))
    // As Anna: she books Yoga and sees her own booking only.
    const booked = await execute(s.address, t.access_token, `await call("bookings.book", { id: 1 }); return call("bookings.mine", {})`)
    const mine = booked.structuredContent.result
    assert.equal(mine.length, 1)
    assert.equal(mine[0].name, "Yoga")
    // Not hers to do: the team's tools, and other plugins.
    assert.match(JSON.stringify(await execute(s.address, t.access_token, `return call("bookings.rename", { id: 1, name: "x" })`)), /reaches only the tools|not open to users/)
    assert.match(JSON.stringify(await execute(s.address, t.access_token, `return call("notes.list", {})`)), /reaches only|not open to users/)
    assert.match(JSON.stringify(await execute(s.address, t.access_token, `return call("users.list", {})`)), /reaches only|not open to users/)
    assert.equal((await execute(s.address, t.access_token, `return call("users.me", {})`)).structuredContent.result.email, "anna@example.com")

    assert.equal((await execute(s.address, t.access_token, `tools.users.rename({ name: "Anna Smith" })`)).structuredContent.result.name, "Anna Smith")
    // A pass with a changed letter, or none: refused.
    assert.equal((await rpc(s.address, t.access_token.slice(0, -2) + "xx", "tools/list")).status, 401)
    // Blocked: the pass stops working at once.
    await s.loader.call("users.block", { user: "anna@example.com" }, DEV_OWNER)
    assert.equal((await rpc(s.address, t.access_token, "tools/list")).status, 401)
    const other = await connect(s.address, bo)
    assert.equal((await bo.go("/account/agent/disconnect", { client: other.client })).status, 303)
    assert.equal((await rpc(s.address, other.access_token, "tools/list")).status, 401)
  } finally {
    await s.close()
  }
})
