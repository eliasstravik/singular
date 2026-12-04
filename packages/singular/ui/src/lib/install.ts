// The installable web app: the browser's own offer to install (the whole Singular, or one plugin's page as its own
// app), the worker that shows nudges, and which app the page names as it moves. No store, no download.
import * as React from "react"
import { call } from "./api"

type Offer = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> }
let offer: Offer | undefined
const subs = new Set<() => void>()
const tell = () => subs.forEach((f) => f())

/** Running as an installed app, in its own window. */
export function installed(): boolean {
  try {
    return window.matchMedia("(display-mode: standalone)").matches || window.matchMedia("(display-mode: window-controls-overlay)").matches || (navigator as any).standalone === true
  } catch {
    return false
  }
}

/** The plugin whose own app this window is, when it was opened as one. */
export function appPlugin(): string | undefined {
  try {
    return installed() ? (sessionStorage.getItem("singular-app") ?? undefined) : undefined
  } catch {
    return undefined
  }
}

export function startInstall() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault()
    offer = e as Offer
    tell()
  })
  window.addEventListener("appinstalled", () => {
    offer = undefined
    tell()
  })
  try {
    const app = new URLSearchParams(window.location.search).get("app")
    if (app && installed()) sessionStorage.setItem("singular-app", app)
  } catch {}
  if ("serviceWorker" in navigator && window.isSecureContext) navigator.serviceWorker.register("/_ui/sw.js", { scope: "/" }).catch(() => {})
}

/** Whether the browser has its own install offer ready right now. */
export function useOffer() {
  const [, set] = React.useState(0)
  React.useEffect(() => {
    const f = () => set((n) => n + 1)
    subs.add(f)
    return () => void subs.delete(f)
  }, [])
  return !!offer
}

/** Name the app this page installs as: one plugin's own, or the whole Singular's (with the business's logo as the tab's icon, when it has one). */
export function nameApp(plugin?: string, logo?: string) {
  const set = (sel: string, make: () => HTMLElement, attr: string, value: string) => {
    let el = document.head.querySelector(sel) as HTMLElement | null
    if (!el) {
      el = make()
      document.head.appendChild(el)
    }
    if (el.getAttribute(attr) !== value) el.setAttribute(attr, value)
  }
  const link = (rel: string) => () => Object.assign(document.createElement("link"), { rel })
  const name = plugin ?? "app"
  set('link[rel="manifest"]', () => Object.assign(link("manifest")(), { crossOrigin: "use-credentials" }), "href", `/_ui/app${plugin ? `/${plugin}` : ""}.webmanifest`)
  set('link[rel="icon"]', link("icon"), "href", !plugin && logo ? logo : `/_ui/icon/${name}.svg`)
  set('link[rel="apple-touch-icon"]', link("apple-touch-icon"), "href", `/_ui/icon/${name}-180.png`)
}

/** How to install from this browser's own menu, when it has no offer to show. */
export function howTo(): string {
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/.test(ua)) return "In Safari, tap Share, then Add to Home Screen."
  if (/Android/.test(ua)) return /Firefox/.test(ua) ? "Open Firefox's menu and choose Install." : "Open the browser's menu and choose Install app, or Add to Home screen."
  if (/Firefox/.test(ua)) return "Firefox does not install apps on a computer: open this page in Chrome, Edge or Safari."
  if (/Safari/.test(ua) && !/Chrome|Chromium|Edg/.test(ua)) return "In Safari's File menu, choose Add to Dock."
  return "Click the install icon at the end of the address bar, or in the browser's menu choose Cast, save and share, then Install page as app."
}

/** Install: the browser's own offer when it has one, else what to choose in its menu. */
export async function install(): Promise<{ shown: boolean; words: string }> {
  if (installed()) return { shown: false, words: "This is the installed app already." }
  if (offer) {
    const o = offer
    offer = undefined
    tell()
    await o.prompt()
    const c = await o.userChoice.catch(() => ({ outcome: "dismissed" as const }))
    return { shown: true, words: c.outcome === "accepted" ? "Installed, with its own icon." : "Not installed. You can install it later from here." }
  }
  return { shown: false, words: `Your browser offers to install this page as its own app, with its own icon. ${howTo()}` }
}

// ---------- the nudge ----------

const b64 = (s: string) => {
  const raw = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}

/** Can this browser get nudges, and does it now? */
export async function nudgeState(): Promise<{ can: boolean; endpoint?: string; blocked: boolean }> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !window.isSecureContext) return { can: false, blocked: false }
  const reg = await navigator.serviceWorker.getRegistration("/")
  const sub = await reg?.pushManager.getSubscription()
  return { can: true, endpoint: sub?.endpoint, blocked: typeof Notification !== "undefined" && Notification.permission === "denied" }
}

/** Let this browser nudge its person: it asks the browser's permission, then tells Singular where to send. */
export async function nudgeOn(key: string): Promise<void> {
  const reg = (await navigator.serviceWorker.getRegistration("/")) ?? (await navigator.serviceWorker.register("/_ui/sw.js", { scope: "/" }))
  await navigator.serviceWorker.ready
  if (typeof Notification !== "undefined" && Notification.permission !== "granted" && (await Notification.requestPermission()) !== "granted") throw new Error("The browser said no. Allow notifications for this app in its settings, then try again.")
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) }))
  await call("ui.nudge_on", { endpoint: sub.endpoint, device: navigator.userAgent.slice(0, 120) })
}

export async function nudgeOff(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration("/")
  const sub = await reg?.pushManager.getSubscription()
  if (sub) {
    await call("ui.nudge_off", { endpoint: sub.endpoint })
    await sub.unsubscribe().catch(() => {})
  }
}
