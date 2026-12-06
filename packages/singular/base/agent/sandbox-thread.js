// The thread an agent's program runs on (base/agent/sandbox.ts, runCode): the QuickJS engine here, its tool calls sent
// back to the server's own thread, which runs them with every guard. Plain JavaScript, so a thread needs no loader.
import { parentPort, workerData } from "node:worker_threads"

// The framework's TypeScript loader, as the singular command has it (a thread starts without it).
await import(new URL("../../src/register.js", import.meta.url).href)
const extension = new URL("./sandbox.ts", import.meta.url)
const { existsSync } = await import("node:fs")
const { runHere } = await import(existsSync(extension) ? extension.href : new URL("./sandbox.js", import.meta.url).href).catch(() => ({ runHere: undefined }))
let next = 1
const waiting = new Map()
parentPort.on("message", (m) => {
  if (m?.t !== "answer") return
  const w = waiting.get(m.id)
  waiting.delete(m.id)
  if (!w) return
  if (m.reply.ok) w.resolve(m.reply.value)
  else w.reject(Object.assign(new Error(m.reply.error.message), m.reply.error))
})
const ask = (kind, arg) =>
  new Promise((resolve, reject) => {
    const id = next++
    waiting.set(id, { resolve, reject })
    parentPort.postMessage({ t: "ask", id, kind, arg })
  })
const ran = runHere
  ? workerData.give
    ? await runHere(workerData.code, { call: (name, args) => ask("fn", { name, args }), approval: () => ask("none", {}), job: () => ask("none", {}) }, workerData.limits, workerData.give)
    : await runHere(workerData.code, { call: (tool, input) => ask("call", { tool, input: input ?? null }), approval: (id) => ask("approval", { id }), job: (id) => ask("job", { id }) }, workerData.limits)
  : { ok: false, error: { code: "failed", message: "The sandbox could not start on its own thread." }, logs: [] }
parentPort.postMessage({ t: "done", ran })
