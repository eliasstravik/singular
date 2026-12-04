import * as React from "react"
import { FormatProvider } from "@/lib/format"
import { useTool } from "@/lib/hooks"

export type SidebarItem = { name: string; title: string; view?: string; count?: number; problem?: string; missing?: string[]; category?: string; icon?: string }
/** The person's own sidebar: plugins they hid (under More), and which group each plugin sits in. */
export type SidebarPrefs = { hidden: string[]; groups: Record<string, string>; made: string[] }
/** The business as the sidebar's top shows it: its logo (or its colour and first letter), name and second line. */
export type Brand = { name: string; tagline?: string; color?: string; logo?: string }
export type Section = { id: string; title: string; plugin?: string; view?: string }
export type Frame = {
  business: string
  mode: "dev" | "real"
  version: string
  brand?: Brand
  me: { id: string; name: string; email?: string; role: "Owner" | "Admin" | "Member" | "Guest" }
  sidebar: SidebarItem[]
  settings: Section[]
  /** How many approvals wait for this person's yes; absent where nothing holds approvals. */
  approvals?: number
  prefs: { theme: string; handover: string; language?: string; sidebar?: SidebarPrefs }
  /** The business's language: for anyone who picked none and whose browser asks for none Singular has. */
  language?: string
  address: string
  /** Whom to ask when something is not yours to open: an admin's name. */
  ask: string
  /** Whether the Plugins plugin is on: the Plugins page. */
  plugins?: boolean
  pluginCatalog?: boolean
  /** No plugin of its own yet: a fresh install opens on the Plugins page. */
  fresh?: boolean
}

const Ctx = React.createContext<{ frame: Frame; reload: () => void; signedIn: boolean } | null>(null)
export const useFrame = () => React.useContext(Ctx)!

export function FrameData({ signedIn, children, loading }: { signedIn: boolean; children: React.ReactNode; loading: React.ReactNode }) {
  const f = useTool<Frame>("ui.frame")
  React.useEffect(() => {
    if (f.data) applyTheme(f.data.prefs.theme)
  }, [f.data?.prefs.theme])
  if (!f.data) return <>{f.error ? <p className="p-6 text-base text-destructive sm:text-sm">{f.error.message}</p> : loading}</>
  return (
    <Ctx.Provider value={{ frame: f.data, reload: f.reload, signedIn }}>
      <FormatProvider choice={f.data.prefs.language} business={f.data.language}>
        {children}
      </FormatProvider>
    </Ctx.Provider>
  )
}

const media = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined
let current = "system"
let hostTheme: "light" | "dark" | undefined

/** The person's theme: system, light or dark. In a chat, the chat app's own theme. */
export function applyTheme(theme: string) {
  current = theme
  try {
    localStorage.setItem("singular-theme", theme)
  } catch {}
  const dark = hostTheme ? hostTheme === "dark" : theme === "dark" || (theme === "system" && !!media?.matches)
  document.documentElement.classList.toggle("dark", dark)
}
export function setHostTheme(t?: "light" | "dark") {
  hostTheme = t
  applyTheme(current)
}
media?.addEventListener?.("change", () => applyTheme(current))
try {
  applyTheme(localStorage.getItem("singular-theme") ?? "system")
} catch {
  applyTheme("system")
}

export const isAdmin = (f: Frame) => f.me.role === "Owner" || f.me.role === "Admin"
export const brandOf = (f: Frame): Brand => f.brand ?? { name: f.business }
export const sidebarPrefs = (f: Frame): SidebarPrefs => ({ hidden: f.prefs.sidebar?.hidden ?? [], groups: f.prefs.sidebar?.groups ?? {}, made: f.prefs.sidebar?.made ?? [] })
