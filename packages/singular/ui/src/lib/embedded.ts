// The whole web app inside a chat's page (an embedded site): the chat's page frames this Singular's own address, signs
// it in with a one-time sign-in it hands over by message, tells it when something changed, and hears where it is (so
// the chat's agent gets the tools of the screen on show). Messages only with the page around it, and nothing in them
// is secret but the one-time sign-in, which the chat's page sends to this origin alone.
import { boot, changed } from "./api"

/** This page is the web app inside a chat's page. */
export const embedded = boot.surface === "web" && typeof window !== "undefined" && window.parent !== window

export function startEmbedded() {
  if (!embedded) return
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return
    if (e.data?.type === "singular:changed") changed()
  })
}

/** Tell the chat's page where the person is now. */
export function tellAt(path: string) {
  if (embedded) window.parent.postMessage({ type: "singular:at", path }, "*")
}

/**
 * The page that takes the one-time sign-in: it says it is ready, takes the sign-in from the page around it, trades it
 * for a session of its own (a cookie of that chat only), and goes on to the page asked for.
 */
export function signInEmbedded(show: (text: string) => void) {
  const parent = window.parent
  if (parent === window) return show("This page opens inside a chat. Open the screen there again.")
  let done = false
  window.addEventListener("message", async (e) => {
    if (e.source !== parent || done || e.data?.type !== "singular:ticket" || typeof e.data.ticket !== "string") return
    done = true
    try {
      const res = await fetch("/_ui/embed", { method: "POST", headers: { "content-type": "application/json", "x-singular": "1" }, body: JSON.stringify({ ticket: e.data.ticket }) })
      const r = await res.json()
      if (!r.ok) throw new Error(r.message)
      parent.postMessage({ type: "singular:embed-in" }, "*")
      window.location.replace(r.to ?? "/")
    } catch (err: any) {
      parent.postMessage({ type: "singular:embed-failed" }, "*")
      show(String(err?.message ?? err))
    }
  })
  parent.postMessage({ type: "singular:embed-ready" }, "*")
}

/** Ask the chat's page to open a link outside (the chat app's open-link request): a frame inside it cannot. */
export function openFromEmbedded(url: string) {
  if (embedded) window.parent.postMessage({ type: "singular:open", url }, "*")
}
