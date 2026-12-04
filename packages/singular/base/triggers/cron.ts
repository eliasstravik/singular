// Schedules: the five fields every agent knows (minute, hour, day of the month, month, day of the week), read by a
// cron library that knows time zones (croner), in the business's time zone, and said back in plain words. Across a
// daylight-saving change a schedule fires once: a time that happens twice runs the first time, and a time that is
// skipped runs at the next time that exists.
import { Cron as Croner } from "croner"

export type Cron = { text: string; job: Croner }

const SHORT: Record<string, string> = { "@hourly": "0 * * * *", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@weekly": "0 0 * * 0", "@monthly": "0 0 1 * *", "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *" }
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const RANGES: Record<string, [number, number, string]> = { minute: [0, 59, "minute"], hour: [0, 23, "hour"], day: [1, 31, "day of the month"], month: [1, 12, "month"], dayofweek: [0, 7, "day of the week"] }

export class CronError extends Error {}

/** Read a schedule. Throws a CronError that says what is wrong, in plain words. */
export function parseCron(given: string): Cron {
  const text = given.trim()
  const pattern = SHORT[text.toLowerCase()] ?? text
  if (pattern.split(/\s+/).length !== 5) throw new CronError(`"${given}" is not a schedule: five fields (minute hour day month weekday), like "0 9 * * 1-5" for every weekday at 09:00.`)
  try {
    return { text, job: new Croner(pattern, { paused: true, mode: "5-part" }) }
  } catch (e: any) {
    const m = /Invalid value for (\w+): (\S+)/i.exec(String(e?.message))
    const r = m && RANGES[m[1]!.toLowerCase()]
    if (r) throw new CronError(`"${given}" is not a schedule: the ${r[2]} is between ${r[0]} and ${r[1]}.`)
    throw new CronError(`"${given}" is not a schedule: ${String(e?.message ?? e).replace(/^CronPattern:\s*/, "")}.`)
  }
}

/**
 * The run of a schedule in the minute up to `at`, in a time zone: the moment it runs, or undefined. Asking again
 * within the minute gives the same moment, so it is a slot that runs once, on any number of boxes.
 */
export function due(c: Cron, at: Date, timeZone: string): Date | undefined {
  const job = new Croner(SHORT[c.text.toLowerCase()] ?? c.text, { paused: true, mode: "5-part", timezone: timeZone })
  // Read from an hour back, so a run the library moved past a skipped hour is still seen in its minute.
  const end = at.getTime()
  for (let next = job.nextRun(new Date(end - 61 * 60_000)), i = 0; next && next.getTime() <= end && i < 100; next = job.nextRun(next), i++)
    if (next.getTime() > end - 60_000) return next
  return undefined
}

const two = (n: number) => String(n).padStart(2, "0")
const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"}`
const num = (s: string, lo: number, hi: number) => (/^\d+$/.test(s) && Number(s) >= lo && Number(s) <= hi ? Number(s) : undefined)
const day = (s: string) => {
  const i = DAYS.indexOf(s.toLowerCase())
  const n = i >= 0 ? i : num(s, 0, 7)
  return n === undefined ? undefined : n % 7
}
/** The days of the week a field names, when it is a plain list or range of them. */
function days(field: string): number[] | undefined {
  const out = new Set<number>()
  for (const part of field.split(",")) {
    const [a, b] = part.split("-")
    const x = day(a!)
    const y = b === undefined ? x : day(b)
    if (x === undefined || y === undefined || (b !== undefined && Number(y) < Number(x) && y !== 0)) return undefined
    const end = b !== undefined && y === 0 ? 7 : y
    for (let n = x; n <= end; n++) out.add(n % 7)
  }
  return [...out].sort((p, q) => p - q)
}

/** A schedule in plain words: "Every weekday 09:00". The fields themselves when there are no simple words for it. */
export function describe(c: Cron): string {
  const [m, h, d, mo, w] = (SHORT[c.text.toLowerCase()] ?? c.text).split(/\s+/) as [string, string, string, string, string]
  const plain = `On the schedule "${c.text}"`
  if (mo !== "*") return plain
  if (d === "*" && w === "*" && h === "*") {
    if (m === "*") return "Every minute"
    const step = /^\*\/(\d+)$/.exec(m)
    if (step && 60 % Number(step[1]) === 0) return `Every ${step[1]} minutes`
    const at = num(m, 0, 59)
    if (at !== undefined) return at === 0 ? "Every hour" : `Every hour at :${two(at)}`
    return plain
  }
  const minute = num(m, 0, 59)
  const hour = num(h, 0, 23)
  if (minute === undefined || hour === undefined) return plain
  const at = `${two(hour)}:${two(minute)}`
  if (d === "*" && w === "*") return `Every day ${at}`
  if (d === "*") {
    const list = days(w)
    if (!list) return plain
    if (list.join() === "1,2,3,4,5") return `Every weekday ${at}`
    if (list.join() === "0,6") return `Every Saturday and Sunday ${at}`
    if (list.length === 1) return `Every ${DAY_NAMES[list[0]!]} ${at}`
    return `Every ${list.map((x) => DAY_NAMES[x]).join(", ").replace(/, ([^,]*)$/, " and $1")} ${at}`
  }
  const dom = num(d, 1, 31)
  if (w === "*" && dom !== undefined) return `Every month on the ${ordinal(dom)}, ${at}`
  return plain
}
