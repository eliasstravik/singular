// The job queue every base plugin shares: pg-boss (a standard queue on plain Postgres), in Singular's own database,
// in its own schema no plugin can read. On a server it keeps a small pool of its own; in dev it runs on the embedded
// database through pg-boss's own adapter. Several boxes on one database share it: each job goes to one of them, a job
// whose box stopped is taken up again, and a new job wakes the workers at once (LISTEN/NOTIFY). Durable steps stay in
// Triggers' own tables (a job of named steps); the queue says when and where a job runs.
import { PgBoss, fromPglite } from "pg-boss"

export type SendOptions = {
  /** Not before this time. */
  after?: Date
  /** Tries after the first one fails, with waits that grow from `wait` seconds. 0 by default: the plugin keeps its own tries. */
  tries?: number
  wait?: number
  /** At most one job waiting with this key. */
  key?: string
}

/** What Storage offers the base plugins, as need("queue"). */
export type QueueApi = {
  send: (queue: string, data: Record<string, unknown>, opts?: SendOptions) => Promise<string | null>
  /** Run fn for each job of the queue on this box, at most atOnce at a time. A throw is a failed try. */
  work: (queue: string, fn: (data: any) => Promise<void>, opts?: { atOnce?: number }) => Promise<void>
  /** Stop taking jobs of the queue on this box; the ones under way finish. */
  off: (queue: string) => Promise<void>
}

/** The schema pg-boss keeps its tables in. */
export const QUEUE_SCHEMA = "singular_queue"

export async function startQueue(where: { url: string } | { pglite: unknown }, log: (line: string) => void): Promise<QueueApi & { stop: () => Promise<void> }> {
  const boss =
    "url" in where
      ? new PgBoss({ connectionString: where.url, schema: QUEUE_SCHEMA, max: 3, application_name: "singular-queue" } as any)
      : new PgBoss({ db: fromPglite(where.pglite as any), schema: QUEUE_SCHEMA } as any)
  boss.on("error", (e: any) => log(`the queue: ${e?.message ?? e}`))
  await boss.start()
  const made = new Map<string, Promise<void>>()
  const queue = (name: string) => {
    let p = made.get(name)
    if (!p) {
      p = (async () => {
        if (!(await boss.getQueue(name))) await boss.createQueue(name).catch(async (e) => {
          // Another box made it at the same moment.
          if (!(await boss.getQueue(name))) throw e
        })
      })()
      made.set(name, p)
      p.catch(() => made.delete(name))
    }
    return p
  }
  // A box the updater only tries out (SINGULAR_CANDIDATE) proves it starts: it takes no jobs.
  const candidate = !!process.env.SINGULAR_CANDIDATE
  let stopped = false
  return {
    async send(name, data, opts = {}) {
      await queue(name)
      return boss.send(name, data, {
        ...(opts.after ? { startAfter: opts.after } : {}),
        retryLimit: opts.tries ?? 0,
        ...(opts.tries ? { retryDelay: opts.wait ?? 15, retryBackoff: true } : {}),
        ...(opts.key ? { singletonKey: opts.key } : {}),
        // A job that runs longer is given up by the queue: long work goes in slices that step aside (job.slices).
        expireInSeconds: 15 * 60,
      } as any)
    },
    async work(name, fn, opts = {}) {
      if (candidate || stopped) return
      await queue(name)
      await boss.work(name, { batchSize: 1, localConcurrency: opts.atOnce ?? 1, pollingIntervalSeconds: 1 } as any, async (jobs: any[]) => {
        for (const j of jobs) await fn(j.data)
      })
    },
    async off(name) {
      await boss.offWork(name, { wait: true } as any).catch(() => {})
    },
    async stop() {
      stopped = true
      await boss.stop({ graceful: true, wait: true, timeout: 20_000 } as any).catch((e: any) => log(`the queue did not stop cleanly: ${e?.message ?? e}`))
    },
  }
}
