import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { main } from "../src/cli.ts"

test("new uses npm's mirror and reports an installation failure", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-mirror-"))
  const settings = { "npm_config_@eliasstravik:registry": "http://127.0.0.1:1/mirror/", npm_config_offline: "true" }
  const old = Object.fromEntries([...Object.keys(settings), "SINGULAR_REGISTRY", "SINGULAR_VENDOR"].map((key) => [key, process.env[key]]))
  delete process.env.SINGULAR_REGISTRY
  delete process.env.SINGULAR_VENDOR
  Object.assign(process.env, settings)
  let output = ""
  try {
    const code = await main(["new", "acme", "--json"], { cwd: dir, write: (text) => { output += text } })
    assert.equal(code, 1)
    const created = JSON.parse(output)
    assert.equal(created.ok, false)
    assert.match(created.message, /npm/)
    assert.equal(created.next, undefined)
    const npmrc = fs.readFileSync(path.join(dir, "acme", ".npmrc"), "utf8")
    assert.equal(npmrc, "@eliasstravik:registry=http://127.0.0.1:1/mirror/\n")
  } finally {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
