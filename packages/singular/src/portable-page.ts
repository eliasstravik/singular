// The form's complete executable code ships with Singular. Plugin-provided labels and the tool name are JSON data.
import fs from "node:fs"
import path from "node:path"
import type { Manifest } from "./manifest.ts"

export type PortablePage = { title: string; label: string; submit: string; sent: string; tool: string }

export function preparePage(dir: string, m: Manifest) {
  const file = path.join(dir, "page.json")
  if (!fs.existsSync(file)) return
  const p = JSON.parse(fs.readFileSync(file, "utf8"))
  const fields = ["title", "label", "submit", "sent", "tool"]
  if (fields.some((k) => typeof p?.[k] !== "string" || !p[k].trim() || p[k].length > 160) || Object.keys(p).some((k) => !fields.includes(k))) throw new Error("page.json needs title, label, submit, sent and tool.")
  if (!/^[a-z][a-z0-9_-]*$/.test(p.tool) || !fs.existsSync(path.join(dir, "portable", p.tool + ".json")) || !(m.places?.public as any)?.tools?.includes(p.tool)) throw new Error("A portable form must name its own tool in places.public.tools.")
  const tool = JSON.parse(fs.readFileSync(path.join(dir, "portable", p.tool + ".json"), "utf8"))
  if (tool?.fields?.text !== "string") throw new Error("A portable form tool must accept a text string.")
  const folder = path.join(dir, "public")
  fs.mkdirSync(folder)
  fs.writeFileSync(path.join(folder, "index.tsx"), FORM)
}

const formClass = "grid w-full max-w-lg gap-4"
const titleClass = "text-2xl font-semibold"
const labelClass = "grid gap-2 font-medium"
const inputClass = "w-full rounded-md border border-input p-3 font-normal"
const buttonClass = "justify-self-start rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground"

const FORM = `import { useState } from "react"
import { call } from "@eliasstravik/singular/kit"
import p from "../page.json"
import manifest from "../plugin.json"
export default function Form() {
  const [message, show] = useState("")
  const [busy, setBusy] = useState(false)
  const submit = async (e) => {
    e.preventDefault()
    if (busy) return
    const form = e.currentTarget
    const text = new FormData(form).get("text")
    setBusy(true)
    try { await call(manifest.name + "." + p.tool, { text }); form.reset(); show(p.sent) }
    catch (error) { show(error.message) }
    finally { setBusy(false) }
  }
  return <form className="${formClass}" onSubmit={submit}><h1 className="${titleClass}">{p.title}</h1><label className="${labelClass}">{p.label}<textarea className="${inputClass}" rows={4} name="text" required maxLength={1024}/></label><button className="${buttonClass}" type="submit" disabled={busy}>{p.submit}</button><p role="status">{message}</p></form>
}`

export function pageHtml(dir: string, escapeHtml: (s: unknown) => string) {
  const p: PortablePage = JSON.parse(fs.readFileSync(path.join(dir, "page.json"), "utf8"))
  return `<form class="${formClass}"><h1 class="${titleClass}">${escapeHtml(p.title)}</h1><label class="${labelClass}">${escapeHtml(p.label)}<textarea class="${inputClass}" rows="4" name="text" required="" maxLength="1024"></textarea></label><button class="${buttonClass}" type="submit">${escapeHtml(p.submit)}</button><p role="status"></p></form>`
}
