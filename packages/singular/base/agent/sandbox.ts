// The sandbox `execute` runs an agent's program in: QuickJS, a small JavaScript engine compiled to WebAssembly, with a
// fresh runtime for every run. The program sees only what is put in: its tools (`tools.<plugin>.<tool>(input)`, or
// `call("plugin.tool", input)`; a second argument `{ answers }` answers a tool's question), `job(id)` and `console.log`. No network, no files, no clock to wait on, no
// modules: every reach outside goes through a tool, run on Singular's side as the person, through every guard.
// Limits: time, memory, stack, tool calls, the program's length and the answer's size.
// A plugin's program (base/agent/programs.ts, ctx.sandbox) sees less still: only the functions its plugin gives it, by
// name, and console.log; no tools or job.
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
  /** One tool call; `answers` is the person's answer to a question the tool asked before (needs_answer). */
  call: (tool: string, input: unknown, answers?: Record<string, Record<string, string>>) => Promise<unknown>
  /** A background run's state and answer. */
  job?: (id: string) => Promise<unknown>
}
/** A plugin's program: the only functions it may call, by name, and what it is called with. */
export type Given = { functions: string[]; input?: unknown; fn: (name: string, args: unknown[]) => Promise<unknown>; signal?: AbortSignal }
export type Ran = { ok: true; result: unknown; logs: string[]; truncated?: boolean } | { ok: false; error: { code: string; message: string; detail?: unknown }; logs: string[] }

let wasm: Promise<QuickJSWASMModule> | undefined
const engine = () => (wasm ??= newQuickJSWASMModuleFromVariant(variant as any))

const ASK = `
const __hostFn = globalThis.__host
const __logFn = globalThis.__log
delete globalThis.__host
delete globalThis.__log
const __ask = async (kind, arg) => {
  const r = JSON.parse(await __hostFn(kind, JSON.stringify(arg)))
  if (r.ok) return r.value
  const e = new Error(r.error.message)
  e.code = r.error.code
  if (r.error.detail !== undefined) e.detail = r.error.detail
  throw e
}
const __show = (x) => (typeof x === "string" ? x : (() => { try { return JSON.stringify(x) } catch { return String(x) } })())
globalThis.console = { log: (...a) => __logFn(a.map(__show).join(" ")), info: (...a) => __logFn(a.map(__show).join(" ")), warn: (...a) => __logFn(a.map(__show).join(" ")), error: (...a) => __logFn(a.map(__show).join(" ")) }
`
const PRELUDE = `${ASK}
globalThis.call = (tool, input, opts) => __ask("call", { tool: String(tool), input: input === undefined ? null : input, answers: opts && typeof opts === "object" && opts.answers ? opts.answers : null })
globalThis.job = (id) => __ask("job", { id: String(id) })
const __plugin = (p) => new Proxy({}, { get: (_, t) => (typeof t !== "string" || t === "then" ? undefined : (input, opts) => call(p + "." + t, input, opts)) })
globalThis.tools = new Proxy({}, { get: (_, p) => (typeof p !== "string" || p === "then" ? undefined : __plugin(p)) })
`
/** A plugin's program: each function its plugin gives, by name, and nothing else. */
const given = (names: string[]) => `${ASK}
for (const name of ${JSON.stringify(names)}) globalThis[name] = (...args) => __ask("fn", { name, args })
`

/** A name a plugin may give its program a function by: a plain name, not one of the engine's own. */
export const FN_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/
const TAKEN = new Set(["globalThis", "console", "Object", "Function", "Array", "String", "Number", "Boolean", "Symbol", "Error", "Promise", "JSON", "Math", "Date", "RegExp", "Map", "Set", "WeakMap", "WeakSet", "Proxy", "Reflect", "eval", "undefined", "NaN", "Infinity", "parseInt", "parseFloat", "isNaN", "isFinite"])
export const fnNameOk = (n: string) => FN_NAME.test(n) && !TAKEN.has(n) && !n.startsWith("__")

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
export async function runHere(code: string, host: Host, limits = LIMITS, give?: Omit<Given, "fn" | "signal">, programInput?: unknown): Promise<Ran> {
  const logs: string[] = []
  if (give && !give.functions.every(fnNameOk)) return { ok: false, error: { code: "bad_input", message: `A function's name must be a plain name, like fetch or add: ${give.functions.filter((n) => !fnNameOk(n)).join(", ")}.` }, logs }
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
        // A plugin's program reaches its given functions and nothing else, even by the engine's own door.
        if (give) {
          if (kind !== "fn" || !give.functions.includes(arg?.name)) throw new Error(`Nothing here answers "${kind}".`)
          if (++calls > limits.calls) throw Object.assign(new Error(`One run makes at most ${limits.calls} calls.`), { code: "too_many" })
          return host.call(arg.name, Array.isArray(arg.args) ? arg.args : [])
        }
        if (kind === "call") {
          if (++calls > limits.calls) throw Object.assign(new Error(`One run makes at most ${limits.calls} tool calls.`), { code: "too_many" })
          return host.call(arg.tool, arg.input === null ? undefined : arg.input, arg.answers ?? undefined)
        }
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
    vm.unwrapResult(vm.evalCode(`(() => {\n${give ? given(give.functions) : PRELUDE}\n})()`, "prelude.js")).dispose()

    const compiles = (src: string) => {
      const r = vm.evalCode(`new Function(${JSON.stringify(`return ${src}`)})`, "check.js")
      const ok = !r.error
      ;(r.error ?? r.value).dispose()
      return ok
    }
    // A plugin's program is called with its input (a row, say): async (row) => { … }; a saved program with what its
    // webhook brought, also as the global `input`.
    const input = give ? `JSON.parse(${JSON.stringify(JSON.stringify(give.input ?? null))})` : programInput !== undefined ? "globalThis.input" : ""
    if (!give && programInput !== undefined) vm.unwrapResult(vm.evalCode(`globalThis.input = JSON.parse(${JSON.stringify(JSON.stringify(programInput))})`, "input.js")).dispose()
    const program = `(async () => { const f = ${wrap(code, compiles)}; const v = typeof f === "function" ? await f(${input}) : await f; return JSON.stringify(v === undefined ? null : v) })()`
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
    if (r === "late") return { ok: false, error: { code: "too_long", message: `It ran longer than ${limits.ms >= 60_000 ? `${limits.ms / 60_000} minutes` : `${limits.ms / 1000} seconds`} and was stopped.${limits.ms < LIMITS.backgroundMs && !give ? " Run longer work in the background: execute({ code, background: true }), then job(id)." : ""}` }, logs }
    if (r.error) return { ok: false, error: errorOf(take(r.error)), logs }
    const text = vm.getString(r.value)
    r.value.dispose()
    if (text.length > limits.answer && give) return { ok: false, error: { code: "too_big", message: `Its answer was ${text.length} characters, past the ${limits.answer} a run may give.` }, logs }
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
export async function runCode(code: string, host: Host, limits = LIMITS, input?: unknown): Promise<Ran> {
  return onThread(code, host, limits, undefined, input)
}

/**
 * Run a plugin's program on a thread of its own: it calls only the functions given, by name (each answers through
 * give.fn), and is called with give.input. give.signal ends it at once, from outside.
 */
export async function runGiven(code: string, give: Given, limits = LIMITS): Promise<Ran> {
  return onThread(code, { call: (name, args) => give.fn(name, args as unknown[]), job: refuse }, limits, give)
}
const refuse = async () => {
  throw new Error("Not here.")
}

async function onThread(code: string, host: Host, limits: typeof LIMITS, give?: Given, input?: unknown): Promise<Ran> {
  const plain = give ? { functions: give.functions, input: give.input } : undefined
  if (give?.signal?.aborted) return { ok: false, error: { code: "stopped", message: "It was stopped." }, logs: [] }
  let worker: Worker
  try {
    worker = new Worker(new URL("./sandbox-thread.js", import.meta.url), { workerData: { code, limits, give: plain, ...(input !== undefined ? { input } : {}) }, resourceLimits: { maxOldGenerationSizeMb: Math.max(64, Math.ceil((limits.memory * 2) / 1024 / 1024)), stackSizeMb: 4 } })
  } catch {
    return runHere(code, host, limits, plain, input)
  }
  return new Promise<Ran>((resolve) => {
    let done = false
    const stop = () => finish({ ok: false, error: { code: "stopped", message: "It was stopped." }, logs: [] })
    const finish = (r: Ran) => {
      if (done) return
      done = true
      give?.signal?.removeEventListener("abort", stop)
      clearTimeout(hard)
      void worker.terminate()
      resolve(r)
    }
    // The engine stops a program at its time; a thread that does not answer a little after is ended from outside.
    const hard = setTimeout(() => finish({ ok: false, error: { code: "too_long", message: `It ran longer than the limit and was stopped.` }, logs: [] }), limits.ms + 5_000)
    hard.unref?.()
    give?.signal?.addEventListener("abort", stop)
    worker.on("message", async (m: any) => {
      if (m?.t === "done") return finish(m.ran as Ran)
      if (m?.t !== "ask") return
      let reply: { ok: true; value: unknown } | { ok: false; error: { code: string; message: string; detail?: unknown } }
      try {
        const value = give ? (m.kind === "fn" ? await host.call(m.arg.name, m.arg.args) : (() => { throw new Error(`Nothing here answers "${m.kind}".`) })()) : m.kind === "call" ? await host.call(m.arg.tool, m.arg.input, m.arg.answers ?? undefined) : m.kind === "job" && host.job ? await host.job(m.arg.id) : (() => { throw new Error(`Nothing here answers "${m.kind}".`) })()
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
