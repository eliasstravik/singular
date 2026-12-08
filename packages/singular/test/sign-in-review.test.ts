// The sign-in security review: each way in that was found open, tried again so it stays closed.
import assert from "node:assert/strict"
import http from "node:http"
import { test } from "node:test"
import WebSocket from "ws"
import { refused, WHOLE } from "../base/agent/scope.ts"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { serve } from "../src/dev.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { Browser, manifest, notes, repo, rm, VIEW } from "./helpers.ts"

const PW = "correct horse battery"
const keyOf = (html: string) => /Or type this key: ([A-Z2-7 ]+)</.exec(html)![1]!.replace(/ /g, "")

async function real(port: number) {
  const root = repo({ notes: notes() }, { people: true, extra: ["base:mail"] })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins))
  const server = await serve(loader, port)
  const people = loader.need<any>("people")!
  const close = async () => {
    await server.close()
    await loader.stop()
    rm(root)
  }
  return { root, loader, people, address: server.address, close }
}

test("a password alone (the code still to come) cannot add a passkey, list or remove them", async () => {
  const s = await real(4870)
  try {
    const b = new Browser(s.address)
    const { link } = await s.people.ownerLink()
    await b.go(link, { email: "elias@acme.example", password: PW })
    const key = keyOf((await b.go("/sign-in/setup")).text)
    assert.equal((await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })).location, "/")
    s.loader.address = s.address.replace("127.0.0.1", "localhost")
    const jar = (x: Browser) => [...x.jar].map(([k, v]) => `${k}=${v}`).join("; ")
    // Fully signed in: the ceremony answers.
    assert.equal((await fetch(`${s.address}/sign-in/api/passkey/generate-register-options`, { headers: { cookie: jar(b) } })).status, 200)
    // Someone with the password only: the session waits for the code, and makes no passkey.
    const x = new Browser(s.address)
    assert.match((await x.go("/sign-in", { email: "elias@acme.example", password: PW })).location!, /^\/sign-in\/second/)
    for (const [p, method] of [["/passkey/generate-register-options", "GET"], ["/passkey/verify-registration", "POST"], ["/passkey/list-user-passkeys", "GET"], ["/passkey/delete-passkey", "POST"], ["/passkey/update-passkey", "POST"]] as const) {
      const r = await fetch(`${s.address}/sign-in/api${p}`, { method, headers: { cookie: jar(x), "content-type": "application/json", origin: s.loader.address }, ...(method === "POST" ? { body: JSON.stringify({ id: "x", name: "x", response: {} }) } : {}) })
      assert.equal(r.status, 401, `${p} answered ${r.status}`)
    }
    // Signing in with a passkey still needs no session.
    assert.notEqual((await fetch(`${s.address}/sign-in/api/passkey/generate-authenticate-options`)).status, 401)
  } finally {
    await s.close()
  }
})

test("an agent never reads caught mail (reset links, invitations, codes) nor the mail events secret", () => {
  for (const tool of ["mail.mailbox", "mail.events_secret"]) {
    assert.ok(refused({ id: "l_wide", name: "Office VM" }, tool, "View"), `${tool} through a pass`)
    assert.ok(refused({ grant: { id: "t_1" } }, tool, "View"), `${tool} through an app's sign-in`)
    assert.equal(refused(WHOLE, tool, "View"), undefined, "the person's own reach keeps it")
  }
  // What an owner's agent may still see of Mail: how it stands.
  assert.equal(refused({ id: "l_wide" }, "mail.status", "View"), undefined)
  assert.equal(refused({ id: "l_wide" }, "mail.outbox", "View"), undefined)
})

test("a pass's limits hold for a tool that was not listed when the call came (its plugin reloading)", async () => {
  const root = repo({ notes: notes() }, { people: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  loader.address = "http://127.0.0.1:4998"
  try {
    const run = async (code: string, scope: object) => (await loader.need("connection").rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code } } }, DEV_OWNER, { scope })).result
    const viewOnly = { id: "view-1", name: "Viewer", readOnly: true }
    const add = 'return await tools.notes.add({ text: "through a view-only pass" })'
    assert.match(JSON.stringify(await run(add, viewOnly)), /only views/)
    // Notes reloading: for a moment its tools are not listed, and the call waits for the reload to end.
    const e = (loader as any).entries.get("notes")
    e.state = "reloading"
    let done!: () => void
    ;(loader as any).reloading.set("notes", new Promise<void>((r) => (done = r)).then(() => { e.state = "running" }))
    const out = run(add, viewOnly)
    await new Promise((r) => setTimeout(r, 200))
    done()
    ;(loader as any).reloading.delete("notes")
    assert.match(JSON.stringify(await out), /only views/)
    const left = (await loader.call("notes.list", {}, DEV_OWNER)) as any[]
    assert.ok(!JSON.stringify(left).includes("through a view-only pass"), "nothing was added")
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("a member hears a plugin's live channel only when the plugin is shared with them", async () => {
  const board = {
    "plugin.json": manifest("board"),
    "views/list.tsx": VIEW,
    "channels/room.ts": `import { channel } from "@eliasstravik/singular"\nexport default channel({ who: ["members"] })\n`,
  }
  const root = repo({ board }, { people: true, live: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  assert.ok((await loader.start()).plugins.every((p) => p.state === "running"))
  const server = await serve(loader, 4872)
  const open: { close: () => void }[] = []
  try {
    const people = loader.need<any>("people")!
    const b = new Browser(server.address)
    await b.go((await people.ownerLink()).link, { email: "elias@acme.example", password: PW })
    await b.go("/sign-in/setup", { code: codeAt(keyOf((await b.go("/sign-in/setup")).text), stepNow()) })
    const owner = (await people.person("elias@acme.example"))!
    const inv = (await loader.call("members.invite", { email: "kaj@acme.example", role: "Member" }, owner)) as any
    const kaj = new Browser(server.address)
    assert.equal((await kaj.go(inv.link, { name: "Kaj", password: PW })).status, 303)
    const cookie = (x: Browser) => [...x.jar].map(([k, v]) => `${k}=${v}`).join("; ")
    const join = async (who: Browser) => {
      const ws = new WebSocket(`${server.address.replace(/^http/, "ws")}/_live`, { headers: { origin: server.address, cookie: cookie(who) } })
      open.push(ws)
      const said: any[] = []
      ws.on("message", (raw) => said.push(JSON.parse(String(raw))))
      await new Promise((r, no) => (ws.once("open", r), ws.once("error", no)))
      ws.send(JSON.stringify({ t: "join", ch: "board.room" }))
      for (let i = 0; i < 100 && !said.some((m) => m.ch === "board.room"); i++) await new Promise((r) => setTimeout(r, 20))
      return said.find((m) => m.ch === "board.room")
    }
    // Board starts private to its maker (the owner): Kaj is not shared on it, so its line is not his either.
    await assert.rejects(loader.call("board.anything", {}, (await people.person("kaj@acme.example"))!))
    assert.equal((await join(kaj)).t, "refused")
    assert.equal((await join(b)).t, "joined")
    await loader.call("members.share_add", { plugin: "board", member: "kaj@acme.example" }, owner)
    assert.equal((await join(kaj)).t, "joined")
  } finally {
    for (const o of open) o.close()
    await server.close()
    await loader.stop()
    rm(root)
  }
})

test("an address written as another host's (//host/… or http://host/…) never sends a request elsewhere", async () => {
  const hits: string[] = []
  const stand = (name: string) => http.createServer((req, res) => (hits.push(`${name} ${req.url}`), res.end(name)))
  const vault = stand("vault")
  const elsewhere = stand("elsewhere")
  const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as any).port)))
  const [vp, ep] = [await listen(vault), await listen(elsewhere)]
  const had = process.env.SINGULAR_VAULT
  process.env.SINGULAR_VAULT = `http://127.0.0.1:${vp}`
  const root = repo({ notes: notes() }, { people: true, accounts: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  const server = await serve(loader, 4874)
  try {
    const raw = (target: string) =>
      new Promise<{ status: number; body: string }>((ok, no) => {
        const r = http.request({ host: "127.0.0.1", port: 4874, path: target, method: "GET", headers: { host: `127.0.0.1:4874` } }, (res) => {
          let body = ""
          res.on("data", (c) => (body += c))
          res.on("end", () => ok({ status: res.statusCode!, body }))
        })
        r.on("error", no)
        r.end()
      })
    // The vault's own pages still pass through.
    assert.equal((await raw("/_vault/link/abc")).body, "vault")
    for (const target of [`//127.0.0.1:${ep}/_vault/link/abc`, `http://127.0.0.1:${ep}/_vault/link/abc`]) {
      const r = await raw(target)
      assert.notEqual(r.body, "elsewhere", target)
      assert.equal(r.status, 400, target)
    }
    assert.ok(!hits.some((h) => h.startsWith("elsewhere")), hits.join(", "))
  } finally {
    if (had === undefined) delete process.env.SINGULAR_VAULT
    else process.env.SINGULAR_VAULT = had
    await server.close()
    await loader.stop()
    vault.close()
    elsewhere.close()
    rm(root)
  }
})
