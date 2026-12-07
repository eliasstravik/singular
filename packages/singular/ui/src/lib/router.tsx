import * as React from "react"
import { inChat } from "./api"
import { tellAt } from "./embedded"

/** Where the person is: the address in the browser, or a place in memory inside a chat. */
export type Nav = { path: string; query: URLSearchParams; go: (to: string) => void }
/** Where a move goes from a screen with no Router around it (a screen's card in a chat): the chat opens it expanded. */
let outside: ((to: string) => void) | undefined
export const onOutside = (f: ((to: string) => void) | undefined) => {
  outside = f
}
const Ctx = React.createContext<Nav>({ path: "/", query: new URLSearchParams(), go: (to) => outside?.(to) })
export const useNav = () => React.useContext(Ctx)

export function Router({ start, children }: { start?: string; children: React.ReactNode }) {
  const read = () => (inChat ? (start ?? "/") : window.location.pathname + window.location.search)
  const [at, setAt] = React.useState(read)
  React.useEffect(() => {
    if (inChat) return
    const on = () => setAt(read())
    window.addEventListener("popstate", on)
    return () => window.removeEventListener("popstate", on)
  }, [])
  React.useEffect(() => {
    if (inChat && start) setAt(start)
  }, [start])
  const go = React.useCallback((to: string) => {
    if (!inChat) window.history.pushState(null, "", to)
    setAt(to)
    window.scrollTo?.(0, 0)
  }, [])
  const u = new URL(at, "http://x")
  React.useEffect(() => tellAt(u.pathname), [u.pathname])
  return <Ctx.Provider value={{ path: u.pathname, query: u.searchParams, go }}>{children}</Ctx.Provider>
}

/** A link inside Singular: moves without reloading the page. */
export function Link({ to, onClick, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const { go } = useNav()
  return (
    <a
      href={inChat ? "#" : to}
      onClick={(e) => {
        onClick?.(e)
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        go(to)
      }}
      {...rest}
    />
  )
}
