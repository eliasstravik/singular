// Fixed worker entry. Plugin text is data all the way to QuickJS. This process handles one invocation.
import { readFrames, writeFrame } from "./frames.ts"
import { LIMITS, runHere } from "../base/agent/sandbox.ts"
import { PORTABLE } from "./portable-limits.ts"

const send = (msg: unknown) => writeFrame(process.stdout, msg, PORTABLE.message)
let next = Promise.withResolvers<any>()
readFrames(process.stdin, (msg) => next.resolve(msg), (why) => next.reject(new Error(why)), PORTABLE.message)
process.stdin.once("end", () => process.exit(1))

async function main() {
  const { source, input, probe } = await next.promise
  let busy = false
  let calls = 0
  const host = {
    async call(op: string, value: unknown) {
      if (busy || ++calls > PORTABLE.calls) throw new Error("Portable host work limit reached.")
      busy = true
      try {
        next = Promise.withResolvers<any>()
        send({ type: "call", op, value })
        const reply = await next.promise
        if (!reply.ok) throw new Error(reply.error)
        return reply.value
      } finally {
        busy = false
      }
    },
    approval: async () => { throw new Error("Unknown portable operation.") },
  }
  const json = JSON.stringify(JSON.stringify(input ?? null))
  const code = probe ? `async () => typeof (\n${source}\n) === "function"` : `async () => (\n${source}\n)(JSON.parse(${json}), call)`
  const result = await runHere(code, host, { ...LIMITS, memory: PORTABLE.heap, stack: PORTABLE.stack, ms: PORTABLE.ms, answer: PORTABLE.value, code: PORTABLE.message, calls: PORTABLE.calls, logs: 0 })
  if (!result.ok || result.truncated) throw new Error(result.ok ? "Portable result too large." : result.error.message)
  send({ type: "done", value: result.result })
}
main().catch((e) => send({ type: "error", error: String(e.message).slice(0, 500) }))
