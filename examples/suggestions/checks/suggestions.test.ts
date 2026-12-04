// The plugin's own checks: run by `singular check`, on a fresh database with the seed data, as the owner.
import assert from "node:assert/strict"
import { test } from "node:test"
import { boot } from "@eliasstravik/singular/check"

test("a suggestion goes in, is counted, is marked done and leaves the list", async () => {
  const s = await boot(import.meta.dirname)
  try {
    const before = await s.call("suggestions.open")
    const row = await s.call("suggestions.send", { text: "Longer opening hours on Fridays" })
    assert.equal(row.from, "You")
    assert.equal(await s.call("suggestions.open"), before + 1)
    await s.call("suggestions.done", { id: row.id })
    assert.ok(!(await s.call("suggestions.list", {})).some((r: any) => r.id === row.id))
    assert.ok((await s.call("suggestions.list", { done: true })).some((r: any) => r.id === row.id))
  } finally {
    await s.stop()
  }
})

test("an empty suggestion is refused", async () => {
  const s = await boot(import.meta.dirname)
  try {
    await assert.rejects(s.call("suggestions.send", { text: "   " }), /Write a suggestion first/)
  } finally {
    await s.stop()
  }
})

test("the weekly tidy hides done suggestions older than 30 days", async () => {
  const s = await boot(import.meta.dirname)
  try {
    const all = await s.call("suggestions.list", { done: true })
    assert.ok(all.some((r: any) => r.text === "Fix the door bell"))
    // A trigger runs once its maker said yes: here the owner, on the machine.
    await s.call("hosting.set_time_zone", { time_zone: "UTC" })
    const triggers = s.loader.need("triggers")
    await triggers.settle()
    const approvals = s.loader.need("approvals")
    for (const a of await approvals.waiting()) if (a.kind === "Trigger") await approvals.answerOnMachine(a.id, true)
    const monday = new Date()
    monday.setUTCDate(monday.getUTCDate() + ((8 - monday.getUTCDay()) % 7 || 7))
    monday.setUTCHours(7, 0, 0, 0)
    await triggers.settle({ at: monday, hurry: true })
    assert.ok(!(await s.call("suggestions.list", { done: true })).some((r: any) => r.text === "Fix the door bell"))
  } finally {
    await s.stop()
  }
})
