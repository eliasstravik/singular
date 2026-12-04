// Languages and local formats, shared by the web app and the server: messages in the ICU message format (read by
// FormatJS's intl-messageformat), and dates, numbers and money by the platform's own Intl. No fixed locale anywhere:
// each person's language (their choice, then their browser, then the business's), in their region's way when the
// browser names one (British English, American English). English is built in and complete; any other language is a
// pack: a file of the same messages, translated (an agent makes one from English's). A missing message falls back to
// English, then to its id.
import { IntlMessageFormat } from "intl-messageformat"

/** The language built in. Others are packs (a business's languages/<lang>.json, a plugin's messages/<lang>.json). */
export const LANGS: readonly string[] = ["en"]
/** A language's tag: "en", "sv", "pt-BR". */
export type Lang = string
/** A language named in itself: "English", "svenska". */
export function langName(l: Lang): string {
  try {
    const n = new Intl.DisplayNames([l], { type: "language" }).of(l)
    return n ? n.charAt(0).toLocaleUpperCase(l) + n.slice(1) : l
  } catch {
    return l
  }
}
/** Whether a text is a language's tag a pack may be named by. */
export const LANG_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

export type Messages = Record<string, string>

let available: readonly string[] = LANGS
/** The languages there are here: English and each pack. */
export function setLanguages(list: readonly string[]) {
  available = ["en", ...list.filter((l) => l !== "en" && LANG_TAG.test(l))]
}
export const languages = () => available

const isLang = (x: unknown): x is Lang => typeof x === "string" && available.includes(x)

/**
 * The language to use: the person's own choice ("auto" or none: not chosen), then the first of their browser's
 * languages Singular has, then the business's, then English.
 */
export function pickLang(choice: string | undefined, browser: readonly string[] | string | undefined, business: string | undefined): Lang {
  if (isLang(choice)) return choice
  const list = typeof browser === "string" ? browser.split(",").map((x) => x.split(";")[0]!.trim()) : (browser ?? [])
  for (const b of list) {
    const exact = available.find((l) => l.toLowerCase() === b.toLowerCase())
    if (exact) return exact
    const base = b.toLowerCase().split("-")[0]
    if (isLang(base)) return base
  }
  return isLang(business) ? business : "en"
}

/** The locale for formats: the browser's own tag when it is this language (its region's way), else the language. */
export function localeFor(lang: Lang, browser: readonly string[] | string | undefined): string {
  const list = typeof browser === "string" ? browser.split(",").map((x) => x.split(";")[0]!.trim()) : (browser ?? [])
  const own = list.find((b) => b.toLowerCase().split("-")[0] === lang && b.includes("-"))
  try {
    if (own && Intl.DateTimeFormat.supportedLocalesOf(own).length) return own
  } catch {}
  return lang
}

export type Format = {
  lang: Lang
  locale: string
  /** A message by id, with its values: from this language, else English, else the id itself. */
  t: (id: string, values?: Record<string, unknown>) => string
  /** A date in the locale's own numbers ("2026-12-02" in Swedish, "02/12/2026" in British English). */
  date: (d: Date | string | number, timeZone?: string) => string
  /** A date in words ("2 Dec 2026", "2 dec. 2026"). */
  day: (d: Date | string | number, timeZone?: string) => string
  /** A time of day, in the locale's clock. */
  time: (d: Date | string | number, timeZone?: string) => string
  /** A date and time. */
  dateTime: (d: Date | string | number, timeZone?: string) => string
  dateRange: (from: Date, to: Date) => string
  /** A weekday's name. */
  weekday: (d: Date | string | number, timeZone?: string) => string
  number: (n: number, options?: Intl.NumberFormatOptions) => string
  money: (amount: number, currency: string) => string
  /** When, in a few words: "just now", "5 minutes ago", "yesterday", a weekday, or the date. */
  ago: (when: Date | string | number | null | undefined, now?: number) => string
}

const at = (d: Date | string | number) => (d instanceof Date ? d : new Date(d))
const formats = new Map<string, IntlMessageFormat>()

/** One person's formats: their language's messages over English's (both: the frame's, then a plugin's own). */
export function makeFormat(lang: Lang, locale: string, own: Partial<Record<Lang, Messages>>, english: Messages): Format {
  const mine = own[lang] ?? {}
  const t = (id: string, values?: Record<string, unknown>) => {
    const text = mine[id] ?? own.en?.[id] ?? english[id]
    if (text === undefined) return id
    const usedLang = mine[id] !== undefined ? lang : "en"
    const key = `${usedLang}\u0000${text}`
    let f = formats.get(key)
    if (!f) {
      try {
        f = new IntlMessageFormat(text, usedLang === lang ? locale : "en", undefined, { ignoreTag: true })
      } catch {
        return text
      }
      formats.set(key, f)
    }
    try {
      return String(f.format(values as any))
    } catch {
      return text
    }
  }
  const dt = (o: Intl.DateTimeFormatOptions) => (d: Date | string | number, timeZone?: string) => new Intl.DateTimeFormat(locale, { ...o, ...(timeZone ? { timeZone } : {}) }).format(at(d))
  const date = dt({ year: "numeric", month: "2-digit", day: "2-digit" })
  const day = dt({ day: "numeric", month: "short", year: "numeric" })
  const time = dt({ hour: "2-digit", minute: "2-digit" })
  const dateTime = dt({ year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
  const weekday = dt({ weekday: "long" })
  return {
    lang,
    locale,
    t,
    date,
    day,
    time,
    dateTime,
    weekday,
    dateRange: (from, to) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).formatRange(from, to),
    number: (n, o) => new Intl.NumberFormat(locale, o).format(n),
    money: (amount, currency) => new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount),
    ago: (when, now = Date.now()) => {
      if (when === null || when === undefined || when === "") return ""
      const d = at(when)
      const s = Math.max(0, (now - d.getTime()) / 1000)
      const rel = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
      if (s < 60) return t("time.justNow")
      if (s < 3600) return rel.format(-Math.floor(s / 60), "minute")
      const today = new Date(now)
      const days = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86400000)
      if (days === 0) return rel.format(-Math.floor(s / 3600), "hour")
      if (days === 1) return rel.format(-1, "day")
      if (days < 7) return weekday(d)
      return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) }).format(d)
    },
  }
}
