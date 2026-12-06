import * as React from "react"
import { call, CallError, onChange } from "./api"

export type Loaded<T> = { data?: T; error?: CallError; loading: boolean; reload: () => void }

/**
 * The last answers, by tool and input: a screen opened again (a tab moved back to) shows what it had at once while it
 * reads again. Any change empties it, so nothing older than the last change is ever shown.
 */
const kept = new Map<string, unknown>()
const KEEP = 200
onChange(() => kept.clear())
const keep = (k: string, data: unknown) => {
  kept.delete(k)
  if (kept.size >= KEEP) kept.delete(kept.keys().next().value!)
  kept.set(k, data)
}

/** A tool's answer, read when the screen opens, again when its input changes, and again after any change. */
export function useTool<T = any>(tool: string | null, input?: unknown): Loaded<T> {
  const key = JSON.stringify(input ?? null)
  const k = `${tool}|${key}`
  const [state, setState] = React.useState<{ data?: T; error?: CallError; loading: boolean }>(() => ({ data: tool ? (kept.get(k) as T | undefined) : undefined, loading: !!tool }))
  const [tick, setTick] = React.useState(0)
  React.useEffect(() => onChange(() => setTick((t) => t + 1)), [])
  React.useEffect(() => {
    if (!tool) return
    let live = true
    setState((s) => ({ ...s, data: kept.has(k) ? (kept.get(k) as T) : s.data, loading: true }))
    call<T>(tool, input)
      .then((data) => {
        keep(k, data)
        if (live) setState({ data, loading: false })
      })
      .catch((e) => live && setState({ error: e instanceof CallError ? e : new CallError("failed", String(e?.message ?? e)), loading: false }))
    return () => {
      live = false
    }
  }, [tool, key, tick])
  return { ...state, reload: () => setTick((t) => t + 1) }
}
