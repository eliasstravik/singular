// Merged means live: the repo's own application code needs no committed pin, a changed migration fails the check
// (not the live start), the box builds on the prebuilt base, the updater rolls back a version that crashes early.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { readConfig } from "../src/config.ts"
import { dockerfile, updaterScript } from "../src/deploy.ts"
import { changedMigrations, checkBase } from "../src/migration-guard.ts"
import { ciWorkflow, updateWorkflow } from "../src/new.ts"
import { ownCode, pinOf, selectRuntime } from "../src/runtime.ts"
import { manifest, repo, rm, write } from "./helpers.ts"

const PIN = "sha256-" + "a".repeat(64)

test("the repo's own application code runs on a pin taken at start; code from outside keeps its committed pin", () => {
  const app = { name: "site", runtime: "application-v1" } as any
  assert.equal(selectRuntime(app, "application-v1", true, true), "application-v1")
  assert.throws(() => selectRuntime(app, "application-v1", true, false), /sha256- pin/)
  assert.equal(selectRuntime(app, PIN, true, false), "application-v1")
  assert.throws(() => selectRuntime(app, undefined, true, true), /application-v1/)
  assert.throws(() => selectRuntime({ name: "p", runtime: "portable-v1" } as any, "application-v1", true, true), /declares portable-v1/)
  assert.equal(pinOf("application-v1"), undefined)
  assert.equal(pinOf(PIN), PIN)

  const root = repo({})
  try {
    write(root, "plugins/site", { "plugin.json": manifest("site", { runtime: "application-v1" }) })
    write(root, "plugins/expenses", { "plugin.json": manifest("expenses", { runtime: "application-v1" }) })
    assert.equal(ownCode(root, path.join(root, "plugins/site"), ["expenses"]), true)
    assert.equal(ownCode(root, path.join(root, "plugins/expenses"), ["expenses"]), false, "added from outside: listed in singular.lock")
    assert.equal(ownCode(root, path.join(root, "node_modules/x"), []), false)
    assert.equal(ownCode(root, path.dirname(root), []), false)
    // A link inside the repo to a folder outside it is not the repo's own code.
    const outside = fs.mkdtempSync(path.join(path.dirname(root), "outside-"))
    fs.symlinkSync(outside, path.join(root, "plugins/linked"))
    assert.equal(ownCode(root, path.join(root, "plugins/linked"), []), false)
    rm(outside)

    const cfg = JSON.parse(fs.readFileSync(path.join(root, "singular.json"), "utf8"))
    cfg.plugins.push("./plugins/site")
    cfg.runtimes = { "./plugins/site": "application-v1" }
    fs.writeFileSync(path.join(root, "singular.json"), JSON.stringify(cfg))
    assert.equal(readConfig(root).runtimes?.["./plugins/site"], "application-v1")
  } finally {
    rm(root)
  }
})

test("a migration changed or removed since the base fails the check; a new one after it passes", () => {
  const root = repo({})
  const g = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: root, stdio: "pipe", encoding: "utf8" }).trim()
  try {
    if (!fs.existsSync(path.join(root, ".git"))) g("init", "-q", "-b", "main")
    write(root, "plugins/notes/migrations", { "001-notes.sql": "create table notes (id text primary key);\n", "002-more.sql": "alter table notes add column t text;\n" })
    g("add", "-A")
    g("commit", "-q", "-m", "base")
    const base = g("rev-parse", "HEAD")
    const dir = path.join(root, "plugins/notes")
    assert.deepEqual(changedMigrations(root, dir, { ref: base, named: true }), [])
    write(root, "plugins/notes/migrations", { "003-new.sql": "alter table notes add column u text;\n" })
    assert.deepEqual(changedMigrations(root, dir, { ref: base, named: true }), [], "a new file is the way to change something")
    write(root, "plugins/notes/migrations", { "001-notes.sql": "-- reworded\ncreate table notes (id text primary key);\n" })
    fs.rmSync(path.join(dir, "migrations/002-more.sql"))
    const lines = changedMigrations(root, dir, { ref: base, named: true })
    assert.equal(lines.length, 2)
    assert.match(lines.join("\n"), /migrations\/001-notes\.sql changed since/)
    assert.match(lines.join("\n"), /migrations\/002-more\.sql is on .* but was removed/)
    assert.deepEqual(changedMigrations(root, dir, undefined), [], "no base: nothing to compare with")
    assert.match(changedMigrations(root, dir, { ref: "f".repeat(40), named: true }).join(""), /could not be compared/, "a named base that is missing fails loudly")
    assert.deepEqual(checkBase(root, { SINGULAR_CHECK_BASE: base }), { ref: base, named: true })
    assert.equal(checkBase(root, { SINGULAR_CHECK_BASE: "0".repeat(40), GITHUB_BASE_REF: "main" }), undefined, "a first push has no before, and a guessed base that is not here is not fetched")
    g("update-ref", "refs/remotes/origin/main", base)
    assert.deepEqual(checkBase(root, { GITHUB_BASE_REF: "main" }), { ref: "origin/main", named: false })
  } finally {
    rm(root)
  }
})

test("the box builds on the prebuilt base: the repo's packages, then its code", () => {
  const d = dockerfile()
  assert.match(d, /^FROM ghcr\.io\/eliasstravik\/singular-base:0\.1$/m)
  assert.ok(d.indexOf("COPY package.json") < d.indexOf("COPY . ./"), "packages install before the code, so a code change reuses the installed layer")
  assert.match(d, /npm ci --prefer-offline/)
  assert.doesNotMatch(d, /^RUN apt-get/m, "the system packages are in the base")
  const ci = ciWorkflow()
  assert.match(ci, /SINGULAR_CHECK_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \}\}/)
})

test("the update workflow runs the checks itself and opens its pull request with a token that starts workflows", () => {
  const w = updateWorkflow()
  assert.match(w, /repository_dispatch:\n\s+types: \[singular-released, singular-next\]/)
  assert.match(w, /SINGULAR_UPDATE_TOKEN/)
  assert.match(w, /npx singular check/)
  assert.match(w, /gh pr merge singular-update --auto/)
})

test("the updater watches a new version in its first minutes and goes back to the old one when it crashes", () => {
  const s = updaterScript()
  assert.match(s, /WATCH_SECONDS:-180/)
  assert.match(s, /RestartCount/)
  assert.match(s, /crashed in its first minutes/)
  // The watch is before the second step: what removes runs only once the new version has stayed up.
  assert.ok(s.indexOf("RestartCount") < s.indexOf("migrate --second-step"))
})
