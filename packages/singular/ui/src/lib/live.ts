// The live line: one WebSocket per open page (at /_live), shared by every channel the page hears. It joins again
// after the line drops, waiting a little longer each time. A page never speaks on it: it calls a tool.
import * as React from "react"
import { inChat } from "./api"

type Listener = { onEvent: (event: string, data: any) => void; onPresence?: (present: any[]) => void; onRefused?: (why: string) => void }
const channels = new Map<string, Set<Listener>>()
let ws: WebSocket | undefined
let wait = 500
let opening = false

const say = (m: unknown) => {
  if (ws?.readyState === 1) ws.send(JSON.stringify(m))
}

function open() {
  if (opening || inChat || typeof WebSocket === "undefined") return
  opening = true
  const s = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/_live`)
  ws = s
  s.onopen = () => {
    opening = false
    wait = 500
    for (const ch of channels.keys()) say({ t: "join", ch })
  }
  s.onmessage = (e) => {
    let m: any
    try {
      m = JSON.parse(String(e.data))
    } catch {
      return
    }
    const ls = channels.get(m.ch)
    if (!ls) return
    for (const l of ls) {
      if (m.t === "event") l.onEvent(m.event, m.data)
      else if ((m.t === "presence" || m.t === "joined") && m.present) l.onPresence?.(m.present)
      else if (m.t === "refused") l.onRefused?.(m.message)
    }
  }
  s.onclose = () => {
    opening = false
    ws = undefined
    if (!channels.size) return
    setTimeout(open, wait)
    wait = Math.min(wait * 2, 15_000)
  }
}

/** Hear a channel. Returns a function that stops hearing it. */
export function listen(ch: string, l: Listener): () => void {
  let set = channels.get(ch)
  const first = !set
  if (!set) channels.set(ch, (set = new Set()))
  set.add(l)
  if (!ws) open()
  else if (first) say({ t: "join", ch })
  return () => {
    set!.delete(l)
    if (!set!.size) {
      channels.delete(ch)
      say({ t: "leave", ch })
    }
  }
}

/**
 * A channel's events in a screen or a Site page: useChannel("bookings.table.7", (event, data) => …). Returns who is
 * there (when the channel has presence) and why it was refused, if it was.
 */
export function useChannel(ch: string | null, onEvent: (event: string, data: any) => void): { present: any[]; refused?: string } {
  const [present, setPresent] = React.useState<any[]>([])
  const [refused, setRefused] = React.useState<string>()
  const latest = React.useRef(onEvent)
  latest.current = onEvent
  React.useEffect(() => {
    if (!ch) return
    setRefused(undefined)
    return listen(ch, { onEvent: (e, d) => latest.current(e, d), onPresence: setPresent, onRefused: setRefused })
  }, [ch])
  return { present, refused }
}
