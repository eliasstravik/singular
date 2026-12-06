// Shared rate limits: a plugin names one in its plugin.json ({ "blitz": { "calls": 10, "per": "second" } }) and every
// call through it, in any job on any box on the same database, waits its turn instead of failing. One row per limit in
// Singular's own database keeps the moments of the last `calls` turns: a new turn comes at once while fewer than
// `calls` were taken in the last period, else one period after the oldest of them. So at most `calls` start in any
// period, a burst up to `calls` goes at once, and the rest follow as the window moves. One statement takes a turn under
// the row's lock, so two boxes never share one; the database's own clock decides, so boxes whose clocks differ agree.
import { type Limit, PERIOD_MS } from "./manifest.ts"

type Q = (sql: string, params?: unknown[]) => Promise<any[]>

/** What Storage offers the base plugins, as need("limits"). */
export type LimitsApi = {
  /**
   * Take one turn of a plugin's named limit and wait until it comes; answers how long it waited (ms). A name the
   * plugin's plugin.json does not give is refused, unless `ifNamed` (then it answers 0 at once): Accounts asks so.
   */
  wait: (plugin: { name: string; dir: string; from: string }, name: string, opts?: { ifNamed?: boolean }) => Promise<number>
}

/** The table, in Storage's own schema. */
export const limitsTable = (schema: string) => `create table if not exists ${schema}.limits (plugin text not null, name text not null, times timestamptz[] not null, primary key (plugin, name))`

/** Take one turn: answers how many ms to wait before it comes (0: now). */
export async function take(q: Q, schema: string, plugin: string, name: string, limit: Limit): Promise<number> {
  const [r] = await q(
    `insert into ${schema}.limits as l (plugin, name, times) values ($1, $2, array[clock_timestamp()])
     on conflict (plugin, name) do update set times = (
       select case when n >= $3::int then l.times[n - $3::int + 2 : n] || greatest(x.now, l.times[n - $3::int + 1] + make_interval(secs => $4::float8))
                   else l.times || greatest(x.now, l.times[n]) end
       from (select clock_timestamp() as now, cardinality(l.times) as n) x)
     returning greatest(0, extract(epoch from (times[cardinality(times)] - clock_timestamp())) * 1000)::float8 as wait`,
    [plugin, name, limit.calls, PERIOD_MS[limit.per] / 1000],
  )
  return Math.ceil(Number(r?.wait ?? 0))
}

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
