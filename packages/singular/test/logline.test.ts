import assert from "node:assert/strict"
import { test } from "node:test"
import { logActor, logPath, realLog, requestLog } from "../src/logline.ts"

test("the logger keeps the caller's level and request fields without URL credentials", async () => {
  const lines: Record<string, unknown>[] = []
  const log = realLog((line) => lines.push(JSON.parse(line)), "singular")
  await Promise.all(["one", "two"].map((id) => requestLog.run({ requestId: id }, async () => {
    await Promise.resolve()
    logActor(id)
    log("Request failed", "warn", { path: logPath("/join/temporary-code?secret=hidden"), status: 503 })
  })))
  assert.deepEqual(lines.map(({ level, requestId, actor, path, status }) => ({ level, requestId, actor, path, status })), [
    { level: "warn", requestId: "one", actor: "one", path: "/join/:hidden", status: 503 },
    { level: "warn", requestId: "two", actor: "two", path: "/join/:hidden", status: 503 },
  ])
})
