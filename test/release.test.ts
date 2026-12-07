// The release workflow's script: the version raised by 0.0.1 everywhere at once, the changelog's entry from the merged
// pull requests, and no release when nothing that ships changed. Tried on a throwaway copy of the repo's version files.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { bump, entry, plan, raise } from "../scripts/release.ts"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const FILES = [
  "plugin.json",
  ".claude-plugin/plugin.json",
  ".codex-plugin/plugin.json",
  "package-lock.json",
  "packages/singular/package.json",
  "packages/singular/CHANGELOG.md",
  "packages/client/package.json",
  "packages/create-singular-app/package.json",
  "packages/create-singular/package.json",
]

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-release-"))
  for (const f of FILES) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f))
  }
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim()
  git("init", "-q", "-b", "main")
  git("config", "user.email", "test@example.com")
  git("config", "user.name", "Test")
  git("add", "-A")
  git("commit", "-q", "-m", "Release")
  const v = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8")).version
  git("tag", `v${v}`)
  const merge = (file: string, title: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), title)
    git("add", "-A")
    git("commit", "-q", "-m", title)
  }
  return { dir, v, merge, git }
}

const json = (dir: string, f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))

test("0.0.1 at a time, never a minor or a major", () => {
  assert.equal(raise("0.1.21"), "0.1.22")
  assert.equal(raise("0.1.9"), "0.1.10")
  assert.throws(() => raise("0.1.21-beta.1"))
})

test("nothing that ships changed: no release", () => {
  const { dir, v, merge } = scratch()
  merge("README.md", "Docs (#16)")
  merge("packages/singular/test/a.test.ts", "A test (#17)")
  merge("packages/singular/CHANGELOG.md", "A note (#18)")
  const p = plan(dir)
  assert.equal(p.ships, false)
  assert.equal(p.last, v)
})

test("merges close together ship as one version, every copy raised, the titles in the changelog", () => {
  const { dir, v, merge, git } = scratch()
  merge("packages/singular/src/a.ts", "Fix the sign-in page (#16)")
  merge("packages/client/src/b.ts", "Faster pairing (#17)")
  const next = raise(v)
  assert.deepEqual(plan(dir), { last: v, next, since: `v${v}`, ships: true, titles: ["Fix the sign-in page (#16)", "Faster pairing (#17)"] })
  bump(dir, "2026-12-08")
  for (const f of ["plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "packages/singular/package.json", "packages/client/package.json", "packages/create-singular-app/package.json", "packages/create-singular/package.json"]) {
    assert.equal(json(dir, f).version, next, f)
  }
  assert.equal(json(dir, "packages/create-singular/package.json").dependencies["@eliasstravik/singular"], next)
  const lock = json(dir, "package-lock.json")
  for (const p of ["singular", "client", "create-singular-app", "create-singular"]) assert.equal(lock.packages[`packages/${p}`].version, next)
  assert.equal(lock.packages["packages/create-singular"].dependencies["@eliasstravik/singular"], next)
  const log = fs.readFileSync(path.join(dir, "packages/singular/CHANGELOG.md"), "utf8")
  assert.ok(log.includes(`## [Unreleased]\n\n## [${next}] - 2026-12-08\n\n- Fix the sign-in page (#16)\n- Faster pairing (#17)\n`), log.slice(0, 600))
  // A note that waited under Unreleased (this repo's own, copied in) goes in the same entry, before the version below.
  assert.ok(log.indexOf(`## [${next}]`) < log.indexOf(`## [${v}]`), log.slice(0, 600))
  // Only the version lines changed, nothing else in those files (create-singular also names the framework's version).
  for (const line of git("diff", "--numstat").split("\n")) {
    if (line.endsWith("CHANGELOG.md")) continue
    const want = line.endsWith("package-lock.json") ? 5 : line.endsWith("create-singular/package.json") ? 2 : 1
    assert.match(line, new RegExp(`^${want}\t${want}\t`), line)
  }
})

test("notes written under Unreleased stay, below the titles", () => {
  const log = "# Changelog\n\n## [Unreleased]\n\n- A longer note.\n\n## [0.1.21] - 2026-12-07\n\n- Old.\n"
  assert.equal(entry(log, "0.1.22", "2026-12-08", ["Fix (#16)"]), "# Changelog\n\n## [Unreleased]\n\n## [0.1.22] - 2026-12-08\n\n- Fix (#16)\n\n- A longer note.\n\n## [0.1.21] - 2026-12-07\n\n- Old.\n")
})

test("release commits are not listed as changes", () => {
  const { dir, merge } = scratch()
  merge("packages/singular/src/a.ts", "Release 0.1.99")
  merge("packages/singular/src/b.ts", "Fix (#18)")
  assert.deepEqual(plan(dir).titles, ["Fix (#18)"])
})
