// The sign-in security review: each way in that was found open, tried again so it stays closed.
import assert from "node:assert/strict"
import { test } from "node:test"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { serve } from "../src/dev.ts"
import { Loader } from "../src/loader.ts"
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
