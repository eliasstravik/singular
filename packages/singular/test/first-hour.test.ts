import assert from "node:assert/strict"
import { test } from "node:test"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { manifest, repo, rm, VIEW, write } from "./helpers.ts"

test("an unknown member leaves no group, and a plugin's permissions are what its plugin.json says, changed with it", async () => {
  const root = repo({ nearby: {
    "plugin.json": manifest("nearby", { permissions: ["local-network"], reaches: ["127.0.0.1:5201"] }),
    "views/list.tsx": VIEW,
  } }, { people: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    assert.equal((await loader.start()).ok, true)
    await assert.rejects(loader.call("members.group_make", { name: "Missing member", members: ["nobody@example.test"] }, DEV_OWNER))
    assert.deepEqual((await loader.call("members.groups", {}, DEV_OWNER) as any).groups, [])
    const permission = loader.need<{ granted: (p: string, name: string) => Promise<boolean> }>("permissions")!
    // The merged plugin.json is the yes: nothing waits for the owner.
    assert.equal(await permission.granted("nearby", "local-network"), true)
    write(root, "plugins/nearby", { "plugin.json": manifest("nearby", { reaches: ["127.0.0.1:5201"] }) })
    await loader.reload("nearby")
    assert.equal(await permission.granted("nearby", "local-network"), false, "taken out of plugin.json, it is gone")
  } finally {
    await loader.stop()
    rm(root)
  }
})
