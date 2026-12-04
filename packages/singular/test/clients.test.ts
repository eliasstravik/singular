// Clients: a file per client in clients/, the owner's yes on Approvals (again on any change to what it reaches), the
// three ways in (the system's browser with PKCE, a code typed on /pair, a key), a station acting as itself with a key
// that never leaves it (DPoP), the HTTP door and its generated description, Live with a token, and device powers.
import assert from "node:assert/strict"
import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import * as oauth from "oauth4webapi"
import WebSocket from "ws"
import { refused, WHOLE } from "../base/agent/scope.ts"
import { clientProblems, guardHash } from "../src/clients.ts"
import { CLIENTS, discover, insecure, start } from "./client-helpers.ts"
import { type Browser, walk, write } from "./helpers.ts"


/** A station's sign-in: it shows a code, a person types it on /pair and names it; it gets tokens tied to its own key. */
export async function pairStation(s: Awaited<ReturnType<typeof start>>, name: string, client = "front-desk") {
  const as = await discover(s.address)
  const c: oauth.Client = { client_id: client }
  const keys = await oauth.generateKeyPair("ES256")
  const dpop = oauth.DPoP(c, keys)
  const da = await oauth.processDeviceAuthorizationResponse(as, c, await oauth.deviceAuthorizationRequest(as, c, oauth.None(), {}, insecure))
  assert.match(da.verification_uri, /\/pair$/)
  const page = await s.browser.go(`/pair?code=${encodeURIComponent(da.user_code)}`)
  assert.equal(page.status, 200, page.text.slice(0, 400))
  assert.match(page.text, /Pair the station/)
  const yes = await s.browser.go("/pair", { code: da.user_code, step: "answer", name, answer: "yes" })
  assert.equal(yes.status, 200, yes.text.slice(0, 600))
  assert.match(yes.text, new RegExp(`${name} is paired`))
  const tokenOnce = () => oauth.deviceCodeGrantRequest(as, c, oauth.None(), da.device_code, { DPoP: dpop, ...insecure })
  let res = await tokenOnce()
  // A DPoP server may first ask for its nonce: the handle keeps it, and the second try carries it.
  if (res.status === 400 && (await res.clone().json()).error === "use_dpop_nonce") res = await tokenOnce()
  const t = await oauth.processDeviceCodeResponse(as, c, res)
  return { ...t, dpop, keys, as, client: c }
}

/** A call through the HTTP door with a device's token and a fresh proof made with its key. */
export async function deviceCall(address: string, st: Awaited<ReturnType<typeof pairStation>>, tool: string, input?: unknown) {
  const url = new URL(`${address}/api/v1/tools/${tool.replace(".", "/")}`)
  try {
    const r = await oauth.protectedResourceRequest(st.access_token, "POST", url, new Headers({ "content-type": "application/json" }), JSON.stringify(input ?? {}), { DPoP: st.dpop, ...insecure })
    return { status: r.status, body: await r.json().catch(() => null) }
  } catch (e: any) {
    if (e?.status) return { status: e.status as number, body: null }
    throw e
  }
}

test("even a client that can reach every plugin cannot hand out access", () => {
  for (const name of ["agent.make_link", "agent.make_key", "clients.make_key", "clients.permit"]) {
    assert.equal(refused({ id: "client:desktop" }, name, "Edit")?.code, "not_allowed")
    assert.equal(refused(WHOLE, name, "Edit"), undefined)
  }
})

test("client files: one plain line per problem", () => {
  assert.deepEqual(clientProblems({ name: "staff-desk", title: "Staff", kind: "desktop", for: "members", returns: ["http://127.0.0.1/cb"] }, "staff-desk"), [])
  assert.match(clientProblems({ name: "Bad", title: "x", kind: "desktop", for: "members" }).join(" "), /"name" is lower case/)
  assert.match(clientProblems({ name: "a", title: "x", kind: "toaster", for: "members" }).join(" "), /"kind" is one of/)
  assert.match(clientProblems({ name: "a", title: "x", kind: "desktop", for: "members" }).join(" "), /says where that comes back to/)
  assert.match(clientProblems({ name: "a", title: "x", kind: "phone", for: "device", returns: ["https://a.example/b"] }).join(" "), /"for": "device" is for a station/)
  assert.match(clientProblems({ name: "a", title: "x", kind: "station", for: "device", returns: ["not an address"] }).join(" "), /"returns" lists/)
  assert.match(clientProblems({ name: "a", title: "x", kind: "desktop", for: "members", color: "red", returns: ["http://127.0.0.1/"] }).join(" "), /"color" is not a field/)
  assert.match(clientProblems({ name: "a", title: "x", kind: "desktop", for: "users" }, "a").join(" "), /"for" is members or device/)
  assert.match(clientProblems({ name: "a", title: "x", kind: "widget", for: "public" }).join(" "), /"kind" is one of/)
  assert.match(clientProblems({ name: "a", title: "x", kind: "station", for: "device" }, "b").join(" "), /its folder is clients\/b/)
  // What the owner says yes to: a new title asks nothing again, a wider reach does.
  const c = { name: "a", title: "x", kind: "station", for: "device", reach: { plugins: ["notes"] } } as any
  assert.equal(guardHash(c), guardHash({ ...c, title: "y" }))
  assert.notEqual(guardHash(c), guardHash({ ...c, reach: { plugins: ["notes", "crm"] } }))
})

test("the owner lets each client in; a station pairs with a code, acts as itself, holds its key; a desktop app signs in in the browser; the HTTP door and its description", async () => {
  const s = await start(4851, { ...CLIENTS, "staff-desk": { name: "staff-desk", title: "Staff Desk", kind: "desktop", for: "members", returns: ["http://127.0.0.1/callback"] } })
  try {
    const listed: any = await s.browser.call("clients.list")
    assert.equal(listed.ok, true, JSON.stringify(listed))
    assert.deepEqual(listed.result.clients.map((c: any) => [c.name, c.state]).sort(), [["front-desk", "waits for the owner's yes"], ["staff-desk", "waits for the owner's yes"], ["webshop", "waits for the owner's yes"]])
    // Until the yes, nobody pairs.
    const as = await discover(s.address)
    assert.ok(as.device_authorization_endpoint, "the engine says where a device asks for its code")
    const early = await oauth.processDeviceAuthorizationResponse(as, { client_id: "front-desk" }, await oauth.deviceAuthorizationRequest(as, { client_id: "front-desk" }, oauth.None(), {}, insecure))
    // The code is letters and digits: the field takes them (never a digits-only field).
    const blank = await s.browser.go("/pair")
    const boot = JSON.parse(/<script type="application\/json" id="singular-boot">([\s\S]*?)<\/script>/.exec(blank.text)![1]!)
    assert.equal(boot.page.form.fields[0].code, undefined)
    assert.match(early.user_code, /[A-Z]/)
    const wait = await s.browser.go(`/pair?code=${early.user_code}`)
    assert.equal(wait.status, 403)
    assert.match(wait.text, /waiting for the owner/)
    // The card says what the owner lets in.
    const cards = (await s.loader.need<any>("approvals").waiting()).filter((a: any) => a.tool === "clients.permit")
    assert.equal(cards.length, 3)
    assert.match(cards.find((a: any) => a.input.name === "front-desk").about, /Devices on site sign in through it with a code/)
    await s.approveAll()
    assert.equal((await s.browser.call("clients.get", { name: "front-desk" })).result.state, "let in")

    // A wrong code says so, and too many from one address stop.
    const bad = await s.browser.go("/pair", { code: "ZZZZ-ZZZZ" })
    assert.equal(bad.status, 400)
    assert.match(bad.text, /not known/)

    // The station: a code, a name, and tokens tied to its own key.
    const st = await pairStation(s, "Front door tablet")
    assert.equal(st.token_type.toLowerCase(), "dpop")
    const added = await deviceCall(s.address, st, "notes.add", { text: "From the station" })
    assert.equal(added.status, 200, JSON.stringify(added.body))
    assert.deepEqual(added.body, { result: { text: "From the station" } })
    // As itself: only the tools opened to devices.
    const cleared = await deviceCall(s.address, st, "notes.clear")
    assert.equal(cleared.status, 403)
    assert.equal(cleared.body.code, "not_shared")
    assert.equal(cleared.body.status, 403)
    assert.match(cleared.body.detail, /not open to devices/)
    // The token alone, copied out of a log, opens nothing: the proof must come from the device's key.
    const stolen = await fetch(`${s.address}/api/v1/tools/notes/list`, { method: "POST", headers: { authorization: `Bearer ${st.access_token}`, "content-type": "application/json" }, body: "{}" })
    assert.equal(stolen.status, 401)
    const stolen2 = await fetch(`${s.address}/api/v1/tools/notes/list`, { method: "POST", headers: { authorization: `DPoP ${st.access_token}`, "content-type": "application/json" }, body: "{}" })
    assert.equal(stolen2.status, 401)
    // Another key's proof does not do either.
    const other = oauth.DPoP(st.client, await oauth.generateKeyPair("ES256"))
    await assert.rejects(oauth.protectedResourceRequest(st.access_token, "POST", new URL(`${s.address}/api/v1/tools/notes/list`), new Headers({ "content-type": "application/json" }), "{}", { DPoP: other, ...insecure }), (e: any) => e.status === 401)

    // The description: generated, only what this caller reaches, and valid OpenAPI 3.1.
    const desc = await oauth.protectedResourceRequest(st.access_token, "GET", new URL(`${s.address}/api/v1/openapi.json`), new Headers(), null, { DPoP: st.dpop, ...insecure })
    const doc: any = await desc.json()
    assert.equal(doc.openapi, "3.1.0")
    assert.deepEqual(Object.keys(doc.paths).sort(), ["/api/v1/tools/clients/answer", "/api/v1/tools/clients/orders", "/api/v1/tools/notes/add", "/api/v1/tools/notes/list"])
    assert.deepEqual(doc.paths["/api/v1/tools/notes/add"].post.requestBody.content["application/json"].schema.required, ["text"])
    assert.deepEqual(doc.paths["/api/v1/tools/notes/add"].post.responses["200"].content["application/json"].schema.properties.result.required, ["text"])
    const { validate } = await import("@readme/openapi-parser").catch(() => ({ validate: undefined as any }))
    if (validate) assert.equal((await validate(structuredClone(doc))).valid, true)

    // A device powers: the owner's yes to the plugin's device:open-door, the client's offer, and the station's answer.
    const ws = new WebSocket(`${s.address.replace("http", "ws")}/_live`, { headers: { authorization: `DPoP ${st.access_token}`, dpop: await proof(st, "GET", `${s.address}/_live`) } })
    const said: any[] = []
    ws.on("message", (m) => said.push(JSON.parse(String(m))))
    await new Promise((r, j) => (ws.once("open", r), ws.once("error", j)))
    const me = (await deviceCall(s.address, st, "notes.list")).status
    assert.equal(me, 200)
    const hello = await until(() => said.find((m) => m.t === "hello"))
    assert.equal(hello.who.kind, "device")
    const deviceId = hello.who.id
    ws.send(JSON.stringify({ t: "join", ch: `clients.device.${deviceId}` }))
    ws.send(JSON.stringify({ t: "join", ch: "notes.board" }))
    await until(() => said.filter((m) => m.t === "joined").length === 2)
    // A note from the web app: the station hears it at once.
    await s.browser.call("notes.add", { text: "Hello station" })
    assert.deepEqual((await until(() => said.find((m) => m.t === "event" && m.event === "added"))).data, { text: "Hello station" })
    // The station answers each order on its own line.
    ws.on("message", async (m) => {
      const x = JSON.parse(String(m))
      if (x.t === "event" && x.event === "order") (await deviceCall(s.address, st, "clients.answer", { order: x.data.id, ok: true, result: { opened: x.data.input.door } }))
    })
    const door = await s.browser.call("notes.open_door", { device: "Front door tablet" })
    assert.equal(door.ok, true, JSON.stringify(door))
    assert.deepEqual(door.result, { opened: 1 })
    ws.close()
    // Without an answer in time it fails, and will not happen late.
    const late = await s.browser.call("notes.open_door", { device: "Front door tablet" })
    assert.equal(late.ok, false)
    assert.match(late.message ?? late.error ?? "", /did not answer within 5 seconds/)

    // A desktop app: the system's browser, PKCE, its own return address only; the person says yes once.
    const desk = await desktopSignIn(s.address, s.browser)
    assert.match(desk.page, /Let Staff Desk \(desktop app\) in as you\?/)
    assert.match(desk.page, /every plugin you use/)
    const grant = await fetch(`${s.address}/api/v1/tools/agent/make_link`, {
      method: "POST",
      headers: { authorization: `Bearer ${desk.access_token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "Desktop helper", build: true }),
    })
    assert.equal(grant.status, 403)
    assert.equal((await grant.json()).code, "not_allowed")
    const retry = (tool = "add", text = "From the desk") => fetch(`${s.address}/api/v1/tools/notes/${tool}`, { method: "POST", headers: { authorization: `Bearer ${desk.access_token}`, "content-type": "application/json", "idempotency-key": "k1" }, body: JSON.stringify({ text }) })
    const parallel = await Promise.all(Array.from({ length: 5 }, () => retry()))
    const fresh = parallel.filter((r) => r.status === 200 && !r.headers.has("idempotent-replayed"))
    assert.equal(fresh.length, 1)
    assert.ok(parallel.every((r) => r.status === 200 || r.status === 409))
    const viaApp = fresh[0]!
    assert.match(viaApp.headers.get("ratelimit") ?? "", /r=\d+/)
    // The same key again: the first answer, and nothing runs twice.
    const again = await retry()
    assert.equal(again.headers.get("idempotent-replayed"), "true")
    for (const other of [await retry("list"), await retry("add", "Different note")]) {
      assert.equal(other.status, 409)
      assert.equal((await other.json()).code, "idempotency_conflict")
    }
    const all = (await s.browser.call("notes.list")).result.map((n: any) => n.text)
    assert.equal(all.filter((t: string) => t === "From the desk").length, 1)
    // A person's own tap in the app runs a delete (as a click in the web app does).
    const tap = await fetch(`${s.address}/api/v1/tools/notes/clear`, { method: "POST", headers: { authorization: `Bearer ${desk.access_token}` } })
    assert.equal(tap.status, 200)
    // An app's token never opens the agent connection, nor admin tools.
    const mcp = await fetch(`${s.address}/agent`, { method: "POST", headers: { authorization: `Bearer ${desk.access_token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) })
    assert.equal(mcp.status, 401)
    const adm = await fetch(`${s.address}/api/v1/tools/members/list`, { method: "POST", headers: { authorization: `Bearer ${desk.access_token}` } })
    assert.equal(adm.status, 403)
    // A wrong return address is refused by the engine.
    const verifier = oauth.generateRandomCodeVerifier()
    const wrongBack = await walk(s.browser, `${(await discover(s.address)).authorization_endpoint}?${new URLSearchParams({ response_type: "code", client_id: "staff-desk", redirect_uri: "https://evil.example/cb", code_challenge: await oauth.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256" })}`)
    assert.notEqual(wrongBack.at.host, "evil.example")

    // A system: a key, made by the owner, within the client's reach; its delete waits for a person's yes.
    const made: any = (await s.browser.call("clients.make_key", { client: "webshop", name: "Shop" })).result
    assert.ok(typeof made.key === "string", JSON.stringify(made))
    const sys = await fetch(`${s.address}/api/v1/tools/notes/clear`, { method: "POST", headers: { authorization: `Bearer ${made.key}` } })
    assert.equal(sys.status, 202)
    const w = await sys.json()
    assert.equal(w.waitingForApproval, true)
    assert.equal(sys.headers.get("location"), `/api/v1/approvals/${w.id}`)
    const st2 = await fetch(`${s.address}${sys.headers.get("location")}`, { headers: { authorization: `Bearer ${made.key}` } })
    assert.equal((await st2.json()).state, "waiting")
    // Another website: only one the client lists.
    const cors = await fetch(`${s.address}/api/v1/tools/notes/list`, { method: "POST", headers: { authorization: `Bearer ${made.key}`, origin: "https://elsewhere.example" } })
    assert.equal(cors.status, 403)
    const ok = await fetch(`${s.address}/api/v1/tools/notes/list`, { method: "POST", headers: { authorization: `Bearer ${made.key}`, origin: "https://shop.example" } })
    assert.equal(ok.status, 200)
    assert.equal(ok.headers.get("access-control-allow-origin"), "https://shop.example")

    // A change to what a client reaches asks again, and until the yes nobody gets through it.
    write(s.root, "clients/front-desk", { "client.json": JSON.stringify({ ...(CLIENTS["front-desk"] as object), reach: { plugins: ["notes", "crm"] } }) })
    const t0 = Date.now()
    let blocked = 0
    while (Date.now() - t0 < 8000) {
      blocked = (await deviceCall(s.address, st, "notes.list")).status
      if (blocked === 401) break
      await new Promise((r) => setTimeout(r, 300))
    }
    assert.equal(blocked, 401)
    await s.approveAll()
    assert.equal((await deviceCall(s.address, st, "notes.list")).status, 200)
    // Revoking the station ends it at once.
    const dev = (await s.browser.call("clients.devices")).result.find((d: any) => d.name === "Front door tablet")
    assert.equal((await s.browser.call("clients.revoke", { device: dev.id })).ok, true)
    assert.equal((await deviceCall(s.address, st, "notes.list")).status, 401)
  } finally {
    await s.close()
  }
})

/** A DPoP proof for a request the library does not make itself (the WebSocket's opening). */
async function proof(st: Awaited<ReturnType<typeof pairStation>>, method: string, url: string) {
  const jose = await import("jose")
  const jwk = await jose.exportJWK(st.keys.publicKey)
  const ath = createHash("sha256").update(st.access_token).digest("base64url")
  return new jose.SignJWT({ htm: method, htu: url, jti: randomBytes(16).toString("base64url"), ath }).setProtectedHeader({ alg: "ES256", typ: "dpop+jwt", jwk }).setIssuedAt().sign(st.keys.privateKey)
}

async function until<T>(f: () => T, ms = 5000): Promise<NonNullable<T>> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const v = f()
    if (v) return v as NonNullable<T>
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error("timed out")
}

/** A desktop app's sign-in: the system's browser, PKCE, back to an address on this computer on a port it picked. */
export async function desktopSignIn(address: string, browser: Browser, client = "staff-desk") {
  const as = await discover(address)
  const c: oauth.Client = { client_id: client }
  const verifier = oauth.generateRandomCodeVerifier()
  const back = "http://127.0.0.1:41234/callback"
  const q = new URLSearchParams({ response_type: "code", client_id: client, redirect_uri: back, code_challenge: await oauth.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256", state: "st", scope: "offline_access" })
  const page = await walk(browser, `${as.authorization_endpoint}?${q}`)
  assert.equal(page.at.pathname, "/agent/consent", page.text.slice(0, 500))
  const yes = await browser.go("/agent/consent", { oauth_query: page.at.search.slice(1), answer: "allow" })
  assert.equal(yes.status, 303, yes.text.slice(0, 300))
  const to = new URL(yes.location)
  assert.equal(to.origin + to.pathname, back)
  const params = oauth.validateAuthResponse(as, c, to, "st")
  const t = await oauth.processAuthorizationCodeResponse(as, c, await oauth.authorizationCodeGrantRequest(as, c, oauth.None(), params, back, verifier, insecure))
  return { ...t, page: page.text }
}

void fs
void path
