import assert from "node:assert/strict"
import fs from "node:fs"
import { test } from "node:test"
import { PGlite } from "@electric-sql/pglite"
import type { ApprovalsApi } from "../base/approvals/index.ts"
import approvalsPlugin from "../base/approvals/index.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { manifest, repo, rm, VIEW, write } from "./helpers.ts"

test("an unknown member leaves no group and a changed address needs a fresh yes", async () => {
  const root = repo({ nearby: {
    "plugin.json": manifest("nearby", { permissions: ["local-network"], reaches: ["127.0.0.1:5201"] }),
    "views/list.tsx": VIEW,
  } }, { people: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    assert.equal((await loader.start()).ok, true)
    await assert.rejects(loader.call("members.group_make", { name: "Missing member", members: ["nobody@example.test"] }, DEV_OWNER))
    assert.deepEqual((await loader.call("members.groups", {}, DEV_OWNER) as any).groups, [])
    const approvals = loader.need<ApprovalsApi>("approvals")!
    const permission = loader.need<{ granted: (p: string, name: string, reaches: string[]) => Promise<boolean> }>("permissions")!
    const ask = (await approvals.waiting(DEV_OWNER)).find((p) => p.tool === "plugins.permit")!
    assert.match(ask.about, /127\.0\.0\.1:5201/)
    assert.equal((await approvals.answer(ask.id, DEV_OWNER, true, "test")).state, "done")
    assert.equal(await permission.granted("nearby", "local-network", ["127.0.0.1:5201"]), true)
    const more = ["127.0.0.1:5201", "127.0.0.1:5202"]
    assert.equal(await permission.granted("nearby", "local-network", more), false)
    write(root, "plugins/nearby", { "plugin.json": manifest("nearby", { permissions: ["local-network"], reaches: more }) })
    await loader.reload("nearby")
    const again = (await approvals.waiting(DEV_OWNER)).find((p) => p.tool === "plugins.permit")!
    assert.notEqual(again.id, ask.id)
    assert.match(again.about, /127\.0\.0\.1:5202/)
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("after seven days accepting an approval cannot run its tool", async () => {
  const pg = new PGlite()
  try {
    for (const migration of fs.readdirSync(new URL("../base/approvals/migrations", import.meta.url)).sort()) {
      await pg.exec(fs.readFileSync(new URL(`../base/approvals/migrations/${migration}`, import.meta.url), "utf8"))
    }
    let approvals!: ApprovalsApi
    let calls = 0
    await approvalsPlugin.start!({
      from: () => ({
        query: async (sql: string, args: any[]) => (await pg.query(sql, args)).rows,
        one: async (sql: string, args: any[]) => (await pg.query(sql, args)).rows[0],
      }),
      need: (name: string) => name === "people" ? { person: async () => DEV_OWNER } : undefined,
      provide: (_key: string, api: ApprovalsApi) => { approvals = api },
      tool: () => {},
      route: () => {},
      plugins: () => [],
      call: () => { calls++ },
    } as any)
    const id = await approvals.ask({ tool: "notes.add", input: {}, person: DEV_OWNER, answeredBy: "self", about: "Make the note" })
    await pg.query("update approvals set made_at = now() - interval '7 days' where id = $1", [id])
    const answer = await approvals.answer(id, DEV_OWNER, true, "test")
    assert.equal(answer.state, "declined")
    assert.equal(answer.where, "expired")
    assert.deepEqual(await approvals.waiting(DEV_OWNER), [])
    assert.equal(calls, 0)
  } finally {
    await pg.close()
  }
})
