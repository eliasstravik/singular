// Where a plugin's screen is drawn: it loads the screen's code, gives it its input, and keeps a broken screen from
// taking the frame down with it.
import * as React from "react"
import { AlertCircle } from "lucide-react"
import { call, keepTools, loadAhead, loadScreen, screenNow, toolsOf, type ScreenToolList } from "@/lib/api"
import * as appTools from "@/lib/app-tools"
import { inputFor, screenTools } from "@/lib/screen-tools"
import { Spinner } from "@/components/ui/spinner"
import { format, useFormat } from "@/lib/format"

export type ScreenInfo = { plugin: string; view: string; title: string; input?: any; inChat: boolean; expanded: boolean; expand?: () => void }
export const ScreenCtx = React.createContext<ScreenInfo | null>(null)
/** The screen being drawn: its plugin, view, input, and whether it is in a chat. */
export const useScreen = () => React.useContext(ScreenCtx)

class Guard extends React.Component<{ children: React.ReactNode; reset: string }, { error?: Error; reset: string }> {
  state: { error?: Error; reset: string } = { reset: this.props.reset }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  static getDerivedStateFromProps(p: { reset: string }, s: { reset: string }) {
    return p.reset !== s.reset ? { error: undefined, reset: p.reset } : null
  }
  render() {
    if (this.state.error) return <Problem title={format().t("screen.didNotDraw")} text={this.state.error.message} />
    return this.props.children
  }
}

export function Problem({ title, text }: { title: string; text?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-dashed p-4" role="alert">
      <p className="flex items-center gap-2 text-base font-medium sm:text-sm">
        <AlertCircle className="size-4 text-destructive" />
        {title}
      </p>
      {text && <p className="font-mono text-[0.8125rem] break-words whitespace-pre-wrap text-muted-foreground">{text}</p>}
    </div>
  )
}

/**
 * In a chat, the screen offers its plugin's tools as its app tools, scoped to the record it shows, for as long as it
 * is open: the chat app's agent, and an agent through Singular's search and execute, can act on what is on it.
 */
function useScreenTools(info: ScreenInfo, ready: boolean, given?: ScreenToolList) {
  const owner = React.useId()
  const input = JSON.stringify(info.input ?? null)
  React.useEffect(() => {
    if (!info.inChat || !ready) return
    keepTools(info.plugin, given)
    const tools = screenTools({ title: info.title, input: info.input }, toolsOf(info.plugin) ?? [])
    appTools.setTools(
      owner,
      tools.map((t) => appTools.entry(t, (args) => call(t.tool!, inputFor(t, args)))),
    )
    appTools.setShown({ title: info.title, plugin: info.plugin, view: info.view })
    return () => appTools.setTools(owner, undefined)
  }, [info.inChat, info.plugin, info.view, info.title, input, ready, given])
}

type Given = { code: string; css: string; tools?: ScreenToolList; messages?: Record<string, Record<string, string>> }

export function Screen({ info, given }: { info: ScreenInfo; given?: Given }) {
  const f = useFormat()
  const key = `${info.plugin}/${info.view}`
  // In a chat, a screen already here draws at once: no spinner, no trip through the chat app.
  const kept = () => {
    const comp = given ? undefined : screenNow(info.plugin, info.view)
    return comp ? { comp, key } : {}
  }
  const [state, setState] = React.useState<{ comp?: React.ComponentType<{ input?: any }>; error?: string; key?: string }>(kept)
  // Moved to a screen already here: drawn in this same pass, before the effect below catches up.
  const comp = state.key === key ? state.comp : kept().comp
  useScreenTools(info, !!comp, given?.tools)
  React.useEffect(() => {
    let live = true
    const now = kept()
    if (now.comp) {
      setState(now)
      return
    }
    setState({})
    loadScreen(info.plugin, info.view, given).then((r) => live && setState({ ...r, key }))
    return () => {
      live = false
    }
  }, [key, given?.code])
  // Shown bigger, in a chat: the plugin's other screens come ahead, so a move to one of its tabs is quick.
  const shown = !!comp
  React.useEffect(() => {
    if (shown && info.inChat && info.expanded) loadAhead(info.plugin, info.view)
  }, [shown, info.inChat, info.expanded, info.plugin])
  if (state.error && state.key === key && !comp) return <Problem title={f.t("screen.didNotLoad")} text={state.error} />
  if (!comp)
    return (
      <div className="flex min-h-24 items-center justify-center text-muted-foreground">
        <Spinner />
      </div>
    )
  const C = comp
  return (
    <ScreenCtx.Provider value={info}>
      <Guard reset={key}>
        <C input={info.input} />
      </Guard>
    </ScreenCtx.Provider>
  )
}
