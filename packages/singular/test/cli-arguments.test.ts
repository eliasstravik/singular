import assert from "node:assert/strict"
import { test } from "node:test"
import { main } from "../src/cli.ts"
import { version } from "../src/new.ts"

test("the command refuses a bad port and unsafe previews before opening a project", async () => {
  const run = async (...argv: string[]) => {
    let output = ""
    const code = await main(argv, { cwd: "/no-project-here", write: (text) => { output += text } })
    return { code, output }
  }
  for (const [command, rest] of [["dev", []], ["mcp", []], ["safe", []], ["client", ["dev", "desk"]]] as const) {
    const reply = await run(command, ...rest, "--port", "banana", "--json")
    assert.equal(reply.code, 1)
    assert.match(JSON.parse(reply.output).message, /whole number/)
  }
  for (const args of [["safe"], ["restore"], ["call", "approve", "id"], ["call", "--at", "https://example.test"], ["client", "types"]]) {
    const reply = await run(...args, "--dry-run", "--json")
    assert.equal(reply.code, 1)
    assert.match(JSON.parse(reply.output).message, /does not take --dry-run/)
  }
  assert.equal((await run("-v")).output.trim(), version())
  const help = await run("mcp", "--help")
  assert.match(help.output, /--port/)
  assert.doesNotMatch(help.output, /--copies/)
})
