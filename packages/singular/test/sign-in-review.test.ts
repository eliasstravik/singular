// The sign-in security review: each way in that was found open, tried again so it stays closed.
import assert from "node:assert/strict"
import { test } from "node:test"
import { refused, WHOLE } from "../base/agent/scope.ts"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { serve } from "../src/dev.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { Browser, notes, repo, rm } from "./helpers.ts"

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
