// The pipe between Singular and a plugin's own process: calls both ways, where a function in a call is passed as a
// handle the other side calls back. A function given in a call lives until that call answers; one in an answer (a
// tool's run, from its module) lives as long as the process. An error keeps its code and detail, and one that goes
// back to where it came from is the very same error again (a trigger's pause, say).
import { AsyncLocalStorage } from "node:async_hooks"
import { Refusal } from "./types.ts"
import { MAX_FRAME } from "./frames.ts"

type Msg = { t: "req"; id: number; to: string | number; args: unknown[] } | { t: "res"; id: number; ok: boolean; value?: unknown; error?: unknown }
type CallScope = { functions: number[]; run: ReturnType<typeof AsyncLocalStorage.snapshot> }

const MAX_DEPTH = 40
const MAX_ACTIVE_CALLS = 24
const MAX_WAITING_CALLS = 4096

class MessageBudget {
  private left = MAX_FRAME

  spend(bytes: number) {
    this.left -= bytes
    if (this.left < 0) throw new Refusal("too_big", "The plugin value exceeds the pipe limit.")
  }

  text(text: string) {
    // Check the cheap lower bound before asking Node to measure the UTF-8 bytes.
    if (text.length > this.left) this.spend(text.length)
    this.spend(Buffer.byteLength(text))
  }
}

/** Why something that came down the pipe is not a message of it, or undefined when it is. */
export function badMessage(m: unknown): string | undefined {
  if (!m || typeof m !== "object" || Array.isArray(m)) return "a message that is not an object"
  const o = m as Record<string, unknown>
  if (o.t !== "req" && o.t !== "res") return "a message of no known kind"
  if (typeof o.id !== "number" || !Number.isSafeInteger(o.id)) return "a message with no number"
  if (o.t === "req") {
    if (typeof o.to !== "string" && typeof o.to !== "number") return "a call to nothing"
    if (!Array.isArray(o.args)) return "a call with no list of arguments"
  } else if (typeof o.ok !== "boolean") return "an answer that says neither yes nor no"
  return undefined
}

export class Wire {
  private send: (m: Msg) => void
  private local: Record<string, (...args: any[]) => unknown>
  private fns = new Map<number, (...args: any[]) => unknown>()
  private nextFn = 1
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void; scope: CallScope; timer?: NodeJS.Timeout; importing: boolean }>()
  private activeCalls = 0
  private waitingCalls: (() => void)[] = []
  /** Errors sent to the other side, by ref, so one that comes back is the same object. A short list. */
  private thrown = new Map<number, unknown>()
  private nextRef = 1
  private closed?: string
  private timeout?: number

  /** Told when it starts and stops waiting on the other side (so an idle pipe keeps nothing running). */
  onBusy?: (busy: boolean) => void

  constructor(send: (m: Msg) => void, local: Record<string, (...args: any[]) => unknown>, timeout?: number) {
    this.send = send
    this.local = local
    this.timeout = timeout
  }

  private moved(before: number) {
    const now = this.busy
    if (!!before !== !!now) this.onBusy?.(!!now)
  }

  /** Call one of the other side's named functions. */
  call(name: string, ...args: unknown[]): Promise<any> {
    return this.timeout === undefined ? this.request(name, args) : this.runCall(name, args)
  }

  /** Queue calls from Singular, leaving room on the pipe for callbacks belonging to calls already running. */
  private async runCall(to: string | number, args: unknown[]) {
    if (this.activeCalls < MAX_ACTIVE_CALLS) this.activeCalls++
    else {
      if (this.waitingCalls.length >= MAX_WAITING_CALLS) throw new Refusal("not_running", "This plugin is busy. Try again.")
      await new Promise<void>((ready) => this.waitingCalls.push(ready))
    }
    try {
      return await this.request(to, args)
    } finally {
      const next = this.waitingCalls.shift()
      if (next) next()
      else this.activeCalls--
    }
  }

  private async request(to: string | number, args: unknown[]): Promise<unknown> {
    if (this.closed) throw new Refusal("not_running", this.closed)
    const scope: CallScope = { functions: [], run: AsyncLocalStorage.snapshot() }
    const id = this.nextId++
    let packed: unknown
    try {
      packed = await this.pack(args, scope)
      if (this.closed) throw new Refusal("not_running", this.closed)
    } catch (e) {
      this.free(scope)
      throw e
    }
    return new Promise((resolve, reject) => {
      const before = this.busy
      const timer = this.timeout === undefined ? undefined : setTimeout(() => this.onBad?.("no answer before the call timed out"), this.timeout)
      this.pending.set(id, { resolve, reject, scope, timer, importing: to === "import" && this.timeout !== undefined })
      this.moved(before)
      try {
        this.send({ t: "req", id, to, args: packed as unknown[] })
      } catch (e) {
        clearTimeout(timer)
        this.pending.delete(id)
        this.moved(before + 1)
        this.free(scope)
        reject(e)
      }
    })
  }

  /** Calls still waiting for an answer, either way. */
  get busy() {
    return this.pending.size + this.serving
  }
  private serving = 0

  /** The other side went away: every call waiting fails. */
  close(why: string) {
    const before = this.busy
    this.closed = why
    for (const [id, p] of this.pending) {
      this.pending.delete(id)
      clearTimeout(p.timer)
      p.reject(new Refusal("not_running", why))
    }
    this.fns.clear()
    this.moved(before)
  }

  /** Told when the other side sends something that is not a message of this pipe: the caller ends that side. */
  onBad?: (why: string) => void

  async receive(raw: unknown) {
    if (this.closed) return
    const why = badMessage(raw)
    if (why) {
      this.onBad?.(why)
      return
    }
    const m = raw as Msg
    if (m.t === "req" && this.serving >= 64) {
      this.onBad?.("too many simultaneous requests")
      return
    }
    if (m.t === "res") {
      const p = this.pending.get(m.id)
      if (!p) return
      let value: unknown
      try {
        value = this.unpack(m.ok ? m.value : m.error, 0, m.ok && p.importing)
      } catch {
        this.onBad?.("an invalid answer")
        return
      }
      const before = this.busy
      this.pending.delete(m.id)
      clearTimeout(p.timer)
      this.moved(before)
      this.free(p.scope)
      if (m.ok) p.resolve(value)
      else p.reject(value)
      return
    }
    const fn = typeof m.to === "number" ? this.fns.get(m.to) : Object.hasOwn(this.local, m.to) ? this.local[m.to] : undefined
    let reply: Msg
    const before = this.busy
    this.serving++
    this.moved(before)
    try {
      if (!fn) throw new Refusal("failed", typeof m.to === "number" ? "That function is gone: it lived only for the call that gave it." : `There is no "${m.to}" here.`)
      const value = await fn(...((this.unpack(m.args) as unknown[]) ?? []))
      // What a call answers with stays callable as long as the process (a module's tools).
      reply = { t: "res", id: m.id, ok: true, value: await this.pack(value, undefined) }
    } catch (e) {
      reply = { t: "res", id: m.id, ok: false, error: await this.packThrown(e) }
    } finally {
      const was = this.busy
      this.serving--
      this.moved(was)
    }
    if (!this.closed) {
      try {
        this.send(reply)
      } catch {
        this.onBad?.("an answer that exceeds the pipe limit")
      }
    }
  }

  private free(scope: CallScope) {
    for (const f of scope.functions) this.fns.delete(f)
  }

  private async pack(v: unknown, scope: CallScope | undefined, depth = 0, budget = new MessageBudget()): Promise<unknown> {
    // Charge for values and their encoded form before allocating the rest of the message.
    // The frame writer still checks the exact JSON size, including escapes.
    budget.spend(1)
    if (depth > MAX_DEPTH) {
      budget.spend(3)
      return null
    }
    if (typeof v === "function") {
      budget.spend(10)
      const id = this.nextFn++
      const callback = v as (...args: unknown[]) => unknown
      // The pipe delivers callbacks outside the request that passed them to the plugin.
      this.fns.set(id, scope ? (...args) => scope.run(callback, ...args) : callback)
      scope?.functions.push(id)
      return { __fn: id }
    }
    if (typeof v === "string") {
      budget.spend(1)
      budget.text(v)
      return v
    }
    if (v === undefined) {
      budget.spend(19)
      return { __undefined: true }
    }
    if (typeof v === "bigint") {
      const text = String(v)
      budget.spend(14)
      budget.text(text)
      return { __bigint: text }
    }
    if (typeof v === "number" && (!Number.isFinite(v) || Object.is(v, -0))) {
      budget.spend(17)
      return { __number: Object.is(v, -0) ? "-0" : String(v) }
    }
    if (v === null || typeof v !== "object") {
      budget.spend(String(v).length - 1)
      return v
    }
    if (v instanceof Uint8Array) {
      budget.spend(27 + 4 * Math.ceil(v.byteLength / 3))
      return { __bytes: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64"), buffer: Buffer.isBuffer(v) }
    }
    if (v instanceof Date) {
      budget.spend(36)
      return { __date: v.toISOString() }
    }
    if (v instanceof Map) return { __map: await this.packItems(v, scope, depth, budget) }
    if (v instanceof Set) return { __set: await this.packItems(v, scope, depth, budget) }
    if (v instanceof Response) {
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of v.body ?? []) {
        const next = size + chunk.length
        budget.spend(4 * (Math.ceil(next / 3) - Math.ceil(size / 3)))
        size = next
        chunks.push(chunk)
      }
      const headers = Object.fromEntries(v.headers)
      for (const [key, value] of v.headers) {
        budget.text(key)
        budget.text(value)
      }
      return { __res: { status: v.status, headers, body: Buffer.concat(chunks).toString("base64") } }
    }
    if (v instanceof Error || (v as any).__ref) return this.packThrown(v, scope, depth, budget)
    if (Array.isArray(v)) return this.packItems(v, scope, depth, budget)
    budget.spend(13)
    const out: Record<string, unknown> = Object.create(null)
    for (const k in v) {
      if (!Object.hasOwn(v, k)) continue
      budget.spend(3)
      budget.text(k)
      out[k] = await this.pack((v as Record<string, unknown>)[k], scope, depth + 1, budget)
    }
    return { __object: out }
  }

  private async packItems(items: Iterable<unknown>, scope: CallScope | undefined, depth: number, budget: MessageBudget) {
    const packed: unknown[] = []
    for (const item of items) {
      budget.spend(1)
      packed.push(await this.pack(item, scope, depth + 1, budget))
    }
    return packed
  }

  /** Anything thrown, an Error or not (a trigger's pause is its own kind): kept here, so it comes back as itself. */
  private async packThrown(v: unknown, scope?: CallScope, depth = 0, budget = new MessageBudget()): Promise<unknown> {
    if (v === null || typeof v !== "object") v = new Error(String(v))
    const e = v as any
    // Errors still fit the pipe when a tool built an unusually long message.
    const name = typeof e.name === "string" ? e.name.slice(0, 100) : undefined
    const message = String(e.message ?? e).slice(0, 64 * 1024)
    const code = typeof e.code === "string" ? e.code.slice(0, 100) : undefined
    for (const text of [name, message, code]) if (text) budget.text(text)
    if (e.__ref) return { __err: { back: e.__ref, name, message, code } }
    const detail = await this.pack(e.detail, scope, depth + 1, budget)
    const ref = this.nextRef++
    this.thrown.set(ref, e)
    if (this.thrown.size > 200) this.thrown.delete(this.thrown.keys().next().value!)
    return { __err: { ref, name, message, code, detail } }
  }

  private unpack(v: unknown, depth = 0, fromModule = false): unknown {
    if (depth > MAX_DEPTH || v === null || typeof v !== "object") return v
    if (Array.isArray(v)) return v.map((x) => this.unpack(x, depth + 1, fromModule))
    const o = v as Record<string, any>
    const keys = Object.keys(o)
    if (keys.length === 2 && typeof o.__bytes === "string" && typeof o.buffer === "boolean") {
      const bytes = Buffer.from(o.__bytes, "base64")
      return o.buffer ? bytes : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    }
    if (keys.length !== 1) throw new Error("Invalid pipe value.")
    if (o.__undefined === true) return undefined
    if (typeof o.__bigint === "string") return BigInt(o.__bigint)
    if (typeof o.__number === "string") return Number(o.__number)
    if (typeof o.__date === "string") return new Date(o.__date)
    if (o.__map) return new Map(this.unpack(o.__map, depth + 1, fromModule) as [unknown, unknown][])
    if (o.__set) return new Set(this.unpack(o.__set, depth + 1, fromModule) as unknown[])
    if (typeof o.__fn === "number" && Object.keys(o).length === 1) {
      const id = o.__fn
      return (...args: unknown[]) => fromModule ? this.runCall(id, args) : this.request(id, args)
    }
    if (o.__res && Object.keys(o).length === 1) {
      const r = o.__res
      const empty = [101, 103, 204, 205, 304].includes(r.status)
      if (typeof r.body !== "string") throw new Error("Invalid pipe response.")
      return new Response(empty ? null : Buffer.from(r.body, "base64"), { status: r.status, headers: r.headers })
    }
    if (o.__err && Object.keys(o).length === 1) {
      const e = o.__err
      if (e.back !== undefined && this.thrown.has(e.back)) return this.thrown.get(e.back)
      const err: any = e.name === "Refusal" ? new Refusal(e.code, e.message, this.unpack(e.detail, depth + 1)) : Object.assign(new Error(e.message), e.code ? { code: e.code } : {})
      if (e.name && e.name !== "Refusal") err.name = e.name
      // Where it came from, so it is the same error if it goes back.
      if (e.ref !== undefined) Object.defineProperty(err, "__ref", { value: e.ref, enumerable: false })
      return err
    }
    if (o.__object && typeof o.__object === "object" && !Array.isArray(o.__object)) {
      return Object.fromEntries(Object.entries(o.__object).map(([k, x]) => [k, this.unpack(x, depth + 1, fromModule)]))
    }
    throw new Error("Invalid pipe value.")
  }
}
