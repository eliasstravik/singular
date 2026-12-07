// The screen kit: what a plugin's screens import as "@eliasstravik/singular/kit". The frame's own parts, so a
// plugin's screen looks and behaves like the rest: Vercel's UI SDK parts for behaviour, styled in shadcn's look, plus
// the ways to reach its tools. No pop-ups: no Dialog, AlertDialog or Sheet. A form or a question gets a page of its own
// (a view, or SubPage with a back link), and a yes to something that can't be undone is a ConfirmCard on that page.
import * as React from "react"
import * as ReactDOM from "react-dom"
import * as jsx from "react/jsx-runtime"
import { toast } from "@/components/ui/toast"
import { cn } from "cn"
import * as icons from "./icons"
import { call as callTool, CallError, changed, registerScreens } from "./lib/api"
import { useTool as useToolInner } from "./lib/hooks"
import { Link, useNav } from "./lib/router"
import { useScreen } from "./screen"
import { inChat } from "./lib/api"
import * as appTools from "./lib/app-tools"
import * as bridge from "./lib/bridge"
import { TableBody as BaseBody, TableRow, TableCell } from "./components/ui/table"
import { Button } from "./components/ui/button"

export * from "./components/ui/alert"
export * from "./components/ui/avatar"
export * from "./components/ui/badge"
export * from "./components/ui/button"
export * from "./components/ui/calendar"
export * from "./components/ui/chart"
export * from "./components/ui/card"
export * from "./components/ui/checkbox"
export * from "./components/ui/collapsible"
export * from "./components/ui/dropdown-menu"
export * from "./components/ui/empty"
export * from "./components/ui/field"
export * from "./components/ui/input"
export * from "./components/ui/kbd"
export * from "./components/ui/label"
export * from "./components/ui/page"
export * from "./components/ui/popover"
export * from "./components/ui/radio-group"
export * from "./components/ui/select"
export * from "./components/ui/separator"
export * from "./components/ui/skeleton"
export * from "./components/ui/spinner"
export * from "./components/ui/switch"
export { Table, TableHeader, TableFooter, TableHead, TableRow, TableCell, TableCaption } from "./components/ui/table"
export * from "./components/ui/textarea"
export * from "./components/ui/tooltip"
export { Tabs, TabsList, TabsTrigger, TabsContent, ViewTabs, Segmented } from "./components/ui/tabs"
export { toast, cn, Link, useNav, useScreen, CallError, icons }
/** Add key: a missing key typed right where it is missing, straight to the vault. openLink: a page outside, in a chat too. */
export { AddKey, useAddKey, openLink } from "./components/add-key"
/** Hear a live channel: useChannel("bookings.table.7", (event, data) => …) → { present, refused }. */
export { useChannel } from "./lib/live"
export { useFormat, usePluginFormat, useLanguages, langName } from "./lib/format"
export type { Format, Lang } from "./lib/format"

/** Run one of the business's tools, as the person looking. After a change, the screens read again. */
export async function call<T = any>(tool: string, input?: unknown): Promise<T> {
  const r = await callTool<T>(tool, input)
  changed()
  if ((r as any)?.waitingForApproval) toast("Waiting for a yes. It is on the Approvals page, in your menu.")
  return r
}

/** A tool's answer for a screen: { data, error, loading, reload }. Read again after any change. */
export const useTool = useToolInner

/** How many rows a screen shows in the chat before "Show all". */
export const CHAT_ROWS = 5

/**
 * A table's rows. In a chat, it shows the first five and a "Show all" that expands the screen to the whole page.
 */
export function TableBody({ children, ...rest }: React.ComponentProps<typeof BaseBody>) {
  const s = useScreen()
  const rows = React.Children.toArray(children)
  if (!s?.inChat || s.expanded || rows.length <= CHAT_ROWS) return React.createElement(BaseBody, rest, children)
  return React.createElement(
    BaseBody,
    rest,
    ...rows.slice(0, CHAT_ROWS),
    React.createElement(
      TableRow,
      { key: "__all" },
      React.createElement(
        TableCell,
        { colSpan: 99, className: "text-muted-foreground" },
        `${CHAT_ROWS} of ${rows.length} · `,
        React.createElement(Button, { variant: "link", className: "h-auto p-0 text-sm", onClick: () => s.expand?.() }, "Show all"),
      ),
    ),
  )
}

/** A list of things: in a chat, the first five and "Show all". */
export function Rows<T>({ items, children, empty }: { items: T[]; children: (item: T, i: number) => React.ReactNode; empty?: React.ReactNode }) {
  const s = useScreen()
  if (!items.length) return React.createElement(React.Fragment, null, empty ?? null)
  const limit = s?.inChat && !s.expanded && items.length > CHAT_ROWS
  const shown = limit ? items.slice(0, CHAT_ROWS) : items
  return React.createElement(
    React.Fragment,
    null,
    React.createElement("ul", { role: "list", className: "divide-y divide-foreground/5" }, shown.map((x, i) => React.createElement("li", { key: i, className: "py-3 text-base sm:text-sm" }, children(x, i)))),
    limit
      ? React.createElement(
          "p",
          { className: "border-t pt-2 text-base text-muted-foreground sm:text-sm" },
          `${CHAT_ROWS} of ${items.length} · `,
          React.createElement(Button, { variant: "link", className: "h-auto p-0 text-sm", onClick: () => s!.expand?.() }, "Show all"),
        )
      : null,
  )
}

/** Hand the kit, React and the screens' registry to the screens, which share the frame's own copies. */
export function installShared(kit: Record<string, unknown>) {
  registerScreens({ react: React, "react/jsx-runtime": jsx, "react/jsx-dev-runtime": { ...jsx, jsxDEV: (jsx as any).jsx }, "react-dom": ReactDOM, "@eliasstravik/singular/kit": kit })
}

export const inAChat = inChat

/**
 * A tool this screen offers in a chat (an MCP App's app tool), for as long as it is on screen: the chat's agent sees
 * it, and an agent through Singular's search and execute calls it as tools.screen.<name>(input). It runs here, in the
 * screen, so it can act on what the screen holds (select a row, fill a form, go to a tab) or call the plugin's tools
 * as the person with call(…) (a send, spend or delete still waits for their yes). The screen's plugin tools are
 * offered already, scoped to the record it shows: add only what the screen itself knows. Outside a chat it does
 * nothing. The name: letters, digits, dot, underscore or dash; the description's first line is what an agent sees
 * first; input is a JSON Schema for an object.
 */
export function useAppTool(
  name: string,
  def: { title?: string; description: string; input?: Record<string, unknown>; readOnly?: boolean },
  run: (input: any) => unknown | Promise<unknown>,
) {
  const owner = React.useId()
  const latest = React.useRef(run)
  latest.current = run
  const key = JSON.stringify([name, def])
  React.useEffect(() => {
    if (!inChat) return
    appTools.setTools(owner, [
      appTools.entry(
        { name, title: def.title, description: def.description, inputSchema: def.input ?? { type: "object", properties: {} }, ...(def.readOnly ? { annotations: { readOnlyHint: true } } : {}) },
        async (input) => latest.current(input),
        true,
      ),
    ])
    return () => appTools.setTools(owner, undefined)
  }, [key])
}

/** How a chat app shows the page: inline in the conversation, or bigger (full screen, or a side panel beside it). */
export type Host = { inChat: boolean; mode: "inline" | "fullscreen" | "pip"; width?: number; height?: number; narrow: boolean }

/**
 * Where the screen is drawn and how much room it has. In a chat, the size the chat app gives (a side panel starts at
 * about half the chat, and is never under 320 pixels); narrow below 640. Outside a chat, the window's.
 */
export function useHost(): Host {
  const read = (): Host => {
    const c = inChat ? bridge.context() : {}
    const d = c.containerDimensions ?? {}
    const width = d.width ?? d.maxWidth ?? (typeof window !== "undefined" ? window.innerWidth : undefined)
    const height = d.height ?? d.maxHeight
    return { inChat, mode: (c.displayMode as Host["mode"]) ?? (inChat ? "inline" : "fullscreen"), width, height, narrow: (width ?? 1024) < 640 }
  }
  const [h, setH] = React.useState(read)
  React.useEffect(() => {
    const again = () => setH(read())
    if (inChat) bridge.on("ui/notifications/host-context-changed", again)
    window.addEventListener("resize", again)
    return () => {
      bridge.off("ui/notifications/host-context-changed", again)
      window.removeEventListener("resize", again)
    }
  }, [])
  return h
}
