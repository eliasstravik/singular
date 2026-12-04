import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { importJWK, jwtVerify } from "jose"
import { Pusher } from "../src/push.ts"

test("the browser-push token verifies against the advertised public key", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-push-"))
  const fetchBefore = globalThis.fetch
  let authorization = ""
  globalThis.fetch = async (_url, init) => {
    authorization = new Headers(init?.headers).get("authorization") ?? ""
    return new Response(null, { status: 201 })
  }
  try {
    const pusher = new Pusher(dir)
    const at = "https://push.example.test/device"
    const contact = "mailto:team@example.test"
    assert.equal((await pusher.send(at, contact)).status, 201)
    const match = /^vapid t=([^,]+), k=(\S+)$/.exec(authorization)
    assert.ok(match)
    const raw = Buffer.from(match[2]!, "base64url")
    assert.equal(raw[0], 4)
    const publicKey = await importJWK({ kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, "ES256")
    const { payload } = await jwtVerify(match[1]!, publicKey, { algorithms: ["ES256"], audience: new URL(at).origin, subject: contact })
    assert.ok(payload.exp && payload.exp <= Math.floor(Date.now() / 1000) + 43_200)
  } finally {
    globalThis.fetch = fetchBefore
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
