// {{title}}: the window. Sign-in happens in the system's own browser (never in this window), coming back to an address
// on this computer on a port picked now (RFC 8252); the token stays in this app's own storage. Calls go through Tauri's
// HTTP plugin (only to the business's address, its capabilities say), and Live through a WebSocket with the token.
// This starter shows a list from a plugin, adds to it, and hears changes. Make it yours: the business's screens stay in
// plugins and the web app; this window is for what a browser tab cannot do.
import { createClient, type Storage } from "@eliasstravik/singular-client"
import { invoke } from "@tauri-apps/api/core"
import { fetch } from "@tauri-apps/plugin-http"
import { openUrl } from "@tauri-apps/plugin-opener"
import type { Tools } from "../singular.d.ts"

declare const SINGULAR_ADDRESS: string
const $ = (id: string) => document.getElementById(id)!

const credentials = new Set(["singular:{{name}}:tokens", "singular:{{name}}:key"])
const storage: Storage = {
  get: (key) => credentials.has(key) ? invoke<string | null>("credential_get", { key }) : localStorage.getItem(key),
  set: (key, value) => credentials.has(key) ? invoke<void>("credential_set", { key, value }) : localStorage.setItem(key, value),
  remove: (key) => credentials.has(key) ? invoke<void>("credential_remove", { key }) : localStorage.removeItem(key),
}
const app = createClient<Tools>({ address: SINGULAR_ADDRESS, client: "{{name}}", storage, fetch: fetch as typeof globalThis.fetch, insecure: SINGULAR_ADDRESS.startsWith("http://127.0.0.1") })

async function signIn() {
  $("error").textContent = ""
  const port = await invoke<number>("sign_in_listen")
  await app.signIn({
    browser: {
      returnTo: `http://127.0.0.1:${port}/callback`,
      open: async (url) => {
        await invoke("log_line", { line: `SIGN-IN ${url}` })
        await openUrl(url).catch(() => {})
        return invoke<string>("sign_in_wait")
      },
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
  $("who").textContent = `Signed in as ${me.name ?? "you"} at ${SINGULAR_ADDRESS}.`
  await refresh()
  app.live("notes.board", (event, data) => {
    $("heard").textContent = `Live: ${event} "${data?.text ?? ""}"`
    void refresh()
    void invoke("log_line", { line: `LIVE ${event} ${JSON.stringify(data)}` })
  })
  await invoke("log_line", { line: `SHOWN ${me.name}` })
}

$("sign-in").addEventListener("click", () => void signIn().catch((e) => ($("error").textContent = String(e?.message ?? e))))
$("add").addEventListener("submit", (e) => {
  e.preventDefault()
  const text = ($("text") as HTMLInputElement).value
  void app
    .call("notes.add", { text }, { queue: true })
    .then(() => (($("text") as HTMLInputElement).value = ""))
    .catch((err) => ($("error").textContent = String(err?.message ?? err)))
})
void show().catch((e) => ($("error").textContent = String(e?.message ?? e)))
// A test or a script may start the sign-in without a click.
if (new URLSearchParams(location.search).has("sign-in") || (await invoke<boolean>("auto_sign_in"))) void signIn()
