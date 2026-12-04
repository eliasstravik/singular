import { Worker } from "node:worker_threads"

type Notice = (payload: string) => void
type Result = { rows: any[] }
type Op = "ready" | "query" | "exec" | "dump" | "listen" | "unlisten" | "close"
type Pending = { id: number; fail: (e: Error) => void; done: (value: any) => void }

/** PGlite runs synchronously. An overdue SQL statement ends its database thread so the app can keep answering. */
export class Embedded {
  private readonly dir: string
  private worker?: Worker
  private stopped = false
  private pending?: Pending
  private nextId = 0
  private serial: Promise<unknown> = Promise.resolve()
  private readonly notices = new Map<string, Set<Notice>>()

  constructor(dir: string) { this.dir = dir }

  private take<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.serial.then(fn)
    this.serial = next.catch(() => {})
    return next
  }

  private async connect() {
    if (this.stopped) throw new Error("The embedded database has closed.")
    if (this.worker) return this.worker
    const worker = new Worker(new URL(import.meta.filename.endsWith(".ts") ? "./embedded-thread.ts" : "./embedded-thread.js", import.meta.url), { workerData: this.dir, execArgv: [] })
    this.worker = worker
    worker.on("message", (m) => {
      if (this.worker !== worker) return
      if (m.channel) {
        for (const fn of this.notices.get(m.channel) ?? []) {
          try { fn(m.value) } catch {}
        }
      } else if (this.pending?.id === m.id) {
        const pending = this.pending!
        if (m.error) pending.fail(Object.assign(new Error(m.error.message), m.error))
        else pending.done(m.value)
      }
    })
    worker.on("error", (e) => {
      if (this.worker === worker) this.pending?.fail(e)
    })
    worker.on("exit", () => {
      if (this.worker !== worker) return
      this.worker = undefined
      this.pending?.fail(new Error("The embedded database stopped. Try again."))
    })
    try {
      await this.send(worker, "ready", [], 90_000)
      for (const channel of this.notices.keys()) await this.send(worker, "listen", [channel], 30_000)
      return worker
    } catch (e) {
      this.worker = undefined
      await worker.terminate()
      throw e
    }
  }

  private async send<T>(worker: Worker, op: Op, args: unknown[], ms = 0): Promise<T> {
    const id = ++this.nextId
    let timeout: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<T>((done, fail) => {
        this.pending = { id, done, fail }
        if (ms > 0) timeout = setTimeout(() => {
          // Wait for this worker to release the data files before starting its replacement.
          if (this.worker === worker) this.worker = undefined
          const error = Object.assign(new Error(`The embedded database query exceeded ${ms} ms and was stopped.`), { code: "57014" })
          void worker.terminate().then(() => fail(error), fail)
        }, ms)
        worker.postMessage({ id, op, args })
      })
    } finally {
      clearTimeout(timeout)
      this.pending = undefined
    }
  }

  ready() { return this.take(() => this.connect()) }

  query(sql: string, params?: unknown[]) {
    return this.take(async () => this.send<Result>(await this.connect(), "query", [sql, params], 30_000))
  }

  exec(sql: string) {
    return this.take(async () => this.send<Result[]>(await this.connect(), "exec", [sql], 30_000))
  }

  dump(file: string) {
    return this.take(async () => this.send<void>(await this.connect(), "dump", [file]))
  }

  transaction<T>(setup: string[], ms: number, fn: (query: (sql: string, params?: unknown[]) => Promise<any[]>) => Promise<T>) {
    return this.take(async () => {
      const worker = await this.connect()
      let series: Promise<unknown> = Promise.resolve()
      const query = (sql: string, params?: unknown[]) => {
        const job = series.then(async () => {
          if (this.worker !== worker) throw new Error("The embedded database stopped. Try again.")
          return (await this.send<Result>(worker, "query", [sql, params], ms)).rows
        })
        series = job.catch(() => {})
        return job
      }
      await query("begin")
      try {
        for (const line of setup) await query(line)
        const result = await fn(query)
        await query("commit")
        return result
      } catch (e) {
        if (this.worker === worker) await query("rollback").catch(() => {})
        throw e
      }
    })
  }

  listen(channel: string, fn: Notice) {
    return this.take(async () => {
      const worker = await this.connect()
      let list = this.notices.get(channel)
      if (!list) {
        await this.send(worker, "listen", [channel], 30_000)
        this.notices.set(channel, (list = new Set()))
      }
      list.add(fn)
      return () => this.take(async () => {
        list.delete(fn)
        if (list.size) return
        this.notices.delete(channel)
        if (this.worker) await this.send(this.worker, "unlisten", [channel], 30_000)
      })
    })
  }

  close() {
    return this.take(async () => {
      this.stopped = true
      const worker = this.worker
      if (!worker) return
      try {
        await this.send(worker, "close", [], 30_000)
      } finally {
        this.worker = undefined
        await worker.terminate()
      }
    })
  }
}
