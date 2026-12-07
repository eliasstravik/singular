import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { PassThrough } from "node:stream"
import { test } from "node:test"
import { MAX_FRAME, readFrames, writeFrame } from "../src/frames.ts"
import { Isolate, sandbox } from "../src/isolate.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { manifest, notes, repo, rm as removeRepo, VIEW } from "./helpers.ts"

test("the plugin pipe accepts split frames and rejects invalid JSON and lengths", () => {
  const built = new PassThrough()
  writeFrame(built, { t: "ready" })
  const bytes = built.read() as Buffer
  const input = new PassThrough()
  const received: unknown[] = []
  const errors: string[] = []
  readFrames(input, (m) => received.push(m), (why) => errors.push(why))
  for (const byte of bytes) input.write(Buffer.from([byte]))
  assert.deepEqual(received, [{ t: "ready" }])
  input.write(Buffer.from([0, 0, 0, 1, 0x7b]))
  assert.deepEqual(errors, ["unreadable JSON"])

  const bounded = new PassThrough()
  const header = Buffer.alloc(4)
  header.writeUInt32BE(MAX_FRAME + 1)
  readFrames(bounded, () => assert.fail("Accepted an oversized frame"), (why) => errors.push(why))
  bounded.write(header)
  assert.deepEqual(errors, ["unreadable JSON", "an invalid message length"])
})

for (const wall of ["node", "os"] as const) {
  test(`a bounded answer and a timed-out worker leave another worker running (${wall})`, { skip: wall === "os" && !sandbox().ok }, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "singular-frames-"))
    const file = path.join(dir, "stub.mjs")
    await writeFile(file, `export default {
      fast: () => 1,
      ping: () => ({ date: new Date("2026-12-03"), bytes: Buffer.from([1, 2]), empty: undefined }),
      oversized: (size) => "x".repeat(size),
      wait: () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000),
    }`)
    const opts = { wall, dir, root: dir, name: "test", timeout: 500, fetch: async () => new Response(), log: () => {}, tried: () => {}, exited: () => {} }
    const healthy = await Isolate.start(opts)
    const slow = await Isolate.start(opts)
    try {
      const { ping, oversized, wait } = await slow.import(file)
      const other = await healthy.import(file)
      // Measure the pipe itself, without database authorization or activity writes.
      for (let i = 0; i < 20; i++) await other.fast()
      const start = performance.now()
      for (let i = 0; i < 200; i++) assert.equal(await other.fast(), 1)
      const each = (performance.now() - start) / 200
      assert.ok(each < 5, `${each} ms per plugin pipe round trip (${wall})`)
      await assert.rejects(oversized(400 * 1024 * 1024), { code: "too_big" })
      await assert.rejects(wait(), /timed out/)
      assert.deepEqual(await other.ping(), { date: new Date("2026-12-03"), bytes: Buffer.from([1, 2]), empty: undefined })
    } finally {
      slow.stop(true)
      healthy.stop(true)
      await rm(dir, { recursive: true, force: true })
    }
  })
}

for (const mode of ["dev", "real"] as const) {
  test(`an oversized module export at startup leaves other plugins running (${mode})`, { skip: mode === "real" && !sandbox().ok }, async () => {
    const root = repo({
      notes: notes(),
      loud: {
        "plugin.json": manifest("loud"),
        "views/list.tsx": VIEW,
        "tools/big.ts": `export default { does: "View", about: "x".repeat(400 * 1024 * 1024), run() { return null } }`,
      },
    })
    const loader = new Loader(root, { mode, log: () => {} })
    try {
      assert.equal((await loader.start()).ok, true)
      assert.equal(loader.plugin("loud")!.state, "failed")
      assert.match(loader.plugin("loud")!.problem ?? "", /too (?:large|big)|exceeds/i)
      await loader.call("notes.add", { text: "Other plugin still works" }, DEV_OWNER)
      const list = await loader.call("notes.list", {}, DEV_OWNER) as { text: string }[]
      assert.equal(list.at(-1)?.text, "Other plugin still works")
    } finally {
      await loader.stop()
      removeRepo(root)
    }
  })
}

test("a combined tool result is refused before it fills the pipe", async () => {
  const { Wire } = await import("../src/wire.ts")
  const frames: unknown[] = []
  const text = "sample".repeat(200_000)
  const wire = new Wire((frame) => frames.push(frame), { report: () => Array(8).fill(text) })
  await wire.receive({ t: "req", id: 1, to: "report", args: [] })
  assert.equal(frames.length, 1)
  const answer = frames[0] as { ok: boolean; error?: unknown }
  assert.equal(answer.ok, false)
  assert.match(JSON.stringify(answer.error), /"code":"too_big"/)
  assert.ok(JSON.stringify(answer).length < 4096)
})

test("a plugin startup exception leaves the healthy plugin working", async () => {
  const root = repo({
    notes: notes(),
    misconfigured: {
      "plugin.json": manifest("misconfigured"),
      "views/list.tsx": VIEW,
      "tools/report.ts": 'throw new Error("This plugin needs a report setting")',
    },
  })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    assert.equal((await loader.start()).ok, true)
    assert.equal(loader.plugin("misconfigured")?.state, "failed")
    assert.match(loader.plugin("misconfigured")?.problem ?? "", /needs a report setting/)
    await loader.call("notes.add", { text: "Still running" }, DEV_OWNER)
    const list = await loader.call("notes.list", {}, DEV_OWNER) as { text: string }[]
    assert.equal(list.at(-1)?.text, "Still running")
  } finally {
    await loader.stop()
    removeRepo(root)
  }
})

test("the Linux plugin worker reports only the permissions its manifest grants", { skip: !sandbox().ok }, async () => {
  const root = repo({
    policy: {
      "plugin.json": manifest("policy"),
      "views/list.tsx": VIEW,
      "tools/report.ts": `import os from "node:os"
import { fileURLToPath } from "node:url"
import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Report the worker's permissions.",
  input: { type: "object", properties: { outside: { type: "string" } }, required: ["outside"] },
  run: ({ outside }) => ({
    readsOwnCode: process.permission.has("fs.read", fileURLToPath(import.meta.url)),
    readsUnsharedFile: process.permission.has("fs.read", outside),
    writesOwnCode: process.permission.has("fs.write", fileURLToPath(import.meta.url)),
    startsChildren: process.permission.has("child"),
    outsideInterfaces: Object.values(os.networkInterfaces()).flat().filter((address) => !address.internal).length,
  }),
})`,
    },
  })
  const outside = path.join(root, "unshared.txt")
  const loader = new Loader(root, { mode: "real", log: () => {} })
  try {
    await writeFile(outside, "A local fixture outside the plugin.")
    assert.equal((await loader.start()).ok, true)
    assert.deepEqual(await loader.call("policy.report", { outside }, DEV_OWNER), {
      readsOwnCode: true,
      readsUnsharedFile: false,
      writesOwnCode: false,
      startsChildren: false,
      outsideInterfaces: 0,
    })
  } finally {
    await loader.stop()
    removeRepo(root)
  }
})
