// Public and installed: a plugin's public pages (open only at Anyone with the link and with Sharing outside on), the
// tools strangers may call, private links, 60 calls a minute, the front page; the installable app's manifests, icons
// and worker; the nudge, sent by the vault to a push service; and work accounts, signed in through the vault. Real
// mode, with the vault in the same process and stand-in services on 127.0.0.1.
import assert from "node:assert/strict"
import { createPublicKey, verify } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { serve } from "../src/dev.ts"
import { checkRepo } from "../src/inspect.ts"
import { Loader } from "../src/loader.ts"
import { startVault, vaultClient } from "../src/vault.ts"
import { Browser, manifest, repo, rm, VIEW } from "./helpers.ts"

const PW = "correct horse battery"

const bookings = (more: Record<string, unknown> = {}): Record<string, string> => ({
  "plugin.json": manifest("bookings", { places: { public: { tools: ["slots", "book", "pay"], front: true } }, ...more }),
  "views/list.tsx": VIEW,
  "public/index.tsx": `import { Button, useTool } from "@eliasstravik/singular/kit"
export default function Book() { const s = useTool("bookings.slots"); return <Button className="bg-primary">Book {String(s.data?.length)}</Button> }
`,
  "public/pay.tsx": "export default function Pay() { return <p>Pay</p> }\n",
  "tools/slots.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Free times.", run: () => ["09:00", "10:00"] })
`,
  "tools/book.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Book a time.", input: { type: "object", properties: { at: { type: "string" } }, required: ["at"] },
  run: (i: { at: string }, ctx) => ({ booked: i.at, by: ctx.person.name, via: ctx.via }) })
`,
  "tools/secret.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Members only.", run: () => "for members" })
`,
  "tools/link.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "A private link to pay.", run: (_i, ctx: any) => ctx.links.make("pay", { data: { amount: 5 } }) })
`,
  "tools/pay.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Pay what the link is for.", run: (_i, ctx) => ({ link: ctx.link ?? null }) })
`,
})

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

async function real(port: number, opts: { vault?: { pushHosts?: string[] } } = {}) {
  let vault: { close: () => Promise<void> } | undefined
  if (opts.vault) {
    const keys = fs.mkdtempSync(path.join(os.tmpdir(), "singular-vault-"))
    const v = await startVault({ keyDir: keys, backupsDir: path.join(keys, "b"), token: "t0ken", allow: [], log: () => {}, pushHosts: opts.vault.pushHosts })
    const restore = env({ SINGULAR_VAULT: `http://127.0.0.1:${v.port}`, SINGULAR_VAULT_TOKEN: "t0ken" })
    vault = {
      close: async () => {
        restore()
        await v.close()
        fs.rmSync(keys, { recursive: true, force: true })
      },
    }
  }
  const root = repo({ bookings: bookings() }, { people: true, accounts: !!opts.vault })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins))
  let server = await serve(loader, port)
  const people = loader.need<any>("people")
  const s = {
    root,
    loader,
    people,
    address: server.address,
    /** Stop and start again on the same data, as a new version or a restart does. */
    restart: async () => {
      await server.close()
      await s.loader.stop()
      s.loader = new Loader(root, { mode: "real", log: () => {} })
      await s.loader.start()
      server = await serve(s.loader, port)
    },
    close: async () => {
      await server.close()
      await s.loader.stop()
      await vault?.close()
      rm(root)
    },
  }
  return s
}

async function owner(s: { address: string; people: any }) {
  const b = new Browser(s.address)
  const { link } = await s.people.ownerLink()
  await b.go(link, { email: "elias@acme.example", password: PW })
  const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
  assert.equal((await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })).location, "/")
  return b
}

/** Someone outside: no cookie, calling a public page's tools the way its page does. */
async function outside(address: string, body: Record<string, unknown>, ip?: string) {
  const res = await fetch(`${address}/_ui/public/call`, { method: "POST", headers: { "content-type": "application/json", origin: address, "x-singular": "1", ...(ip ? { "x-test": ip } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, ...(await res.json()) }
}
const page = async (address: string, p: string) => {
  const res = await fetch(address + p, { headers: { accept: "text/html" }, redirect: "manual" })
  return { status: res.status, text: await res.text(), location: res.headers.get("location") }
}

test("public pages open only at Anyone with the link, reach only the tools they name, and take private links", async () => {
  const s = await real(4720)
  try {
    const b = await owner(s)
    // Only people invited: no public page, and no call.
    let p = await page(s.address, "/p/bookings")
    assert.equal(p.status, 404)
    assert.match(p.text, /This page is not available\./)
    assert.equal((await outside(s.address, { plugin: "bookings", tool: "slots" })).message, "This page is not available.")
    // A stranger at the front page is sent to sign in while nothing public answers there.
    assert.match((await page(s.address, "/")).location ?? "", /^\/sign-in/)

    assert.ok((await b.call("members.share_general", { plugin: "bookings", general: "link" })).ok)
    p = await page(s.address, "/p/bookings")
    assert.equal(p.status, 200)
    assert.match(p.text, /"surface":"public"/)
    assert.match(p.text, /"plugin":"bookings","page":"index"/)
    // Its page's code is the public/ file's, built for the browser.
    const js = await (await fetch(`${s.address}/_ui/public/bookings/index.js`)).text()
    assert.match(js, /__singular\.define\("bookings\/public:index"/)
    assert.match(await (await fetch(`${s.address}/_ui/public/bookings.css`)).text(), /bg-primary/)
    // Named for the front page: a stranger at / gets it; a member gets the app.
    assert.match((await page(s.address, "/")).text, /"surface":"public"/)
    assert.match((await b.go("/")).text, /"surface":"web"/)

    // Strangers reach the tools named for public pages, as someone outside, and nothing else.
    const booked = await outside(s.address, { plugin: "bookings", tool: "book", input: { at: "09:00" } })
    assert.deepEqual(booked.result, { booked: "09:00", by: "Someone outside", via: "public" })
    assert.match((await outside(s.address, { plugin: "bookings", tool: "secret" })).message, /not open to people outside/)
    assert.equal((await outside(s.address, { plugin: "members", tool: "list" })).message, "This page is not available.")
    const foreign = await fetch(`${s.address}/_ui/public/call`, { method: "POST", headers: { "content-type": "application/json", origin: "http://evil.example", "x-singular": "1" }, body: "{}" })
    assert.equal(foreign.status, 403)

    // A private link: a public page with a long random part; its tools see what the plugin kept with it.
    const made = (await b.call("bookings.link")).result
    assert.match(made.link, /\/p\/bookings\/pay\/[A-Za-z0-9_-]{43}$/)
    const token = made.link.split("/").pop()
    assert.equal((await page(s.address, new URL(made.link).pathname)).status, 200)
    assert.deepEqual((await outside(s.address, { plugin: "bookings", page: "pay", token, tool: "pay" })).result.link.data, { amount: 5 })
    assert.equal((await page(s.address, "/p/bookings/pay/" + "x".repeat(43))).status, 410)
    assert.equal((await outside(s.address, { plugin: "bookings", page: "pay", token: "y".repeat(43), tool: "pay" })).message, "This link no longer works")

    // Sharing outside off: every public page reads "This page is not available.", and its tools stop answering outside.
    assert.ok((await b.call("members.sharing_outside", { on: false })).ok)
    p = await page(s.address, "/p/bookings")
    assert.equal(p.status, 404)
    assert.match(p.text, /This page is not available\./)
    assert.equal((await outside(s.address, { plugin: "bookings", tool: "slots" })).message, "This page is not available.")
    assert.ok((await b.call("members.sharing_outside", { on: true })).ok)
    assert.equal((await page(s.address, "/p/bookings")).status, 200)

    // At most 60 calls a minute from one address.
    let status = 200
    for (let i = 0; i < 70 && status !== 429; i++) status = (await outside(s.address, { plugin: "bookings", tool: "slots" })).status
    assert.equal(status, 429)
    assert.equal((await page(s.address, "/p/bookings")).status, 429)
    // Counted in the database: a restart does not wipe the count.
    await s.restart()
    assert.equal((await outside(s.address, { plugin: "bookings", tool: "slots" })).status, 429)
    // HEAD answers like GET, without the body.
    const head = await fetch(`${s.address}/p/bookings`, { method: "HEAD" })
    assert.equal(head.status, 429)
    assert.equal((await head.arrayBuffer()).byteLength, 0)
  } finally {
    await s.close()
  }
})

test("check: public pages build, and the tools, accounts and front page they name are the plugin's own", async () => {
  const root = repo({
    shop: {
      "plugin.json": manifest("shop", { places: { public: { tools: ["nope"], accounts: ["bank"], front: true }, app: { view: "missing" } } }),
      "views/list.tsx": VIEW,
      "public/index.tsx": "export default function () { return <div> }\n",
    },
    other: { "plugin.json": manifest("other", { places: { public: { front: true } } }), "views/list.tsx": VIEW },
    loose: { "plugin.json": manifest("loose"), "views/list.tsx": VIEW, "public/index.tsx": "export default () => null\n" },
  }, { people: true })
  try {
    const r = await checkRepo(root)
    const shop = r.plugins.find((p) => p.name === "shop")!.problems.join("\n")
    assert.match(shop, /places\.public\.tools names "nope", and shop has no such tool/)
    assert.match(shop, /places\.public\.accounts names "bank", which is not in its "accounts"/)
    assert.match(shop, /places\.app names the screen "missing"/)
    assert.match(shop, /public\/index: .*\(line 1\)/)
    const other = r.plugins.find((p) => p.name === "other")!.problems.join("\n")
    assert.match(other, /there is no page in public\//)
    assert.match(other, /places\.public\.front needs public\/index\.tsx/)
    assert.match(r.plugins.find((p) => p.name === "loose")!.problems.join("\n"), /public\/ has pages, and places\.public is not set/)
  } finally {
    rm(root)
  }
})

test("the installable app: the whole Singular's manifest, one plugin's page as its own app, icons and the worker", async () => {
  const s = await real(4730)
  try {
    const b = await owner(s)
    const m = await (await fetch(`${s.address}/_ui/app.webmanifest`)).json()
    assert.equal(m.name, "Acme")
    assert.equal(m.display, "standalone")
    assert.equal(m.start_url, "/")
    assert.ok(m.icons.some((i: any) => i.sizes === "512x512" && i.purpose === "maskable"))
    // A plugin's own app: only for someone it is shared with.
    assert.equal((await fetch(`${s.address}/_ui/app/bookings.webmanifest`)).status, 404)
    const pm = JSON.parse((await b.go("/_ui/app/bookings.webmanifest")).text)
    assert.equal(pm.name, "Bookings")
    assert.equal(pm.scope, "/bookings")
    assert.equal(pm.start_url, "/bookings?app=bookings")
    // The page names the app it installs as.
    assert.match((await b.go("/bookings")).text, /<link rel="manifest" href="\/_ui\/app\/bookings\.webmanifest" crossorigin="use-credentials">/)
    assert.match((await b.go("/approvals")).text, /<link rel="manifest" href="\/_ui\/app\.webmanifest"/)
    assert.match((await new Browser(s.address).go("/sign-in")).text, /rel="apple-touch-icon" href="\/_ui\/icon\/app-180\.png"/)
    assert.equal((await b.call("ui.plugin", { plugin: "bookings" })).result.app, true)
    // Icons: PNGs of the asked size, and SVG.
    for (const [name, size] of [["app", 512], ["bookings", 192], ["app", 180]] as const) {
      const png = Buffer.from(await (await fetch(`${s.address}/_ui/icon/${name}-${size}.png`)).arrayBuffer())
      assert.equal(png.subarray(1, 4).toString(), "PNG")
      assert.equal(png.readUInt32BE(16), size)
    }
    assert.match(await (await fetch(`${s.address}/_ui/icon/app.svg`)).text(), /^<svg/)
    const sw = await fetch(`${s.address}/_ui/sw.js`)
    assert.equal(sw.headers.get("service-worker-allowed"), "/")
    assert.match(await sw.text(), /Something is waiting for you/)
  } finally {
    await s.close()
  }
})

/** A stand-in push service: it keeps what it was sent, and answers 201, or 410 for a subscription that is gone. */
async function pushService() {
  const got: { path: string; auth: string; length: number }[] = []
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    got.push({ path: req.url ?? "", auth: String(req.headers.authorization ?? ""), length: Buffer.concat(chunks).length })
    res.writeHead(req.url?.includes("gone") ? 410 : 201)
    res.end()
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  const port = (server.address() as any).port
  return { port, url: `http://127.0.0.1:${port}`, got, close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) }
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20))
}

test("the nudge: an approval waiting sends an empty push, signed by the vault's own key, to the push services only", async () => {
  const push = await pushService()
  const s = await real(4740, { vault: { pushHosts: [`127.0.0.1:${push.port}`] } })
  try {
    const b = await owner(s)
    const n = await b.call("ui.nudges")
    assert.match(n.result.key, /^[A-Za-z0-9_-]{87}$/)
    assert.ok((await b.call("ui.nudge_on", { endpoint: `${push.url}/send/abc` })).ok)
    assert.equal((await b.call("ui.nudges", { endpoint: `${push.url}/send/abc` })).result.here, true)
    const me = (await b.call("members.me")).result
    const approvals = s.loader.need<any>("approvals")
    const person = (id: string) => s.loader.need<any>("people").person(id)
    const ask = async (id: string, about: string) => approvals.ask({ tool: "bookings.book", input: {}, person: await person(id), answeredBy: "self", about })
    await ask(me.id, "Look at this")
    await until(() => push.got.length > 0)
    assert.equal(push.got.length, 1)
    assert.equal(push.got[0]!.path, "/send/abc")
    assert.equal(push.got[0]!.length, 0, "the push carries nothing")
    // Signed with the vault's key, for this push service.
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(push.got[0]!.auth)!
    assert.equal(m[4], n.result.key)
    const raw = Buffer.from(m[4]!, "base64url")
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" })
    assert.ok(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(m[3]!, "base64url")))
    assert.equal(JSON.parse(Buffer.from(m[2]!, "base64url").toString()).aud, push.url)
    // At most one a minute for one person.
    await ask(me.id, "And this")
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(push.got.length, 1)

    // A browser that is gone is forgotten.
    const { result } = await b.call("members.invite", { email: "kaj@acme.example", role: "Member" })
    const kaj = new Browser(s.address)
    await kaj.go(result.link, { name: "Kaj", password: PW })
    assert.ok((await kaj.call("ui.nudge_on", { endpoint: `${push.url}/gone/1` })).ok)
    const kajId = (await kaj.call("members.me")).result.id
    await ask(kajId, "For Kaj")
    await until(() => push.got.length > 1)
    let here = true
    for (let i = 0; i < 50 && here; i++) {
      here = (await kaj.call("ui.nudges", { endpoint: `${push.url}/gone/1` })).result.here
      if (here) await new Promise((r) => setTimeout(r, 20))
    }
    assert.equal(here, false)

    // The vault sends nudges to the browsers' push services only.
    await assert.rejects(vaultClient()!.push("http://169.254.169.254/latest", "mailto:x@y"), /not a browser's push service/)
  } finally {
    await s.close()
    await push.close()
  }
})

/** A stand-in company login: describes itself, sends the person back with a code, and says who they are. */
async function companyLogin(who: { email: string; verified?: boolean; aud?: string }) {
  const nonces = new Map<string, string>()
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x")
    const origin = `http://${req.headers.host}`
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const json = (status: number, v: unknown) => {
      res.writeHead(status, { "content-type": "application/json" })
      res.end(JSON.stringify(v))
    }
    if (url.pathname === "/.well-known/openid-configuration") return json(200, { issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token` })
    if (url.pathname === "/authorize") {
      assert.equal(url.searchParams.get("code_challenge_method"), "S256")
      assert.match(url.searchParams.get("scope")!, /openid email/)
      const code = `code-${nonces.size + 1}`
      nonces.set(code, url.searchParams.get("nonce")!)
      const back = new URL(url.searchParams.get("redirect_uri")!)
      back.searchParams.set("code", code)
      back.searchParams.set("state", url.searchParams.get("state")!)
      res.writeHead(302, { location: back.href })
      return res.end()
    }
    if (url.pathname === "/token") {
      const f = new URLSearchParams(Buffer.concat(chunks).toString())
      if (f.get("client_secret") !== "s3cret-value" || !f.get("code_verifier")) return json(401, { error: "invalid_client" })
      const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url")
      const claims = { iss: origin, aud: who.aud ?? f.get("client_id"), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300, sub: "sara-1", nonce: nonces.get(f.get("code")!), email: who.email, email_verified: who.verified ?? true, name: "Sara Berg" }
      return json(200, { access_token: "at", token_type: "Bearer", id_token: `${enc({ alg: "RS256" })}.${enc(claims)}.sig` })
    }
    json(404, {})
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  const port = (server.address() as any).port
  return { url: `http://127.0.0.1:${port}`, set: (w: typeof who) => Object.assign(who, w), close: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))) }
}

/** Sign in with the work account the way a browser does: to the service and back. */
async function workSignIn(b: Browser, service = "company") {
  const start = await b.go(`/sign-in/work/${service}`)
  assert.equal(start.status, 303, start.text)
  const there = await b.go(start.location)
  assert.equal(there.status, 302)
  return b.go(there.headers.get("location")!)
}

test("work accounts: the owner types the app entry on the vault's page, then people sign in with it, without the second step", async () => {
  const sso = await companyLogin({ email: "elias@acme.example" })
  const s = await real(4750, { vault: {} })
  try {
    const b = await owner(s)
    let w = (await b.call("members.work_accounts")).result
    assert.deepEqual(w.services.map((x: any) => x.state), ["Off", "Off", "Off"])
    assert.equal(w.backAddress, `${s.address}/sign-in/work/back`)
    assert.doesNotMatch((await new Browser(s.address).go("/sign-in")).text, /Continue with/)
    assert.match((await b.call("members.work_setup", { service: "microsoft", directory: "common" })).message ?? "", /directory's own ID/)
    assert.match((await b.call("members.work_setup", { service: "company", issuer: "http://sso.example.com" })).message ?? "", /starts with https/)

    const { result } = await b.call("members.work_setup", { service: "company", issuer: sso.url, title: "Acme SSO" })
    // The app entry goes on the vault's own page, never through Singular's tools.
    const v = new Browser(s.address)
    assert.match((await v.go(result.link)).text, /Its address to send people back to is http:\/\/127\.0\.0\.1:\d+\/sign-in\/work\/back/)
    assert.match((await v.go(result.link, { client_id: "acme-client", client_secret: "s3cret-value" })).text, /Acme SSO sign-in is on/)
    w = (await b.call("members.work_accounts")).result
    assert.equal(w.services.find((x: any) => x.service === "company").state, "On")
    assert.match((await new Browser(s.address).go("/sign-in")).text, /Continue with Acme SSO/)

    // The owner signs in with it: no second step, straight in.
    const e = new Browser(s.address)
    const back = await workSignIn(e)
    assert.equal(back.status, 303, back.text.slice(0, 600))
    assert.equal(back.location, "/")
    assert.equal((await e.call("members.me")).result.email, "elias@acme.example")

    // Someone with an open invitation joins by signing in with it; nobody else gets in.
    await b.call("members.invite", { email: "sara@acme.example", role: "Member" })
    sso.set({ email: "sara@acme.example" })
    const sara = new Browser(s.address)
    assert.equal((await workSignIn(sara)).status, 303)
    const me = (await sara.call("members.me")).result
    assert.equal(me.name, "Sara Berg")
    assert.equal(me.role, "Member")
    sso.set({ email: "stranger@else.example" })
    const x = await workSignIn(new Browser(s.address))
    assert.equal(x.status, 403)
    assert.match(x.text, /Nobody at Acme has the email stranger@else\.example/)
    sso.set({ email: "elias@acme.example", verified: false })
    assert.match((await workSignIn(new Browser(s.address))).text, /has not checked elias@acme\.example as yours/)
    sso.set({ email: "elias@acme.example", verified: true, aud: "someone-else" })
    assert.match((await workSignIn(new Browser(s.address))).text, /was not for this app entry/)
    sso.set({ email: "elias@acme.example", aud: undefined })

    // The answer must come back to the browser that started it.
    const a = new Browser(s.address)
    const start = await a.go("/sign-in/work/company")
    const there = await a.go(start.location)
    const other = await new Browser(s.address).go(there.headers.get("location")!)
    assert.equal(other.status, 400)
    assert.match(other.text, /not started in this browser/)

    // Only the owner changes it; off, its button leaves the sign-in page.
    assert.ok((await b.call("members.work_off", { service: "company" })).ok)
    assert.doesNotMatch((await new Browser(s.address).go("/sign-in")).text, /Continue with/)
    assert.equal((await workSignIn(new Browser(s.address)).catch(() => ({ status: 0 }))).status, 0)
  } finally {
    await s.close()
    await sso.close()
  }
})
