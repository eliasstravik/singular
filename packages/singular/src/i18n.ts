// Languages on the server: the frame's message files (messages/<lang>.json in the package) and each plugin's own
// (plugins/<name>/messages/<lang>.json), read when they change, and a person's formats from them. The shared core is i18n-core.ts.
import { AsyncLocalStorage } from "node:async_hooks"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { type Format, LANG_TAG, type Lang, languages, localeFor, makeFormat, type Messages, pickLang, setLanguages } from "./i18n-core.ts"

export { LANGS, langName, type Lang, type Format, pickLang, localeFor, languages } from "./i18n-core.ts"

const read = (file: string): Messages | undefined => {
  try {
    const m = JSON.parse(fs.readFileSync(file, "utf8"))
    return m && typeof m === "object" && !Array.isArray(m) ? Object.fromEntries(Object.entries(m).filter(([, v]) => typeof v === "string")) as Messages : undefined
  } catch {
    return undefined
  }
}

/** The message files in a folder, by language: <lang>.json for each language there is here. */
export function messagesIn(dir: string): Partial<Record<Lang, Messages>> {
  const out: Partial<Record<Lang, Messages>> = {}
  for (const l of languages()) {
    const m = read(path.join(dir, `${l}.json`))
    if (m) out[l] = m
  }
  return out
}

/** English, built in: the frame's own words. */
const ENGLISH = read(fileURLToPath(new URL("../messages/en.json", import.meta.url))) ?? {}
let packs: Partial<Record<Lang, Messages>> = {}
let active = ""
const packsByRoot = new Map<string, { stamp: string; messages: Partial<Record<Lang, Messages>> }>()

/**
 * The business's language packs: languages/<lang>.json in its repo, each the frame's messages translated (an agent
 * makes one from English's: same ids, ICU messages). They make those languages there to pick.
 */
export function loadPacks(root: string) {
  const dir = path.join(root, "languages")
  let files: [string, string][] = []
  try {
    files = fs.readdirSync(dir).sort().flatMap((f) => {
      const l = f.slice(0, -5)
      if (!f.endsWith(".json") || l === "en" || !LANG_TAG.test(l)) return []
      try {
        const { mtimeMs, size, ino } = fs.statSync(path.join(dir, f))
        return [[l, `${l}:${mtimeMs}:${size}:${ino}`]]
      } catch {
        return []
      }
    })
  } catch {}
  const stamp = files.map(([, at]) => at).join("\n")
  const had = packsByRoot.get(root)
  if (had?.stamp !== stamp) {
    const found: Partial<Record<Lang, Messages>> = {}
    for (const [l] of files) {
      const m = read(path.join(dir, `${l}.json`))
      if (m) found[l] = m
    }
    packsByRoot.set(root, { stamp, messages: found })
  }
  if (active !== root || packs !== packsByRoot.get(root)!.messages) {
    active = root
    packs = packsByRoot.get(root)!.messages
    setLanguages(Object.keys(packs))
  }
}

/** The frame's own messages, by language: English and each pack. */
export const frameMessages = (): Partial<Record<Lang, Messages>> => ({ en: ENGLISH, ...packs })

/** A day as YYYY-MM-DD in a time zone: the form every reader, person or agent, reads one way. */
export function isoDay(d: Date, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}`
}

/** A time of day as HH:MM (24 hours) in a time zone. */
export function isoTime(d: Date, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]))
  return `${p.hour}:${p.minute}`
}

/** A person's formats on the server: their choice, then what their browser asks for, then the business's language. */
export function formatFor(o: { choice?: string; accept?: string; business?: string; plugin?: Partial<Record<Lang, Messages>> }): Format {
  const lang = pickLang(o.choice, o.accept, o.business)
  const frame = frameMessages()
  const own: Partial<Record<Lang, Messages>> = {}
  for (const l of languages()) own[l] = { ...(frame[l] ?? {}), ...(o.plugin?.[l] ?? {}) }
  return makeFormat(lang, localeFor(lang, o.accept), own, ENGLISH)
}


const english = makeFormat("en", "en", { en: ENGLISH }, ENGLISH)
type ServerLanguage = { format: Format; accept?: string; person?: string }
const current = new AsyncLocalStorage<ServerLanguage>()
/** Keep each request's language independent of concurrent requests. */
export function withServerLanguage<T>(root: string, accept: string | undefined, business: string | undefined, fn: () => T): T {
  loadPacks(root)
  return current.run({ accept, format: formatFor({ accept, business }) }, fn)
}
export async function serverPerson(id: string, format: (accept?: string) => Promise<Format>) {
  const request = current.getStore()
  if (!request || request.person === id) return
  request.format = await format(request.accept)
  request.person = id
}
export const serverLang = () => current.getStore()?.format.lang ?? "en"

export function serverText(id: string, values?: Record<string, unknown>): string {
  return (current.getStore()?.format ?? english).t(id, values)
}
