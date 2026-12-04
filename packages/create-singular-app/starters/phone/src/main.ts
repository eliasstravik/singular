// {{title}}: the phone app. Sign-in happens in the system's browser (a Custom Tab, an ASWebAuthenticationSession), never
// in the app's own view, and comes back to the app's own return address ({{appId}}:/callback; an https link the app
// owns works too, once its two app-link files are served). The sign-in uses the OS credential store.
// Calls go native (CapacitorHttp, no browser CORS), and Live
// through a WebSocket with the token. With no signal, a write is kept and sent once when the connection is back.
import { App } from "@capacitor/app"
import { SecureStorage } from "@aparajita/capacitor-secure-storage"
import { Browser } from "@capacitor/browser"
import { Capacitor } from "@capacitor/core"
import { Preferences } from "@capacitor/preferences"
import { createClient, type Storage } from "@eliasstravik/singular-client"
import type { Tools } from "../singular.d.ts"

declare const SINGULAR_ADDRESS: string
const RETURN = "{{appId}}:/callback"
const $ = (id: string) => document.getElementById(id)!

const credentials = new Set(["singular:{{name}}:tokens", "singular:{{name}}:key"])
const temporary = new Map<string, string>()
const storage: Storage = {
  async get(key) {
    if (!credentials.has(key)) return (await Preferences.get({ key })).value
    return Capacitor.isNativePlatform() ? SecureStorage.getItem(key) : temporary.get(key) ?? null
  },
  async set(key, value) {
    if (!credentials.has(key)) return Preferences.set({ key, value })
    if (Capacitor.isNativePlatform()) await SecureStorage.setItem(key, value)
    else temporary.set(key, value)
  },
  async remove(key) {
    if (!credentials.has(key)) return Preferences.remove({ key })
    if (Capacitor.isNativePlatform()) await SecureStorage.removeItem(key)
    else temporary.delete(key)
  },
}
const app = createClient<Tools>({ address: SINGULAR_ADDRESS, client: "{{name}}", storage, insecure: SINGULAR_ADDRESS.startsWith("http://") })

/** The way back from the system's browser: the app is opened at its return address. A test may stand in for it. */
let back: ((url: string) => void) | undefined
void App.addListener("appUrlOpen", ({ url }) => {
  if (url.startsWith(RETURN)) {
    void Browser.close().catch(() => {})
    back?.(url)
  }
})
;(globalThis as any).__singularBack = (url: string) => back?.(url)

async function signIn() {
  $("error").textContent = ""
  await app.signIn({
    browser: {
      returnTo: RETURN,
      open: (url) =>
        new Promise<string>((resolve) => {
          back = resolve
          console.log(`SIGN-IN ${url}`)
          void Browser.open({ url })
        }),
    },
  })
  await show()
}

async function refresh() {
  const notes = (await app.call("notes.list", {}, { kept: true })) as { text: string }[]
  $("notes").replaceChildren(...notes.map((n) => Object.assign(document.createElement("li"), { textContent: n.text })))
}

async function show() {
  if (!(await app.signedIn())) {
    $("sign-in").hidden = false
    return
  }
  $("sign-in").hidden = true
  $("app").hidden = false
  const me = await app.whoami()
  $("who").textContent = `Signed in as ${me.name ?? "you"}.`
  await refresh()
  app.live("notes.board", (event, data) => {
    $("heard").textContent = `Live: ${event} "${data?.text ?? ""}"`
    void refresh()
  })
}

addEventListener("online", () => {
  $("offline").hidden = true
  void app.flush().then(() => refresh())
})
addEventListener("offline", () => ($("offline").hidden = false))
$("sign-in").addEventListener("click", () => void signIn().catch((e) => ($("error").textContent = String(e?.message ?? e))))
$("add").addEventListener("submit", (e) => {
  e.preventDefault()
  const text = ($("text") as HTMLInputElement).value
  void app
    .call("notes.add", { text }, { queue: true })
    .then(() => {
      ;($("text") as HTMLInputElement).value = ""
      return refresh()
    })
    .catch((err) => ($("error").textContent = String(err?.message ?? err)))
})
void show().catch((e) => ($("error").textContent = String(e?.message ?? e)))
