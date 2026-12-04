import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { setTimeout as pause } from "node:timers/promises"
import { pluginWall } from "../src/loader.ts"
import { sandbox } from "../src/isolate.ts"
import { Embedded } from "../base/storage/embedded.ts"

test("the built-in database stops a late query, rolls that transaction back, and opens again", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "singular-query-"))
  const db = new Embedded(dir)
  try {
    await db.query("create table notes (text text)")
    await db.query("insert into notes values ('kept')")
    let pulse = false
    const started = Date.now()
    await assert.rejects(db.transaction([], 150, async (query) => {
      await query("insert into notes values ('never committed')")
      await Promise.all([query("select pg_sleep(30)"), pause(20).then(() => { pulse = true })])
    }), { code: "57014" })
    assert.ok(pulse && Date.now() - started < 5_000, "the main thread kept answering before the deadline")
    assert.deepEqual((await db.query("select * from notes")).rows, [{ text: "kept" }])
    const values = await db.transaction([], 3000, (query) => Promise.all([query("select 1 as n"), query("select 2 as n")]))
    assert.deepEqual(values, [[{ n: 1 }], [{ n: 2 }]])
    await Promise.all([db.close(), assert.rejects(db.query("select 1"), /database has closed/)])
  } finally {
    await db.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})


test("development uses the system sandbox where it is available", () => {
  const previous = process.env.SINGULAR_PLUGIN_WALL
  try {
    delete process.env.SINGULAR_PLUGIN_WALL
    const system = sandbox()
    assert.equal(pluginWall("dev"), system.ok ? "os" : "node")
    assert.equal(pluginWall("real"), "os")
    process.env.SINGULAR_PLUGIN_WALL = "os"
    assert.equal(pluginWall("dev"), "os", "explicitly requiring the system sandbox never falls back")
    console.log(system.ok ? "Dev selected the Linux sandbox." : "This machine cannot start bubblewrap. Dev reports the Node-only fallback.")
  } finally {
    if (previous === undefined) delete process.env.SINGULAR_PLUGIN_WALL
    else process.env.SINGULAR_PLUGIN_WALL = previous
  }
})
