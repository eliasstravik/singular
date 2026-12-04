// The sandbox `execute` runs an agent's program in: QuickJS, a small JavaScript engine compiled to WebAssembly, with a
// fresh runtime for every run. The program sees only what is put in: its tools (`tools.<plugin>.<tool>(input)`, or
// `call("plugin.tool", input)`), `approval(id)`, `job(id)` and `console.log`. No network, no files, no clock to wait on, no
// modules: every reach outside goes through a tool, run on Singular's side as the person, through every guard.
// Limits: time, memory, stack, tool calls, the program's length and the answer's size.
import { Worker } from "node:worker_threads"
import variant from "@jitl/quickjs-wasmfile-release-sync"
import { newQuickJSWASMModuleFromVariant, type QuickJSHandle, type QuickJSWASMModule, shouldInterruptAfterDeadline } from "quickjs-emscripten-core"

export const LIMITS = {
  /** The whole run, tool calls included. */
  ms: 300_000,
  /** A run in the background (execute with background: true). */
  backgroundMs: 3_600_000,
  /** The program's own memory. */
  memory: 64 * 1024 * 1024,
  stack: 1024 * 1024,
  /** Tool calls in one run. */
  calls: 1000,
  /** The program's text. */
  code: 50_000,
  /** The answer, as JSON: past this it is cut, and says so. */
  answer: 24_000,
  logs: 100,
}

export type Host = {
  call: (tool: string, input: unknown) => Promise<unknown>
  approval: (id: string) => Promise<unknown>
  /** A background run's state and answer. */
  job?: (id: string) => Promise<unknown>
}
export type Ran = { ok: true; result: unknown; logs: string[]; truncated?: boolean } | { ok: false; error: { code: string; message: string; detail?: unknown }; logs: string[] }

let wasm: Promise<QuickJSWASMModule> | undefined
const engine = () => (wasm ??= newQuickJSWASMModuleFromVariant(variant as any))

const PRELUDE = `
const __ask = async (kind, arg) => {
  const r = JSON.parse(await __host(kind, JSON.stringify(arg)))
  if (r.ok) return r.value
  const e = new Error(r.error.message)
  e.code = r.error.code
  if (r.error.detail !== undefined) e.detail = r.error.detail
  throw e
}
globalThis.call = (tool, input) => __ask("call", { tool: String(tool), input: input === undefined ? null : input })
globalThis.approval = (id) => __ask("approval", { id: String(id) })
globalThis.job = (id) => __ask("job", { id: String(id) })
const __plugin = (p) => new Proxy({}, { get: (_, t) => (typeof t !== "string" || t === "then" ? undefined : (input) => call(p + "." + t, input)) })
globalThis.tools = new Proxy({}, { get: (_, p) => (typeof p !== "string" || p === "then" ? undefined : __plugin(p)) })
const __show = (x) => (typeof x === "string" ? x : (() => { try { return JSON.stringify(x) } catch { return String(x) } })())
globalThis.console = { log: (...a) => __log(a.map(__show).join(" ")), info: (...a) => __log(a.map(__show).join(" ")), warn: (...a) => __log(a.map(__show).join(" ")), error: (...a) => __log(a.map(__show).join(" ")) }
`

/**
 * The program, as an async function: `async () => { … }` (Code Mode's shape), or just an expression like
 * `tools.notes.add({ text: "Hi" })`, or a function body with `return`.
 */
function wrap(code: string, compiles: (src: string) => boolean): string {
  const c = code.trim().replace(/;\s*$/, "")
  if (/^(async\b|function\b|\()/.test(c) && compiles(`(${c})`)) return `(${c})`
  if (compiles(`(async () => (${c}))`)) return `(async () => (${c}))`
  return `(async () => {\n${code}\n})`
}

/** Run it on this thread (what the worker thread does; also used where a thread cannot start). */
export async function runHere(code: string, host: Host, limits = LIMITS): Promise<Ran> {
  const logs: string[] = []
  if (typeof code !== "string" || !code.trim()) return { ok: false, error: { code: "bad_input", message: 'Send code: an async function, like async () => tools.notes.list().' }, logs }
  if (code.length > limits.code) return { ok: false, error: { code: "bad_input", message: `The program is longer than ${limits.code} characters.` }, logs }
  const q = await engine()
  const rt = q.newRuntime()
  rt.setMemoryLimit(limits.memory)
  rt.setMaxStackSize(limits.stack)
  const deadline = Date.now() + limits.ms
  rt.setInterruptHandler(shouldInterruptAfterDeadline(deadline))
  const vm = rt.newContext()
  let alive = true
  let calls = 0
  /** Run the program's waiting work. Its own errors (a stack too deep, say) end the run, never the thread around it. */
  let broke: { code: string; message: string } | undefined
  let wake: (() => void) | undefined
  const pump = () => {
    try {
      const r = rt.executePendingJobs()
      if (r.error) {
        const e = vm.dump(r.error)
        r.error.dispose()
        broke = errorOf(e)
        wake?.()
      }
    } catch (e: any) {
      broke = { code: "failed", message: /call stack|stack size/i.test(String(e?.message)) ? "The program went too deep (a function calling itself without end) and was stopped." : String(e?.message ?? e) }
      wake?.()
    }
  }
  const pending = new Set<{ dispose: () => void }>()
  /** A value out of the sandbox, its handle let go. */
  const take = (h: QuickJSHandle) => {
    const v = vm.dump(h)
    h.dispose()
    return v
  }
  try {
    const logFn = vm.newFunction("__log", (h) => {
      if (logs.length < limits.logs) logs.push(vm.getString(h).slice(0, 500))
    })
    vm.setProp(vm.global, "__log", logFn)
    logFn.dispose()
    const hostFn = vm.newFunction("__host", (kindH, argH) => {
      const kind = vm.getString(kindH)
      const arg = JSON.parse(vm.getString(argH))
      const d = vm.newPromise()
      pending.add(d)
      const work = async () => {
        if (kind === "call") {
          if (++calls > limits.calls) throw Object.assign(new Error(`One run makes at most ${limits.calls} tool calls.`), { code: "too_many" })
          return host.call(arg.tool, arg.input === null ? undefined : arg.input)
        }
        if (kind === "approval") return host.approval(arg.id)
        if (kind === "job" && host.job) return host.job(arg.id)
        throw new Error(`Nothing here answers "${kind}".`)
      }
      work()
        .then(
          (value) => ({ ok: true, value: value === undefined ? null : value }),
          (e: any) => ({ ok: false, error: { code: typeof e?.code === "string" ? e.code : "failed", message: String(e?.message ?? e), ...(e?.detail !== undefined ? { detail: e.detail } : {}) } }),
        )
        .then((r) => {
          if (!alive) return
          const s = vm.newString(JSON.stringify(r))
          d.resolve(s)
          s.dispose()
          pending.delete(d)
          d.dispose()
          pump()
        })
      return d.handle
    })
    vm.setProp(vm.global, "__host", hostFn)
    hostFn.dispose()
    vm.unwrapResult(vm.evalCode(PRELUDE, "prelude.js")).dispose()

    const compiles = (src: string) => {
      const r = vm.evalCode(`new Function(${JSON.stringify(`return ${src}`)})`, "check.js")
      const ok = !r.error
      ;(r.error ?? r.value).dispose()
      return ok
    }
    const program = `(async () => { const f = ${wrap(code, compiles)}; const v = typeof f === "function" ? await f() : await f; return JSON.stringify(v === undefined ? null : v) })()`
    const started = vm.evalCode(program, "program.js")
    if (started.error) return { ok: false, error: errorOf(take(started.error)), logs }
    const promise = started.value
    const settled = vm.resolvePromise(promise)
    promise.dispose()
    pump()
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), Math.max(0, deadline - Date.now()))))
    timer?.unref?.()
    const stopped = new Promise<"broke">((r) => (wake = () => r("broke")))
    if (broke) wake?.()
    const r = await Promise.race([settled, late, stopped])
    clearTimeout(timer)
    if (r === "broke") return { ok: false, error: broke!, logs }
    if (r === "late") return { ok: false, error: { code: "too_long", message: `It ran longer than ${limits.ms >= 60_000 ? `${limits.ms / 60_000} minutes` : `${limits.ms / 1000} seconds`} and was stopped.${limits.ms < LIMITS.backgroundMs ? " Run longer work in the background: execute({ code, background: true }), then job(id)." : ""}` }, logs }
    if (r.error) return { ok: false, error: errorOf(take(r.error)), logs }
    const text = vm.getString(r.value)
    r.value.dispose()
    if (text.length > limits.answer) return { ok: true, result: `${text.slice(0, limits.answer)}\n--- TRUNCATED: the answer was ${text.length} characters. Return less (pick fields, count, page). ---`, logs, truncated: true }
    return { ok: true, result: JSON.parse(text), logs }
  } catch (e: any) {
    return { ok: false, error: { code: "failed", message: String(e?.message ?? e) }, logs }
  } finally {
    alive = false
    for (const d of pending) {
      try {
        d.dispose()
      } catch {}
    }
    try {
      vm.dispose()
      rt.dispose()
    } catch {
      // A run stopped mid-way can leave the engine unable to free it all: the next run starts a fresh engine.
      wasm = undefined
    }
  }
}

/** A refusal thrown by a tool comes out with its code and detail; the program's own error says where. */
function errorOf(e: any): { code: string; message: string; detail?: unknown } {
  if (e && typeof e === "object") {
    const message = String(e.message ?? e)
    if (typeof e.code === "string") return { code: e.code, message, ...(e.detail !== undefined ? { detail: e.detail } : {}) }
    if (/interrupted/i.test(message)) return { code: "too_long", message: "It ran too long and was stopped." }
    if (/out of memory/i.test(message)) return { code: "too_big", message: "It used more memory than a run may." }
    const where = typeof e.stack === "string" ? (e.stack.match(/program\.js:(\d+)/)?.[1] ?? "") : ""
    return { code: "failed", message: `${e.name ? `${e.name}: ` : ""}${message}${where ? ` (line ${where})` : ""}` }
  }
  return { code: "failed", message: String(e) }
}

// ---------- the thread around it ----------

/**
 * Run an agent's program on a thread of its own: a long loop never holds up the server's own thread, and a program the
 * engine cannot stop in time is ended from outside (the thread is terminated). Tool calls come back here, where every
 * guard runs as before.
 */
export async function runCode(code: string, host: Host, limits = LIMITS): Promise<Ran> {
  let worker: Worker
  try {
    worker = new Worker(new URL("./sandbox-thread.js", import.meta.url), { workerData: { code, limits }, resourceLimits: { maxOldGenerationSizeMb: Math.max(64, Math.ceil((limits.memory * 2) / 1024 / 1024)), stackSizeMb: 4 } })
  } catch {
    return runHere(code, host, limits)
  }
  return new Promise<Ran>((resolve) => {
    let done = false
    const finish = (r: Ran) => {
      if (done) return
      done = true
      clearTimeout(hard)
      void worker.terminate()
      resolve(r)
    }
    // The engine stops a program at its time; a thread that does not answer a little after is ended from outside.
    const hard = setTimeout(() => finish({ ok: false, error: { code: "too_long", message: `It ran longer than the limit and was stopped.` }, logs: [] }), limits.ms + 5_000)
    hard.unref?.()
    worker.on("message", async (m: any) => {
      if (m?.t === "done") return finish(m.ran as Ran)
      if (m?.t !== "ask") return
      let reply: { ok: true; value: unknown } | { ok: false; error: { code: string; message: string; detail?: unknown } }
      try {
        const value = m.kind === "call" ? await host.call(m.arg.tool, m.arg.input) : m.kind === "approval" ? await host.approval(m.arg.id) : m.kind === "job" && host.job ? await host.job(m.arg.id) : (() => { throw new Error(`Nothing here answers "${m.kind}".`) })()
        reply = { ok: true, value: value === undefined ? null : JSON.parse(JSON.stringify(value)) }
      } catch (e: any) {
        reply = { ok: false, error: { code: typeof e?.code === "string" ? e.code : "failed", message: String(e?.message ?? e), ...(e?.detail !== undefined ? { detail: JSON.parse(JSON.stringify(e.detail)) } : {}) } }
      }
      if (!done) worker.postMessage({ t: "answer", id: m.id, reply })
    })
    worker.on("error", (e: any) => finish({ ok: false, error: { code: "failed", message: /stack|recursion/i.test(String(e?.message)) ? "The program went too deep (a function calling itself without end) and was stopped." : /memory|heap/i.test(String(e?.message)) ? "It used more memory than a run may." : `The program stopped: ${e?.message ?? e}` }, logs: [] }))
    worker.on("exit", () => finish({ ok: false, error: { code: "failed", message: "The program stopped before it answered." }, logs: [] }))
  })
}
