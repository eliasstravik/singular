// The Agent connection: an agent app signs in once as its person (the standard sign-in for agents: it registers
// itself, the person says yes in the browser, PKCE), then uses search, call and show as that person. A send, spend or
// delete waits for the person's yes; Singular runs it once they say it.
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { serve } from "../src/dev.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { Browser, manifest, notesWithDelete, repo, rm, VIEW, walk, write } from "./helpers.ts"

async function dev(port: number) {
  const root = repo({ notes: notesWithDelete() }, { people: true })
  write(root, "plugins/notes", { "skills/notes.md": "# Notes\n\nKeep notes short: one line each. Use notes.add.\n" })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  const server = await serve(loader, port)
  return {
    loader,
    address: server.address,
    close: async () => {
      await server.close()
      await loader.stop()
      rm(root)
    },
  }
}

/** Where an agent app learns how to sign in, as it does: the resource's metadata, then its authorization server's. */
async function discover(address: string, resource = `${address}/mcp`) {
  const prm = await (await fetch(`${new URL(resource).origin}/.well-known/oauth-protected-resource${new URL(resource).pathname}`)).json()
  const issuer = new URL(prm.authorization_servers[0])
  const as = await (await fetch(`${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname.replace(/\/$/, "")}`)).json()
  assert.equal(as.issuer, prm.authorization_servers[0])
  return { prm, as }
}

/** The whole sign-in an agent app does, with a browser that says yes. Returns its tokens. */
async function connect(address: string, browser: Browser, name = "Test app") {
  const { as } = await discover(address)
  const reg = await (await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: name, redirect_uris: ["http://127.0.0.1:33418/callback"], token_endpoint_auth_method: "none" }) })).json()
  assert.ok(reg.client_id, JSON.stringify(reg))
  const verifier = randomBytes(32).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: "http://127.0.0.1:40001/callback", code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: `${address}/mcp` })
  const consent = await walk(browser, `${as.authorization_endpoint}?${q}`)
  assert.equal(consent.status, 200, consent.at.href)
  assert.equal(consent.at.pathname, "/mcp/consent", consent.text.slice(0, 600))
  assert.match(consent.text, /Allow this connection to use .* as you/)
  assert.doesNotMatch(consent.text, /May build plugins|Only Notes|View only/)
  const yes = await browser.go("/mcp/consent", { oauth_query: consent.at.search.slice(1), answer: "allow" })
  assert.equal(yes.status, 303, yes.text)
  const back = new URL(yes.location)
  assert.equal(back.origin + back.pathname, "http://127.0.0.1:40001/callback", "an app on this computer may come back on another port")
  assert.equal(back.searchParams.get("state"), "xyz")
  assert.equal(back.searchParams.get("iss"), as.issuer)
  const code = back.searchParams.get("code")!
  const token = (form: Record<string, string>) => fetch(as.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) })
  const wrong = await token({ grant_type: "authorization_code", code, code_verifier: "x".repeat(43), redirect_uri: back.origin + back.pathname, client_id: reg.client_id })
  assert.equal(wrong.status, 400)
  assert.equal((await wrong.json()).error, "invalid_grant")
  // The code was used up by the wrong try: start again, right this time (the person is asked again).
  const again = await walk(browser, `${as.authorization_endpoint}?${q}`)
  const yes2 = await browser.go("/mcp/consent", { oauth_query: again.at.search.slice(1), answer: "allow" })
  const code2 = new URL(yes2.location).searchParams.get("code")!
  const ok = await token({ grant_type: "authorization_code", code: code2, code_verifier: verifier, redirect_uri: back.origin + back.pathname, client_id: reg.client_id })
  assert.equal(ok.status, 200)
  const tokens = await ok.json()
  assert.equal(tokens.token_type, "Bearer")
  return { ...tokens, client_id: reg.client_id, token }
}

const rpc = async (address: string, access: string, method: string, params: unknown = {}, id: number | null = 1) => {
  const r = await fetch(`${address}/mcp`, { method: "POST", headers: { authorization: `Bearer ${access}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }) })
  return { status: r.status, body: r.status === 200 ? await r.json() : undefined, headers: r.headers }
}
const tool = async (address: string, access: string, name: string, args: unknown) => (await rpc(address, access, "tools/call", { name, arguments: args })).body.result
/** One tool, as an agent runs it: a one-line program in execute. */
const run1 = async (address: string, access: string, a: { tool: string; input?: unknown }) =>
  tool(address, access, "execute", { code: `call(${JSON.stringify(a.tool)}, ${JSON.stringify(a.input ?? null)})` })

test("an agent app signs in once as its person and uses search, execute and show", async () => {
  const s = await dev(4750)
  try {
    // Without signing in: told where to sign in, the standard way.
    const none = await fetch(`${s.address}/mcp`, { method: "POST", body: "{}" })
    assert.equal(none.status, 401)
    assert.equal(none.headers.get("www-authenticate"), `Bearer resource_metadata="${s.address}/.well-known/oauth-protected-resource/mcp"`)
    // The sign-in engine is the authorization server (Better Auth's OAuth provider, in Members).
    const { prm, as } = await discover(s.address)
    assert.deepEqual(prm.authorization_servers, [`${s.address}/sign-in/api`])
    assert.equal(as.registration_endpoint, `${s.address}/sign-in/api/oauth2/register`)
    assert.deepEqual(as.code_challenge_methods_supported, ["S256"])
    assert.equal(as.client_id_metadata_document_supported, true)
    // A return address that is not safe is refused.
    const bad = await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"], token_endpoint_auth_method: "none" }) })
    assert.equal(bad.status, 400)
    // An app elsewhere that named itself: "Let it in?" says where the sign-in goes back to, with a warning.
    {
      const reg = await (await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: ["https://app.elsewhere.example/cb"], token_endpoint_auth_method: "none" }) })).json()
      const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: "https://app.elsewhere.example/cb", code_challenge: "x".repeat(43), code_challenge_method: "S256", state: "s", resource: `${s.address}/mcp` })
      const page = await walk(new Browser(s.address), `${as.authorization_endpoint}?${q}`)
      assert.match(page.text, /you go back to app\.elsewhere\.example\. The app gave itself its name/)
    }

    // In dev the person at the computer is the owner without signing in.
    const t = await connect(s.address, new Browser(s.address))
    const init = await rpc(s.address, t.access_token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })
    assert.equal(init.body.result.protocolVersion, "2025-06-18")
    assert.match(init.body.result.instructions, /You act as You \(Owner\)/)
    assert.equal((await rpc(s.address, t.access_token, "notifications/initialized", {}, null)).status, 202)
    const list = await rpc(s.address, t.access_token, "tools/list")
    assert.deepEqual(list.body.result.tools.map((x: any) => x.name), ["search", "execute", "show"], "an agent sees three tools")
    // A chat app that says it shows MCP Apps gets the page's own tools too, in its session.
    const connectAs = async (capabilities: unknown) => {
      const r = await fetch(`${s.address}/mcp`, { method: "POST", headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities, clientInfo: { name: "x", version: "1" } } }) })
      return r.headers.get("mcp-session-id")!
    }
    const listIn = async (session: string) => {
      const r = await fetch(`${s.address}/mcp`, { method: "POST", headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/json", "mcp-session-id": session }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) })
      return r.status === 200 ? (await r.json()).result.tools.map((x: any) => x.name) : r.status
    }
    assert.deepEqual(await listIn(await connectAs({ extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } })), ["search", "execute", "show", "call", "screen", "opened", "next", "embed"])
    assert.deepEqual(await listIn(await connectAs({})), ["search", "execute", "show"])
    assert.equal(await listIn("not-a-session"), 404, "an ended session says so, and the app connects again")

    const found = (await tool(s.address, t.access_token, "search", { words: "note" })).structuredContent
    assert.ok(found.tools.some((x: any) => x.name === "notes.add" && x.does === "Edit" && x.input.required[0] === "text"))
    assert.ok(found.tools.some((x: any) => x.name === "notes.clear" && x.does === "Delete" && x.asks === undefined))
    // Skills and docs that match, as a name and one line; the whole text only when asked for by name.
    assert.deepEqual(found.skills[0], { name: "notes/notes", about: "Notes: know-how from its maker." })
    assert.ok(found.skills.every((x: any) => x.text === undefined))
    const whole = (await tool(s.address, t.access_token, "search", { read: "notes/notes" })).structuredContent
    assert.match(whole.skill.text, /one line each/)
    assert.match((await tool(s.address, t.access_token, "search", { read: "nope" })).content[0].text, /There is no skill or doc "nope"\. There are: using-singular, singular, docs\//)
    const skill = (await tool(s.address, t.access_token, "search", { words: "refusal" })).structuredContent
    assert.equal(skill.skills[0].name, "using-singular")
    // Words no skill or doc holds bring none of them.
    const ap = (await tool(s.address, t.access_token, "search", { words: "invite" })).structuredContent
    assert.ok(ap.tools.some((x: any) => x.name.startsWith("members.")))
    assert.ok(JSON.stringify(ap).length < 20_000, "no whole texts")
    assert.deepEqual((await tool(s.address, t.access_token, "search", { words: "zebra" })).structuredContent.skills, [])

    const added = await run1(s.address, t.access_token, { tool: "notes.add", input: { text: "From the agent" } })
    assert.equal(added.isError, false)
    assert.equal(added.structuredContent.result.text, "From the agent")
    const typo = await run1(s.address, t.access_token, { tool: "notes.ad", input: {} })
    assert.equal(typo.isError, true)
    assert.equal(typo.structuredContent.error, "no_such_tool")
    assert.deepEqual(typo.structuredContent.detail.closest[0], "notes.add")

    // A delete runs at once, as the person: nothing waits for a yes.
    assert.equal(((await run1(s.address, t.access_token, { tool: "notes.list" })).structuredContent.result as any[]).length, 2)
    const cleared = await run1(s.address, t.access_token, { tool: "notes.clear" })
    assert.equal(cleared.isError, false, cleared.content[0].text)
    assert.deepEqual(cleared.structuredContent.result, { deleted: 2 })
    assert.equal(((await run1(s.address, t.access_token, { tool: "notes.list" })).structuredContent.result as any[]).length, 0)

    // show: a screen, as short text with a link where it cannot be shown in the chat.
    const shown = await tool(s.address, t.access_token, "show", { view: "notes" })
    assert.equal(shown.content[0].text, `Notes, list: shown here where this chat shows screens; else open it at ${s.address}/notes`)

    // The refresh token turns once; used twice, its whole family ends.
    const r1 = await t.token({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id })
    assert.equal(r1.status, 200)
    const t2 = await r1.json()
    assert.equal((await rpc(s.address, t.access_token, "ping")).status, 401, "the old access token ended")
    assert.equal((await rpc(s.address, t2.access_token, "ping")).status, 200)
    assert.equal((await t.token({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id })).status, 400)
    assert.equal((await rpc(s.address, t2.access_token, "ping")).status, 401, "a reused refresh token ends the family")
  } finally {
    await s.close()
  }
})

test("an agent is its person: shares and role are theirs, and removing the person ends the connection", async () => {
  const s = await dev(4760)
  try {
    const owner = (await s.loader.need<any>("people").person("owner"))!
    const inv = (await s.loader.call("members.invite", { email: "kaj@acme.example", role: "Member" }, owner)) as any
    const kajB = new Browser(s.address)
    assert.equal((await kajB.go(inv.link, { name: "Kaj Berg", password: "correct horse battery" })).location, "/")
    const t = await connect(s.address, kajB, "Agent of Kaj")
    const me = (await run1(s.address, t.access_token, { tool: "members.me" })).structuredContent.result
    assert.equal(me.name, "Kaj Berg")
    assert.deepEqual(me.agents.map((a: any) => a.app), ["Agent of Kaj"])

    // Not shared with Kaj: search does not list it, and call says whom to ask.
    const found = (await tool(s.address, t.access_token, "search", { words: "" })).structuredContent
    assert.ok(!found.tools.some((x: any) => x.name.startsWith("notes.")))
    const no = await run1(s.address, t.access_token, { tool: "notes.list" })
    assert.equal(no.isError, true)
    assert.equal(no.structuredContent.error, "not_shared")
    assert.equal(no.structuredContent.message, "Notes is not shared with you. Ask the owner, who made it.")
    // His role is his agent's role.
    assert.equal((await run1(s.address, t.access_token, { tool: "members.invite", input: { email: "x@acme.example", role: "Guest" } })).structuredContent.error, "not_allowed")

    await s.loader.call("members.share_add", { plugin: "notes", member: "kaj@acme.example" }, owner)
    assert.equal((await run1(s.address, t.access_token, { tool: "notes.list" })).isError, false)

    await s.loader.call("members.remove", { member: "kaj@acme.example" }, owner)
    assert.equal((await rpc(s.address, t.access_token, "ping")).status, 401)
    assert.equal((await t.token({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: t.client_id })).status, 400)
  } finally {
    await s.close()
  }
})

test("a member moves their own deal through MCP, and the app sees the same records", async () => {
  const root = repo({ crm: {
    "plugin.json": manifest("crm", { tables: { deals: { members: "own" } } }),
    "views/list.tsx": VIEW,
    "migrations/001-deals.sql": "create table deals (id int primary key, member_id text not null, stage text not null);",
    "tools/create.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does:"Edit", about:"Open a deal.", input:{type:"object",properties:{id:{type:"integer"}},required:["id"]}, run: (i,c) => c.db.one("insert into deals values ($1,$2,'open') returning id",[i.id,c.person.id]) })`,
    "tools/move.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does:"Edit", about:"Move a deal.", input:{type:"object",properties:{id:{type:"integer"},stage:{type:"string",enum:["open","won"]}},required:["id","stage"]},run:(i,c)=>c.db.query("update deals set stage=$2 where id=$1 returning id,stage",[i.id,i.stage]) })`,
    "tools/list.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does:"View",about:"My deals.",run:(_i,c)=>c.db.query("select id,stage from deals order by id") })`,
  } }, { people: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  const server = await serve(loader, 4785)
  try {
    const at = server.address
    const owner = await loader.need<any>("people").person("owner")
    const email = "sales@example.com"
    const inv: any = await loader.call("members.invite", { email, role: "Member" }, owner)
    const b = new Browser(at)
    await b.go(inv.link, { name: "Sales", password: "correct horse battery" })
    await loader.call("members.share_add", { plugin: "crm", member: email }, owner)
    const created = await b.call("crm.create", { id: 1 })
    assert.ok(created.ok, JSON.stringify(created))
    await loader.call("crm.create", { id: 2 }, owner)
    const t = await connect(at, b, "CRM client")
    const move = async (id: number, stage: string) => (await run1(at, t.access_token, { tool: "crm.move", input: { id, stage } })).structuredContent
    assert.deepEqual((await move(1, "won")).result, [{ id: 1, stage: "won" }])
    assert.deepEqual((await move(2, "won")).result, [])
    assert.equal((await move(1, "invalid")).error, "bad_input")
    assert.deepEqual((await b.call("crm.list")).result, [{ id: 1, stage: "won" }])
    await loader.call("members.share_remove", { plugin: "crm", member: email }, owner)
    assert.equal((await move(1, "open")).error, "not_shared")
    assert.ok((await tool(at, t.access_token, "show", { view: "crm" })).isError)
  } finally {
    await server.close()
    await loader.stop()
    rm(root)
  }
})

test("an admin changes the app settings; demotion ends that authority in the open MCP session", async () => {
  const s = await dev(4784)
  try {
    const owner = await s.loader.need<any>("people").person("owner")
    const email = "admin@example.com"
    const invite: any = await s.loader.call("members.invite", { email, role: "Admin" }, owner)
    const b = new Browser(s.address)
    await b.go(invite.link, { name: "Alex", password: "correct horse battery" })
    const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })
    const t = await connect(s.address, b, "Admin client")
    const init = await rpc(s.address, t.access_token, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } })
    const session = init.headers.get("mcp-session-id")!
    const name = "ui.business"
    const change = await run1(s.address, t.access_token, { tool: name, input: { name: "North Shop" } })
    assert.equal(change.isError, false, JSON.stringify(change.structuredContent))
    await s.loader.call("members.set_role", { member: email, role: "Member" }, owner)
    const stale = await fetch(s.address + "/mcp", { method: "POST", headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/json", "mcp-session-id": session }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search", arguments: { words: name } } }) })
    assert.equal(stale.status, 200, "the current role applies inside the existing session")
    assert.ok(!(await stale.json()).result.structuredContent.tools.some((x: any) => x.name === name))
    const found = (await tool(s.address, t.access_token, "search", { words: name })).structuredContent
    assert.ok(!found.tools.some((t: any) => t.name === name))
    assert.equal((await run1(s.address, t.access_token, { tool: name, input: { name: "Changed again" } })).structuredContent.error, "not_allowed")
  } finally { await s.close() }
})

/** One sign-in with the person's choices on the page (ticks), or through a link's address (resource). */
async function signIn(address: string, browser: Browser, o: { ticks?: string[]; resource?: string; name?: string } = {}) {
  const { as } = await discover(address, o.resource)
  const reg = await (await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: o.name ?? "App", redirect_uris: ["http://127.0.0.1:33418/callback"], token_endpoint_auth_method: "none" }) })).json()
  const verifier = randomBytes(32).toString("base64url")
  const q = new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: "http://127.0.0.1:33418/callback", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", resource: o.resource ?? `${address}/mcp` })
  const page = await walk(browser, `${as.authorization_endpoint}?${q}`)
  const yes = await browser.go("/mcp/consent", { oauth_query: page.at.search.slice(1), ...Object.fromEntries((o.ticks ?? []).map((t) => [t, "yes"])), answer: "allow" })
  const code = new URL(yes.location).searchParams.get("code")!
  const r = await fetch(as.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: "http://127.0.0.1:33418/callback", client_id: reg.client_id }) })
  return { page: page.text, ...((await r.json()) as { access_token: string; refresh_token: string }) }
}

test("a pass for an exe.dev VM: a link and a key named after it; a stand-in exe.dev proxy adds the key, and revoking the link ends it", async () => {
  const s = await dev(4797)
  const b = new Browser(s.address)
  // The stand-in for exe.dev's http-proxy integration: the VM's call goes out with the key added on the way.
  let key = ""
  const proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const r = await fetch(`${s.address}${req.url}`, { method: req.method, headers: { "content-type": String(req.headers["content-type"] ?? "application/json"), accept: String(req.headers.accept ?? "*/*"), authorization: `Bearer ${key}` }, body: chunks.length ? Buffer.concat(chunks) : undefined })
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise<void>((ok) => proxy.listen(0, "127.0.0.1", ok))
  const vmAddress = `http://127.0.0.1:${(proxy.address() as any).port}`
  const call = (method: string, params: unknown = {}) =>
    fetch(`${vmAddress}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })
  try {
    assert.equal((await b.call("agent.make_pass", { vm: "Not a VM!" })).error, "bad_input")
    assert.equal((await b.call("agent.make_pass", { vm: "office-vm", days: 400 })).error, "bad_input")
    const made: any = await b.call("agent.make_pass", { vm: "office-vm" })
    assert.ok(made.ok, made.message)
    const p = made.result
    assert.match(p.integration, /^[a-z0-9-]+-office-vm$/)
    assert.equal(p.mcp, `https://${p.integration}.int.exe.xyz/mcp`)
    assert.equal(p.exe, `printf '%s' '${p.key}' | ssh exe.dev integrations add http-proxy --name ${p.integration} --target ${s.address} --bearer=- --attach vm:office-vm`)
    assert.match(p.claude, new RegExp(`^claude mcp add --transport http [a-z0-9-]+ ${p.mcp.replace(/[.]/g, "\\.")}$`))
    assert.equal(Object.values(p.mcpJson.mcpServers as Record<string, { url: string }>)[0]!.url, p.mcp)
    assert.ok(Date.parse(p.endsAt) > Date.now() + 360 * 86_400_000)
    // Listed: its link by the VM's name, its key among the agents signed in.
    const listed: any = (await b.call("agent.connections", {})).result
    assert.ok(listed.links.some((l: any) => l.id === p.link && l.name === "office-vm"))
    assert.ok(listed.connected.some((c: any) => c.id === p.keyId && c.app === "Key: office-vm" && c.link === "office-vm"))
    // The VM sends no key; the proxy adds it, and /mcp answers as the person through the VM's link.
    key = p.key
    const init = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "vm", version: "1" } })
    assert.equal(init.status, 200, await init.clone().text())
    const listedTools = await call("tools/list")
    assert.equal(listedTools.status, 200)
    assert.match(await listedTools.text(), /"execute"/)
    // Revoke the link: the pass ends at once.
    assert.ok((await b.call("agent.revoke", { link: p.link })).ok)
    assert.equal((await call("tools/list")).status, 401)
    const after: any = (await b.call("agent.connections", {})).result
    assert.ok(!after.connected.some((c: any) => c.id === p.keyId))
  } finally {
    await new Promise<void>((ok) => proxy.close(() => ok()))
    await s.close()
  }
})

test("one consent uses the app as the person, even with old form fields; revoking a link ends it at once", async () => {
  const root = repo(
    {
      notes: notesWithDelete(),
      crm: { "plugin.json": manifest("crm"), "views/list.tsx": VIEW, "tools/count.ts": `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "How many customers.", run: async () => 3 })\n`, "tools/add.ts": `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "Edit", about: "Add a customer.", run: async () => "added" })\n` },
    },
    { people: true, extra: ["base:hosting"] },
  )
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  const server = await serve(loader, 4770)
  const at = server.address
  const b = new Browser(at)
  const execute = async (access: string, code: string, path = "/mcp") => {
    const r = await fetch(`${at}${path}`, { method: "POST", headers: { authorization: `Bearer ${access}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code } } }) })
    if (r.status !== 200) return { status: r.status }
    const x = (await r.json()).result
    return x.isError ? x.structuredContent : x.structuredContent.result
  }
  const names = async (access: string, path = "/mcp") => {
    const r = await fetch(`${at}${path}`, { method: "POST", headers: { authorization: `Bearer ${access}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: { words: "" } } }) })
    const x = (await r.json()).result.structuredContent
    return { tools: x.tools.map((t: any) => t.name).sort(), screens: x.screens.map((s: any) => s.view) }
  }
  try {
    const narrow = await signIn(at, b, { ticks: ["build"], name: "Phone" })
    assert.doesNotMatch(narrow.page, /Only Notes|View only|May build plugins/)
    const wide = await signIn(at, b, { name: "Laptop" })
    const all = await names(wide.access_token)
    assert.ok(all.tools.includes("crm.add") && all.tools.includes("notes.clear"))
    assert.ok(all.tools.includes("hosting.set_time_zone"))
    assert.ok(!all.tools.includes("plugins.write_file"))
    assert.equal((await execute(narrow.access_token, `async () => tools.plugins.write_file({ plugin: "crm", path: "x.md", text: "x" })`)).error, "not_allowed")
    assert.equal(await execute(wide.access_token, `async () => tools.crm.add()`), "added")
    const made = (await b.call("agent.make_link", { name: "Office VM" })) as any
    assert.ok(made.ok, made.message)
    assert.equal(made.result.address, `${at}/mcp/l/${made.result.id}`)
    const meta = await fetch(made.result.address, { method: "POST", body: "{}" })
    assert.equal(meta.status, 401)
    assert.match(meta.headers.get("www-authenticate")!, new RegExp(`/.well-known/oauth-protected-resource/mcp/l/${made.result.id}`))
    const pr = await (await fetch(`${at}/.well-known/oauth-protected-resource/mcp/l/${made.result.id}`)).json()
    assert.equal(pr.resource, made.result.address)
    const office = await signIn(at, b, { resource: made.result.address, name: "Office agent" })
    assert.match(office.page, /Allow this connection/)
    assert.doesNotMatch(office.page, /Only Notes/, "a named link has no choices")
    const path = `/mcp/l/${made.result.id}`
    assert.deepEqual((await names(office.access_token, path)).tools, all.tools)
    assert.equal(await execute(office.access_token, `async () => tools.crm.count()`, path), 3)
    assert.equal(await execute(office.access_token, `async () => tools.crm.add()`, path), "added")
    // Its token at another link's address: sign in again, there.
    assert.equal((await execute(office.access_token, `async () => 1`, "/mcp/l/l_someoneelse")).status, 401)
    // The narrow sign-in at the named link's address is refused too.
    assert.equal((await execute(narrow.access_token, `async () => 1`, path)).status, 401)

    // Listed with each link and what it reaches.
    const conn = ((await b.call("agent.connections")) as any).result
    assert.deepEqual(conn.connected.map((c: any) => c.app).sort(), ["Laptop", "Office agent", "Phone"])
    assert.equal(conn.connected.find((c: any) => c.app === "Office agent").link, "Office VM")
    assert.match(conn.connected.find((c: any) => c.app === "Phone").reaches, /every plugin you use/)
    assert.deepEqual(conn.links.map((l: any) => l.name), ["Office VM"])

    // A pre-upgrade grant keeps its original limits, including on an already-issued bearer.
    const internals = loader as any
    const db = internals.toolCtx(internals.entries.get("agent"), DEV_OWNER, {}).db
    await db.query("update links set as_person = false, build = true where id = $1", [made.result.id])
    assert.ok(!(await names(office.access_token, path)).tools.includes("agent.make_link"))
    assert.ok(!(await names(office.access_token, path)).tools.includes("plugins.write_file"))
    assert.ok(!(await names(office.access_token, path)).tools.includes("hosting.set_time_zone"))
    assert.ok((await execute(office.access_token, "async () => tools.plugins.write_file({})", path)).error)

    // The old, hidden way of narrowing a link (plugins, tools, read_only on the link itself) becomes a limited pass:
    // some plugins, view only, carry over as limits; what limits cannot say ends the link. Nothing reaches more.
    await db.query("update links set plugins = '[\"crm\"]'::jsonb, read_only = true where id = $1", [made.result.id])
    await db.query("insert into links (id, name, made_by, tools, as_person) values ('l_oldtools1', 'Old tools', $1, '[\"crm.count\"]'::jsonb, true), ('l_oldview01', 'Old view', $1, null, true)", [DEV_OWNER.id])
    await db.query("update links set read_only = true where id = 'l_oldview01'")
    const sql = fs.readFileSync(new URL("../base/agent/migrations/019-old-link-narrowing.sql", import.meta.url), "utf8")
    for (const statement of sql.replace(/^--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean)) await db.query(statement)
    const rows = await db.query("select id, plugins, tools, read_only, limits, ends_at from links where id = any($1::text[]) order by id", [[made.result.id, "l_oldtools1", "l_oldview01"]])
    const byId = Object.fromEntries(rows.map((r: any) => [r.id, r]))
    assert.deepEqual(byId[made.result.id].limits, { services: ["crm"], viewOnly: ["crm"] })
    assert.equal(byId[made.result.id].ends_at, null)
    assert.ok(byId.l_oldtools1.ends_at && byId.l_oldview01.ends_at, "a link limits cannot describe ends")
    assert.ok(rows.every((r: any) => r.plugins === null && r.tools === null && r.read_only === false))
    assert.equal(await execute(office.access_token, "async () => tools.crm.count()", path), 3)
    assert.ok((await execute(office.access_token, "async () => tools.crm.add()", path)).error)
    assert.ok((await execute(office.access_token, "async () => tools.notes.clear()", path)).error)

    // Revoke: the link ends, and every agent through it, at once.
    assert.ok(((await b.call("agent.revoke", { link: made.result.id })) as any).ok)
    assert.equal((await execute(office.access_token, `async () => 1`, path)).status, 401)
    assert.equal((await execute(office.access_token, `async () => 1`)).status, 401)
    // And one app's sign-in.
    const phone = conn.connected.find((c: any) => c.app === "Phone").id
    assert.ok(((await b.call("agent.revoke", { connection: phone })) as any).ok)
    assert.equal((await execute(narrow.access_token, `async () => 1`)).status, 401)
    assert.equal(await execute(wide.access_token, `async () => 1`), 1, "the others keep working")
  } finally {
    await server.close()
    await loader.stop()
    rm(root)
  }
})

test("skills in the shared format: each with its own name and description from its header, its other files readable (never outside it), listed as resources, checked", async () => {
  const root = repo(
    {
      sales: {
        "plugin.json": manifest("sales"),
        "views/list.tsx": VIEW,
        "skills/pricing/SKILL.md": "---\nname: pricing-rules\ndescription: \"When quoting a price: tiers, discounts and who signs them off.\"\n---\n\n# Pricing\n\nRead reference/tiers.md for the tiers.\n",
        "skills/pricing/reference/tiers.md": "Small: 10. Large: 100.\n",
        "skills/old.md": "# Old notes\n\nCall before noon.\n",
        "skills/broken/notes.md": "no SKILL.md here\n",
      },
    },
    { people: true },
  )
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    await loader.start()
    loader.address = "http://127.0.0.1:4999"
    const c = loader.need("connection")
    let n = 0
    const rpc = async (method: string, params: unknown) => (await c.rpc({ jsonrpc: "2.0", id: ++n, method, params }, DEV_OWNER, {})) as any
    const search = async (args: unknown) => (await rpc("tools/call", { name: "search", arguments: args })).result
    const found = (await search({ words: "price" })).structuredContent.skills
    assert.deepEqual(found[0], { name: "sales/pricing-rules", about: "When quoting a price: tiers, discounts and who signs them off.", files: ["reference/tiers.md"] })
    const all = (await search({})).structuredContent.skills
    assert.equal(all.find((s: any) => s.name === "sales/old").about, "Sales: know-how from its maker.")
    assert.match((await search({ read: "sales/pricing-rules" })).structuredContent.skill.text, /# Pricing/)
    assert.equal((await search({ read: "sales/pricing-rules/reference/tiers.md" })).structuredContent.skill.text, "Small: 10. Large: 100.\n")
    const out = await search({ read: "sales/pricing-rules/../../plugin.json" })
    assert.equal(out.isError, true, "never a file outside the skill's folder")
    // Listed and read as resources, the way agent apps read skills.
    const res = (await rpc("resources/list", {})).result.resources
    assert.ok(res.some((r: any) => r.uri === "skill://sales/pricing-rules" && r.description.startsWith("When quoting")))
    assert.match((await rpc("resources/read", { uri: "skill://sales/pricing-rules" })).result.contents[0].text, /reference\/tiers\.md/)
    assert.ok((await rpc("resources/read", { uri: "skill://sales/nope" })).error)
    // The skills extension (io.modelcontextprotocol/skills): announced, listed with every file and its digest, one by its SKILL.md.
    const listed = (await rpc("skills/list", {})).result.skills
    const pricing = listed.find((k: any) => k.uri === "skill://sales/pricing-rules/SKILL.md")
    assert.equal(pricing.frontmatter.name, "pricing-rules")
    assert.deepEqual(pricing.resources.map((r: any) => r.uri), ["skill://sales/pricing-rules/SKILL.md", "skill://sales/pricing-rules/reference/tiers.md"])
    assert.match(pricing.resources[1].digest, /^sha256:[0-9a-f]{64}$/)
    assert.equal(pricing.resources[1].size, "Small: 10. Large: 100.\n".length)
    assert.ok(listed.some((k: any) => k.uri === "skill://using-singular/SKILL.md"), "the connection's own skill too")
    assert.ok(!listed.some((k: any) => k.uri.startsWith("skill://docs/")), "docs are resources, not skills")
    assert.equal((await rpc("skills/get", { uri: "skill://sales/pricing-rules/SKILL.md" })).result.skill.uri, "skill://sales/pricing-rules/SKILL.md")
    assert.equal((await rpc("skills/get", { uri: "skill://sales/nope/SKILL.md" })).error.code, -32602)
    assert.match((await rpc("resources/read", { uri: "skill://sales/pricing-rules/SKILL.md" })).result.contents[0].text, /# Pricing/)
    assert.equal((await rpc("resources/read", { uri: "skill://sales/pricing-rules/reference/tiers.md" })).result.contents[0].text, "Small: 10. Large: 100.\n")
    assert.deepEqual((await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } })).result.capabilities.extensions, { "io.modelcontextprotocol/skills": {} })
    // Check says what is wrong: a skill folder without its SKILL.md.
    const { skillProblems } = await import("../base/agent/skills.ts")
    assert.deepEqual(skillProblems({ dir: loader.plugins().find((p) => p.name === "sales")!.dir }), ["skills/broken has no SKILL.md: a skill's folder holds its SKILL.md, and its other files beside it."])
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("feedback on Singular: the person's words become a prompt for their agent, to file an issue in the repo the config names; nothing is sent; Activity has it", async () => {
  const fs = await import("node:fs")
  const path = await import("node:path")
  const root = repo({ notes: notesWithDelete() }, { people: true, triggers: true })
  const cfg = path.join(root, "singular.json")
  try {
    const loader = new Loader(root, { mode: "dev", log: () => {} })
    await loader.start()
    loader.address = "http://127.0.0.1:4999"
    try {
      const c = loader.need("connection")
      const run = async (code: string) => (await c.rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code } } }, DEV_OWNER, {})).result
      // With no repo named, it goes to Singular's maker.
      const plain = (await run(`tools.agent.feedback({ text: "The activity page hides old ones." })`)).structuredContent.result
      assert.equal(plain.target, "eliasstravik/singular")
      fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, "utf8")), feedback: "acme/singular-feedback" }, null, 2))
      const r = await run(`tools.agent.feedback({ text: "Let me sort notes by date.\\nThanks!", kind: "idea" })`)
      assert.equal(r.isError, false, r.content[0].text)
      const f = r.structuredContent.result
      assert.equal(f.target, "acme/singular-feedback")
      assert.equal(f.title, "Idea: Let me sort notes by date.")
      assert.match(f.prompt, /gh issue create --repo acme\/singular-feedback/)
      assert.match(f.prompt, /Let me sort notes by date\.\nThanks!/)
      assert.match(f.prompt, /no names, emails, keys or the business's own data/)
      assert.doesNotMatch(f.body, /@/, "no email in the issue")
      assert.match(f.issue, /^https:\/\/github\.com\/acme\/singular-feedback\/issues\/new\?title=Idea/)
      assert.match(f.message, /Nothing was sent/)
      assert.match(f.body, /through their agent/, "an agent's feedback says so")
      const lines = (await loader.call("activity.list", {}, DEV_OWNER)) as any
      assert.ok(JSON.stringify(lines).includes("wrote feedback on Singular"), "Activity has a line")
      assert.equal((await run(`tools.agent.feedback({ text: "  " })`)).isError, true)
    } finally {
      await loader.stop()
    }
  } finally {
    rm(root)
  }
})

test("events to agents: list, subscribe (only to a host an admin allowed), a signed notice per event the link may see, unsubscribe", async () => {
  const http = await import("node:http")
  const { signStandard } = await import("../base/triggers/signature.ts")
  const SECRET = "s3cret-for-the-agent-0123456789"
  const got: { event: string; data: any; ok: boolean }[] = []
  const recv = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks).toString()
    const id = String(req.headers["webhook-id"])
    const want = signStandard(SECRET, id, body, Number(req.headers["webhook-timestamp"]) * 1000)["webhook-signature"]
    const j = JSON.parse(body)
    got.push({ event: j.event, data: j.data, ok: want === req.headers["webhook-signature"] && j.id === id })
    res.writeHead(200)
    res.end()
  })
  await new Promise<void>((r) => recv.listen(0, "127.0.0.1", () => r()))
  const port = (recv.address() as any).port
  const root = repo(
    {
      notes: notesWithDelete(),
      shop: { "plugin.json": manifest("shop"), "views/list.tsx": VIEW, "tools/sell.ts": `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "Edit", about: "Sell.", run: async (_i, ctx) => { await ctx.emit("sold", { item: "hat" }); return "sold" } })\n` },
    },
    { people: true, triggers: true },
  )
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  const until = async (f: () => boolean, what: string) => {
    for (let i = 0; i < 100; i++) {
      if (f()) return
      await new Promise((r) => setTimeout(r, 50))
    }
    throw new Error(`Never: ${what} (${JSON.stringify(got)})`)
  }
  try {
    await loader.start()
    loader.address = "http://127.0.0.1:4999"
    const c = loader.need("connection")
    let n = 0
    const rpc = async (method: string, params: unknown, scope?: unknown) => (await c.rpc({ jsonrpc: "2.0", id: ++n, method, params }, DEV_OWNER, { ...(scope ? { scope } : {}) })) as any
    const run = async (code: string, more: Record<string, unknown> = {}) => (await rpc("tools/call", { name: "execute", arguments: { code, ...more } })).result
    assert.ok((await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } })).result.capabilities.experimental.events)
    const listed = (await rpc("events/list", {})).result.events.map((e: any) => e.name)
    assert.deepEqual(listed, ["job.done", "notes.*", "shop.*"])
    const address = `http://127.0.0.1:${port}/hook`
    // Only a host the owner or an admin allowed, in the browser; never through an agent.
    assert.match((await rpc("events/subscribe", { address, secret: SECRET })).error.message, /not on the list of hosts/)
    assert.equal((await run(`tools.agent.event_hosts({ add: ["127.0.0.1:${port}"] })`)).isError, false)
    await loader.call("agent.event_hosts", { add: [`127.0.0.1:${port}`] }, DEV_OWNER)
    const sub = (await rpc("events/subscribe", { address, secret: SECRET, ttlSeconds: 3600 })).result
    assert.match(sub.id, /^sub_/)
    assert.ok(Date.parse(sub.expiresAt) > Date.now() + 3500_000 && Date.parse(sub.expiresAt) < Date.now() + 3700_000, "it ends by itself")
    // A link that reaches only notes hears nothing of shop.
    const narrow = (await rpc("events/subscribe", { address: `${address}?narrow`, secret: SECRET, events: ["shop.*"] }, { plugins: ["notes"], build: false })).result
    assert.match(narrow.id, /^sub_/)

    await run(`tools.shop.sell()`)
    await until(() => got.some((g) => g.event === "shop.sold"), "a plugin's event")
    await run(`async () => 6 * 7`, { background: true })
    await until(() => got.some((g) => g.event === "job.done"), "a background run done")
    assert.equal(got.find((g) => g.event === "job.done")!.data.result, 42)
    assert.ok(got.every((g) => g.ok), "every notice is signed with the agent's secret")
    assert.equal(got.filter((g) => g.event === "shop.sold").length, 1, "the narrow link did not hear shop")

    assert.equal((await rpc("events/unsubscribe", { id: sub.id })).result.ended, true)
    const before = got.length
    await run(`tools.shop.sell()`)
    await new Promise((r) => setTimeout(r, 400))
    assert.equal(got.length, before, "after unsubscribe, nothing")
  } finally {
    await loader.stop()
    recv.close()
    rm(root)
  }
})

test("what agents are told is true: an empty search names every tool; an agent may start an account; the docs name no tool an agent link refuses", async () => {
  const fs = await import("node:fs")
  const os = await import("node:os")
  const path = await import("node:path")
  const { startVault } = await import("../src/vault.ts")
  const { refused, WHOLE } = await import("../base/agent/scope.ts")
  const { PKG } = await import("./helpers.ts")
  // 50 tools in one plugin, on top of the base's own.
  const many: Record<string, string> = { "plugin.json": manifest("many"), "views/list.tsx": VIEW }
  for (let i = 0; i < 50; i++) many[`tools/t${String(i).padStart(2, "0")}.ts`] = `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "Tool number ${i}. More words after the first line.", run: () => ${i} })\n`
  const root = repo({ many }, { people: true, accounts: true })
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), "singular-vault-"))
  const v = await startVault({ keyDir: keys, backupsDir: path.join(keys, "b"), token: "t0ken", allow: [], log: () => {} })
  const had = { a: process.env.SINGULAR_VAULT, t: process.env.SINGULAR_VAULT_TOKEN }
  process.env.SINGULAR_VAULT = `http://127.0.0.1:${v.port}`
  process.env.SINGULAR_VAULT_TOKEN = "t0ken"
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    await loader.start()
    loader.address = "http://127.0.0.1:4999"
    const c = loader.need<any>("connection")
    const rpc = async (name: string, args: unknown) => (await c.rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, DEV_OWNER, {})).result.structuredContent
    const all = await rpc("search", {})
    const names = all.tools.map((t: any) => t.name)
    for (let i = 0; i < 50; i++) assert.ok(names.includes(`many.t${String(i).padStart(2, "0")}`), `many.t${i} is listed`)
    assert.ok(names.length > 50)
    const one = all.tools.find((t: any) => t.name === "many.t07")
    assert.equal(one.about, "Tool number 7.", "one line each")
    assert.equal(one.input, undefined, "no input shapes in the full list")
    // With words, the best ones with their input.
    assert.ok((await rpc("search", { words: "number" })).tools.length <= 40)

    // accounts.add through an agent: it runs at once and gives the person's sign-in link; the key is typed on the vault's page.
    const done = (await rpc("execute", { code: `tools.accounts.add({ title: "Bookkeeping", kind: "key", address: "https://api.bookkeeping.example", addresses: ["api.bookkeeping.example", "files.bookkeeping.example"] })` })).result
    assert.match(done.link, /\/_vault\//)
    // Removing one runs at once too, as the person.
    const gone = (await rpc("execute", { code: `tools.accounts.remove({ id: "${done.id}" })` })).result
    assert.equal(gone.removed, "Bookkeeping", JSON.stringify(gone))

    // Every tool the agent-facing docs name: one an agent link refuses is named only as the person's own.
    const docs = [path.join(PKG, "base/agent/skill.md"), path.join(PKG, "template/AGENTS.md"), path.join(PKG, "skill/SKILL.md")]
    const tools = new Map(loader.tools().map((t) => [t.name, t.does]))
    for (const f of docs) {
      const text = fs.readFileSync(f, "utf8")
      const paras = text.split(/\n\s*\n|\n- /)
      for (const para of paras)
        for (const m of para.matchAll(/`(?:tools\.)?([a-z]+\.[a-z_]+)[`(]/g)) {
          const t = m[1]!
          if (!tools.has(t)) continue
          if (!refused(WHOLE, t, tools.get(t)!)) continue
          assert.match(para, /never (through )?an agent|own browser|singular call/, `${path.basename(f)} names ${t}, which every agent link refuses: ${para.trim().slice(0, 200)}`)
        }
    }
  } finally {
    await loader.stop()
    await v.close()
    if (had.a === undefined) delete process.env.SINGULAR_VAULT
    else process.env.SINGULAR_VAULT = had.a
    if (had.t === undefined) delete process.env.SINGULAR_VAULT_TOKEN
    else process.env.SINGULAR_VAULT_TOKEN = had.t
    fs.rmSync(keys, { recursive: true, force: true })
    rm(root)
  }
})

test("an app may name itself by its client ID document instead of registering; the vault reads it the Better Auth way", async () => {
  const { createServer } = await import("node:http")
  const { startVault } = await import("../src/vault.ts")
  const { fetchClientDoc } = await import("../src/clientdoc.ts")
  let doc: Record<string, unknown> = {}
  let reads = 0
  const site = createServer((req, res) => {
    reads++
    res.writeHead(req.url?.startsWith("/app.json") ? 200 : 404, { "content-type": "application/json" })
    res.end(JSON.stringify(doc))
  })
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r))
  // The app's document lives at https://app.example/app.json: in this test a stand-in answers for that name, as the
  // vault's docHosts allows (never set on the real one).
  const id = "https://app.example/app.json"
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), "sg-vault-"))
  const vault = await startVault({ keyDir: keys, backupsDir: path.join(keys, "b"), token: "t0ken", allow: [], log: () => {}, docHosts: { "app.example": `http://127.0.0.1:${(site.address() as any).port}` } })
  const had = { v: process.env.SINGULAR_VAULT, t: process.env.SINGULAR_VAULT_TOKEN }
  process.env.SINGULAR_VAULT = `http://127.0.0.1:${vault.port}`
  process.env.SINGULAR_VAULT_TOKEN = "t0ken"
  const s = await dev(4757)
  try {
    const { as } = await discover(s.address)
    assert.equal(as.client_id_metadata_document_supported, true)
    doc = { client_id: id, client_name: "Doc app", redirect_uris: ["http://127.0.0.1:33418/callback"], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }
    const browser = new Browser(s.address)
    const verifier = randomBytes(32).toString("base64url")
    const q = new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: "http://127.0.0.1:33418/callback", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", resource: `${s.address}/mcp` })
    const consent = await walk(browser, `${as.authorization_endpoint}?${q}`)
    assert.equal(consent.status, 200, consent.text.slice(0, 400))
    assert.match(consent.text, /Doc app \(app\.example\) will act as You/, "named with its host: a document cannot pass for another app")
    assert.ok(reads >= 1, "read through the vault, from the stand-in")
    const yes = await browser.go("/mcp/consent", { oauth_query: consent.at.search.slice(1), answer: "allow" })
    const code = new URL(yes.location).searchParams.get("code")!
    const tokens = await (await fetch(as.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: "http://127.0.0.1:33418/callback", client_id: id }) })).json()
    assert.equal(tokens.token_type, "Bearer")
    const listed = await rpc(s.address, tokens.access_token, "tools/list")
    assert.deepEqual(listed.body.result.tools.map((t: any) => t.name), ["search", "execute", "show"])

    // A document naming another ID: not taken, and the page says so.
    doc = { client_id: "https://elsewhere.example/app.json", client_name: "Other", redirect_uris: ["http://127.0.0.1:33418/callback"], token_endpoint_auth_method: "none" }
    const other = new URLSearchParams({ ...Object.fromEntries(q), client_id: "https://app.example/app.json?v=2" })
    const refused = await walk(browser, `${as.authorization_endpoint}?${other}`)
    assert.equal(refused.status, 400, refused.text.slice(0, 300))
    assert.match(refused.text, /This app is not known here/)
    // On the real one only https, and never an address on this machine or its network (Better Auth's transport).
    await assert.rejects(fetchClientDoc("http://app.example/app.json"), /https address/)
    await assert.rejects(fetchClientDoc("https://127.0.0.1/app.json"))
    await assert.rejects(fetchClientDoc("https://localhost/app.json"))
  } finally {
    await s.close()
    site.close()
    if (had.v === undefined) delete process.env.SINGULAR_VAULT
    else process.env.SINGULAR_VAULT = had.v
    if (had.t === undefined) delete process.env.SINGULAR_VAULT_TOKEN
    else process.env.SINGULAR_VAULT_TOKEN = had.t
    await vault.close()
    fs.rmSync(keys, { recursive: true, force: true })
  }
})
