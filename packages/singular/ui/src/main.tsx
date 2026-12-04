import { StrictMode } from "react"
import { setFormatLang } from "./lib/format"
import { createRoot } from "react-dom/client"
import "./index.css"
import { createAgent } from "@ui-sdk/react/agent"
import * as kit from "./kit"
import { App } from "./app"
import { preloadSite } from "./public/page"
import { boot, changed } from "./lib/api"
import { listen } from "./lib/live"
import { startInstall } from "./lib/install"
import { embedded, startEmbedded } from "./lib/embedded"

// The UI SDK's agent bridge: an agent on the page reads the UI SDK parts and acts on them by name.
;(window as unknown as { singularAgent?: unknown }).singularAgent = createAgent()
// The screens plugins draw share the frame's own React and kit.
kit.installShared(kit as unknown as Record<string, unknown>)
// The installable app: the browser's install offer and the worker for nudges (not on a public page, nor in a chat).
if ((boot.surface === "web" || boot.surface === "page") && !embedded) startInstall()
// Inside a chat's page (an embedded site): hear when something changed.
startEmbedded()

const draw = () =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
// The team's screens hear "something changed" from anyone, on the live line, and read again (once, a moment later).
if (boot.surface === "web" && boot.live && !embedded) {
  let soon: ReturnType<typeof setTimeout> | undefined
  listen("singular.changes", { onEvent: () => {
    clearTimeout(soon)
    soon = setTimeout(changed, 250)
  } })
}
// A Site page: the server drew it; the browser takes over once its code is here, with the same picture.
if (boot.surface === "public") {
  setFormatLang((boot as any).public?.lang)
  if ("serviceWorker" in navigator && !embedded) navigator.serviceWorker.register("/_site/sw.js", { scope: "/" }).catch(() => {})
  void preloadSite().then(draw, draw)
} else draw()
