// The sign-in engine's way into the database: a Kysely dialect over a plugin's own Db (Storage's walled corner), so
// Better Auth's tables live in Members' or Users' own schema, reached as that plugin's own role, like any plugin's.
import { AsyncLocalStorage } from "node:async_hooks"
import { databaseAway } from "./router.ts"
import { type CompiledQuery, type DatabaseConnection, type Dialect, type Driver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler, type QueryResult, type TransactionSettings } from "kysely"
import type { Db, TxDb } from "./types.ts"

const dbFailure = new AsyncLocalStorage<{ error?: unknown }>()

// Better Auth's key verifier can turn a database failure into an invalid-key result. Keep the actual error for this request.
export async function authDatabaseRequest<T>(run: () => Promise<T>): Promise<T> {
  const request: { error?: unknown } = {}
  return dbFailure.run(request, async () => {
    const result = await run().catch((e) => { throw request.error ?? e })
    if (request.error) throw request.error
    return result
  })
}

function recordFailure(error: unknown): never {
  const request = dbFailure.getStore()
  if (request && databaseAway(error)) request.error ??= error
  throw error
}

type Run = (sql: string, params: readonly unknown[]) => Promise<any[]>

class Conn implements DatabaseConnection {
  private db: () => Db
  /** While a transaction is open: its statements, and how to end it. */
  private tx?: { run: Run; end: (ok: boolean) => void; done: Promise<unknown> }
  constructor(db: () => Db) {
    this.db = db
  }
  async begin() {
    let started!: (run: Run) => void
    const ready = new Promise<Run>((r) => (started = r))
    let end!: (ok: boolean) => void
    const finish = new Promise<boolean>((r) => (end = r))
    const done = this.db()
      .tx(async (t: TxDb) => {
        started((sql, params) => t.query(sql, params as unknown[]))
        if (!(await finish)) throw new RolledBack()
      })
      .catch((e) => {
        if (!(e instanceof RolledBack)) recordFailure(e)
      })
    // A transaction that failed to start says so here, not later.
    const run = await Promise.race([ready, done.then(() => undefined)])
    if (!run) throw new Error("The transaction did not start.")
    this.tx = { run, end, done }
  }
  async end(ok: boolean) {
    const t = this.tx
    this.tx = undefined
    if (!t) return
    t.end(ok)
    await t.done
  }
  async executeQuery<R>(q: CompiledQuery): Promise<QueryResult<R>> {
    try {
      const rows = this.tx ? await this.tx.run(q.sql, q.parameters) : await this.db().query(q.sql, q.parameters as unknown[])
      return { rows: rows as R[] }
    } catch (e) {
      recordFailure(e)
    }
  }
  async *streamQuery<R>(q: CompiledQuery): AsyncIterableIterator<QueryResult<R>> {
    yield await this.executeQuery<R>(q)
  }
}

class RolledBack extends Error {}

class SingularDriver implements Driver {
  private db: () => Db
  constructor(db: () => Db) {
    this.db = db
  }
  async init() {}
  async acquireConnection() {
    return new Conn(this.db)
  }
  async beginTransaction(c: DatabaseConnection, _s: TransactionSettings) {
    await (c as Conn).begin()
  }
  async commitTransaction(c: DatabaseConnection) {
    await (c as Conn).end(true)
  }
  async rollbackTransaction(c: DatabaseConnection) {
    await (c as Conn).end(false)
  }
  async releaseConnection() {}
  async destroy() {}
}

/** A Kysely dialect whose every statement goes through a plugin's Db: its own role, its own schema. */
export function singularDialect(db: () => Db): Dialect {
  return {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new SingularDriver(db),
    createIntrospector: (k: Kysely<any>) => new PostgresIntrospector(k),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  }
}
