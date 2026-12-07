// A migration runs once: a running Singular refuses to start a plugin whose migration file changed after it ran
// (base/storage, sameMigration). Even a comment counts. Every base migration's bytes are frozen here; a new one is
// added to base-migrations.json with its SHA-256, and an old one never changes (put the change in a new file).
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"

const base = path.join(import.meta.dirname, "../base")
const frozen: Record<string, string> = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "base-migrations.json"), "utf8"))

test("no base migration changes after it shipped", () => {
  const now: Record<string, string> = {}
  for (const d of fs.readdirSync(base)) {
    const dir = path.join(base, d, "migrations")
    if (!fs.existsSync(dir)) continue
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".sql"))) now[`${d}/${f}`] = createHash("sha256").update(fs.readFileSync(path.join(dir, f), "utf8")).digest("hex")
  }
  for (const [f, sha] of Object.entries(frozen)) assert.equal(now[f], sha, `base/${f.replace("/", "/migrations/")} changed or went away: a migration runs once, so put the change in a new file.`)
  for (const f of Object.keys(now)) assert.ok(frozen[f], `base/${f.replace("/", "/migrations/")} is new: add it with its SHA-256 to test/base-migrations.json.`)
})
