// A plugin's own words (its messages/<lang>.json, by language), kept for the page's life. They come with its screen's
// code, so a screen never draws before them; the screens' loader (api.ts) and the formats (format.tsx) share them.
type Words = Partial<Record<string, Record<string, string>>>
const kept = new Map<string, Words>()
const hearers = new Set<() => void>()
let version = 0

/** Keep a plugin's words: every part that uses them draws again. */
export function setPluginMessages(plugin: string, m: Words | undefined) {
  if (!m || typeof m !== "object") return
  kept.set(plugin, m)
  version++
  for (const fn of hearers) fn()
}
export const pluginMessages = (plugin: string) => kept.get(plugin)
export const wordsVersion = () => version
export const hearWords = (fn: () => void) => (hearers.add(fn), () => void hearers.delete(fn))
