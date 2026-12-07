// The test runner's own checks: splitting the suite must never leave a file out, and a run of nothing must fail.
import assert from "node:assert/strict"
import { test } from "node:test"
import { runFiles, shares, testFiles, testsRan } from "../scripts/test-shard.ts"

test("the shares cover every test file exactly once, at any count", () => {
  const all = testFiles()
  assert.ok(all.length > 20, `found only ${all.length} test files`)
  assert.ok(all.includes("test/test-shard.test.ts"))
  for (const n of [1, 2, 4, 7]) {
    const s = shares(n)
    assert.deepEqual(s.flatMap((x) => x.files).sort(), all, `${n} shares`)
  }
  // More shares than files: the spare shares are empty, and the runner refuses an empty one (it exits 1).
  assert.equal(shares(5, ["a.test.ts", "b.test.ts"]).filter((s) => !s.files.length).length, 3)
  // The longest go first, onto the share with the least so far.
  const t = shares(2, ["a", "b", "c", "d"], { a: 10, b: 9, c: 2, d: 1 })
  assert.deepEqual(t.map((s) => s.seconds).sort(), [11, 11])
})

test("a file that ran no tests counts as a failure, not a pass", () => {
  assert.equal(testsRan("ℹ tests 12\nℹ pass 12\n"), 12)
  assert.equal(testsRan("\x1b[34mℹ tests 0\x1b[39m\n"), 0)
  assert.equal(testsRan("SyntaxError: nothing ran"), undefined)
})

test("files run side by side up to the limit, and every one of them runs", async () => {
  let now = 0
  let most = 0
  const files = Array.from({ length: 9 }, (_, i) => `f${i}.test.ts`)
  const results = await runFiles(files, 3, async (file) => {
    most = Math.max(most, ++now)
    await new Promise((r) => setTimeout(r, 5))
    now--
    return { file, ok: true, seconds: 0 }
  })
  assert.equal(most, 3)
  assert.deepEqual(results.map((r) => r.file).sort(), files.sort())
})
