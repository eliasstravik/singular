// Languages and local formats in the web app: the person's language (their choice in Settings, You; then their
// browser; then the business's), the frame's messages (messages/<lang>.json in the package) and a plugin's own
// (plugins/<name>/messages/<lang>.json), and dates, numbers and money by the browser's own Intl. The same core as the
// server's (src/i18n-core.ts).
import * as React from "react"
import { enGB, enUS } from "react-day-picker/locale"
import en from "../../../messages/en.json"
import { type Format, type Lang, localeFor, makeFormat, type Messages, pickLang, setLanguages } from "../../../src/i18n-core.ts"
import { useTool } from "./hooks"
import { call } from "./api"
import { hearWords, pluginMessages, setPluginMessages, wordsVersion } from "./words"

export { LANGS, langName, type Lang, type Format } from "../../../src/i18n-core.ts"

/** English is built in; a pack (the business's languages/<lang>.json) comes from the server when it is the one in use. */
const FRAME: Record<Lang, Messages> = { en }
const browser = (): string[] => (typeof navigator !== "undefined" ? [...(navigator.languages?.length ? navigator.languages : [navigator.language])].filter((x): x is string => typeof x === "string" && !!x) : [])

function frameFormat(choice?: string, business?: string, plugin?: Partial<Record<Lang, Messages>>): Format {
  const lang = pickLang(choice, browser(), business)
  const own: Partial<Record<Lang, Messages>> = { en: { ...FRAME.en, ...(plugin?.en ?? {}) }, [lang]: { ...(FRAME[lang] ?? {}), ...(plugin?.[lang] ?? {}) } }
  return makeFormat(lang, localeFor(lang, browser()), own, FRAME.en!)
}

/** The languages there are (English and each pack), named in themselves: for the pickers. */
export function useLanguages(): { tag: string; name: string }[] {
  const l = useTool<{ tag: string; name: string }[]>("ui.languages")
  return l.data ?? [{ tag: "en", name: "English" }]
}

/** The formats in use now: set by the frame once it knows the person, read by parts drawn outside React too. */
let current: Format = frameFormat()
const Ctx = React.createContext<Format | null>(null)

/** The frame's language for everything under it: the person's choice, then their browser, then the business's. */
export function FormatProvider({ choice, business, children }: { choice?: string; business?: string; children: React.ReactNode }) {
  const langs = useLanguages()
  setLanguages(langs.map((l) => l.tag))
  const want = pickLang(choice, browser(), business)
  const pack = useTool<Record<Lang, Messages>>(want !== "en" ? "ui.messages" : null, want !== "en" ? { frame: want } : undefined)
  if (pack.data?.[want]) FRAME[want] = pack.data[want]!
  const f = React.useMemo(() => frameFormat(choice, business), [choice, business, langs.length, pack.data])
  current = f
  React.useEffect(() => {
    if (typeof document !== "undefined") document.documentElement.lang = f.lang
  }, [f.lang])
  return <Ctx.Provider value={f}>{children}</Ctx.Provider>
}

/** The person's formats and the frame's words: f.t("id"), f.date(d), f.money(120, "SEK"), f.ago(at). */
export function useFormat(): Format {
  return React.useContext(Ctx) ?? current
}

/** A page outside the frame (a Site page) in the visitor's language, as the server picked it. */
export function setFormatLang(lang: string | undefined) {
  if (lang && lang !== current.lang) current = frameFormat(lang)
}

/** The formats outside React (a toast, a helper): the same as useFormat's. */
export const format = () => current

export function roleName(f: Format, role: string): string {
  const key = `role.${role}`
  const name = f.t(key)
  return name === key ? role : name
}

export { setPluginMessages } from "./words"

/** Plugins whose words were asked for once, for a part drawn without a screen. */
const asked = new Set<string>()

/** A plugin's own words over the frame's: its messages/<lang>.json, a missing one in English, then the frame's. */
export function usePluginFormat(plugin: string | undefined): Format {
  const base = useFormat()
  const v = React.useSyncExternalStore(hearWords, wordsVersion, wordsVersion)
  const m = plugin ? pluginMessages(plugin) : undefined
  React.useEffect(() => {
    if (!plugin || pluginMessages(plugin) || asked.has(plugin)) return
    asked.add(plugin)
    call<Partial<Record<Lang, Messages>>>("ui.messages", { plugin })
      .then((x) => setPluginMessages(plugin, x ?? {}))
      .catch(() => asked.delete(plugin))
  }, [plugin])
  return React.useMemo(() => (plugin && m ? makeFormat(base.lang, base.locale, { en: { ...FRAME.en, ...(m.en ?? {}) }, [base.lang]: { ...(FRAME[base.lang] ?? {}), ...(m[base.lang] ?? {}) } }, FRAME.en!) : base), [plugin, m, base, v])
}

/** The calendar's own words and first weekday, for the language and region in use. */
export function dayLocale() {
  const f = current
  return /^en-(US|CA|PH)$/i.test(f.locale) || f.locale === "en" ? enUS : enGB
}
