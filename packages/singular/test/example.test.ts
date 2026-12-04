// The Example plugin (examples/suggestions): one of every part, and it passes its own checks in a fresh repo.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { snapshot } from "../src/runtime.ts"
import { sandbox } from "../src/isolate.ts"
import { checkRepo } from "../src/inspect.ts"
import { PKG, repo, rm } from "./helpers.ts"

const EXAMPLE = path.join(PKG, "..", "..", "examples", "suggestions")

test("the Example plugin has every part a plugin can have, and passes check with its own checks", async () => {
  for (const part of ["plugin.json", "views", "migrations", "tools", "triggers", "public", "checks", "seed", "skills"]) assert.ok(fs.existsSync(path.join(EXAMPLE, part)), part)
  const root = repo({}, { people: true, triggers: true, extra: ["base:hosting", "./plugins/suggestions"] })
  fs.cpSync(EXAMPLE, path.join(root, "plugins", "suggestions"), { recursive: true })
  fs.writeFileSync(path.join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3 }))
  const config = JSON.parse(fs.readFileSync(path.join(root, "singular.json"), "utf8"))
  config.runtimes = { "./plugins/suggestions": snapshot(EXAMPLE, root, "application-v1", undefined, true).revision }
  fs.writeFileSync(path.join(root, "singular.json"), JSON.stringify(config))
  try {
    const r = await checkRepo(root, ["suggestions"])
    const p = r.plugins.find((x) => x.name === "suggestions")!
    assert.deepEqual(p.problems, [])
    if (sandbox().ok) assert.ok(p.checks?.ok, p.checks?.output)
    else assert.match(p.checks?.output ?? "", /Plugin checks need the Linux sandbox/)
    assert.equal(p.checks?.files, 1)
  } finally {
    rm(root)
  }
})
