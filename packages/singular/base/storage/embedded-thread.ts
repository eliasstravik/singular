import fs from "node:fs"
import { parentPort, workerData } from "node:worker_threads"
import { PGlite, types } from "@electric-sql/pglite"
import { create as archive } from "tar"

const port = parentPort!
const dir: string = workerData
const db = new PGlite(dir, { parsers: { [types.INT8]: Number, [types.NUMERIC]: Number, [types.DATE]: (v: string) => v } })

const operations = {
  async ready() { await db.waitReady },
  query: (sql: string, params?: any[]) => db.query(sql, params),
  exec: (sql: string) => db.exec(sql),
  async dump(file: string) {
    await db.exec("checkpoint")
    await db.fs?.syncToFs()
    const entries = fs.readdirSync(dir).filter((name) => name !== "postmaster.pid" && name !== "postmaster.opts")
    await archive({ cwd: dir, file, portable: true, mode: 0o600 }, entries)
  },
  async listen(channel: string) {
    await db.listen(channel, (value) => port.postMessage({ channel, value }))
  },
  unlisten: (channel: string) => db.unlisten(channel),
  close: () => db.close(),
}

port.on("message", async ({ id, op, args }: { id: number; op: keyof typeof operations; args: any[] }) => {
  try {
    const run = operations[op] as (...args: any[]) => Promise<unknown>
    port.postMessage({ id, value: await run(...args) })
  } catch (e: any) {
    port.postMessage({ id, error: { message: String(e?.message ?? e), code: e?.code, detail: e?.detail, constraint: e?.constraint } })
  }
})
