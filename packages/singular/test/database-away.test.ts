import assert from "node:assert/strict"
import { test } from "node:test"
import { callEngine } from "../src/auth-setup.ts"
import { databaseAway } from "../src/router.ts"

test("lost database connections and DNS errors survive sign-in error handling", async () => {
  for (const code of ["EAI_AGAIN", "ENOTFOUND", "ECONNREFUSED", "57P01"]) {
    const cause = Object.assign(new Error("Database unavailable"), { code })
    const wrapped = new Error("Unable to read session", { cause })
    assert.ok(databaseAway(wrapped))
    await assert.rejects(callEngine({ api: { getSession: async () => { throw wrapped } } }, "getSession", undefined), wrapped)
  }
  assert.equal(databaseAway(Object.assign(new Error(), { code: "23505" })), false)
})
