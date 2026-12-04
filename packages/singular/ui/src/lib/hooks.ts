import * as React from "react"
import { call, CallError, onChange } from "./api"

export type Loaded<T> = { data?: T; error?: CallError; loading: boolean; reload: () => void }

/** A tool's answer, read when the screen opens, again when its input changes, and again after any change. */
export function useTool<T = any>(tool: string | null, input?: unknown): Loaded<T> {
  const [state, setState] = React.useState<{ data?: T; error?: CallError; loading: boolean }>({ loading: !!tool })
  const [tick, setTick] = React.useState(0)
  const key = JSON.stringify(input ?? null)
  React.useEffect(() => onChange(() => setTick((t) => t + 1)), [])
  React.useEffect(() => {
    if (!tool) return
    let live = true
    setState((s) => ({ ...s, loading: true }))
    call<T>(tool, input)
      .then((data) => live && setState({ data, loading: false }))
      .catch((e) => live && setState({ error: e instanceof CallError ? e : new CallError("failed", String(e?.message ?? e)), loading: false }))
    return () => {
      live = false
    }
  }, [tool, key, tick])
  return { ...state, reload: () => setTick((t) => t + 1) }
}
