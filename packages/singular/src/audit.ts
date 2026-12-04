// singular audit: who and what can reach what, on one page. People and their roles, agent links and what each reaches,
// accounts and the hosts their keys may go to, plugins (what they reach, their accounts, tools nobody labelled),
// triggers and webhooks; with a warning for each thing worth a second look.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { brand } from "./brand.ts"
import { type Loader } from "./loader.ts"
import { readManifest } from "./manifest.ts"

export type AuditReport = {
  business: string
  runs: { mode: string; address: string; on: string; deploys: string }
  people: { name: string; email?: string; role: string; secondStep?: string }[]
  links: { id: string; name: string | null; madeBy: string; reaches: string; wide: boolean; signedIn: number; keys: number }[]
  accounts: { name: string; label?: string; title: string; kind: string; forMember: string | null; state: string; service: string; hosts: string[]; outside: string[]; usedBy: string[] }[]
  plugins: { name: string; title: string; from: string; state: string; runtime?: string; revision?: string; reaches: string[]; accounts: string[]; tools: number; unlabelled: string[] }[]
  triggers: { plugin: string; name: string; title: string; kind: string; does: string; state: string; signature?: string; signedTime?: boolean }[]
  warnings: string[]
}

/** Looks like a VM's or another machine's link by its name. */
const MACHINE = /(^|[^a-z])(vm|server|box|machine|ci)([^a-z]|$)/i

export async function audit(loader: Loader): Promise<AuditReport> {
  const people = loader.need<any>("people")
  const owner = (await people?.admins())?.find((person: any) => person.role === "Owner")
  const listed = owner ? (await loader.call("members.list", {}, owner) as any) : undefined
  const links = (await loader.need<any>("connection")?.audit()) ?? []
  const accounts = (await loader.need<any>("accounts")?.audit()) ?? []
  const triggers = (await loader.need<any>("triggers")?.audit()) ?? []
  const tools = loader.tools()
  const plugins = loader.plugins().filter((p) => p.from !== "base").map((p) => {
    let m: any
    try {
      m = readManifest(p.dir)
    } catch {}
    const own = tools.filter((t) => t.plugin === p.name)
    return { name: p.name, title: p.title, from: p.from, state: p.state, runtime: p.runtime === "node-v1" ? (p.wall === "os" ? "node-v1 (bubblewrap)" : "node-v1 (dev permissions)") : p.runtime, revision: p.revision, reaches: m?.reaches ?? [], accounts: m?.accounts ?? [], tools: own.length, unlabelled: own.filter((t) => t.guessed).map((t) => t.name) }
  })
  const warnings = warningsOf({ links, accounts, plugins, triggers, members: listed?.members, mode: loader.mode })
  if (plugins.some((p) => p.runtime === "node-v1 (dev permissions)")) warnings.push(`The ${loader.mode === "dev" ? "dev copy" : "server"} uses the Node-only plugin wall. Linux sandboxing is disabled.`)
  if (loader.mode === "real") {
    if (!loader.address.startsWith("https://")) warnings.push("This address does not use HTTPS.")
    const hosting = await loader.need<{ audit: () => Promise<{ restoreChecked: boolean; offsite: boolean }> }>("hosting")?.audit()
    if (!hosting?.offsite) warnings.push("No off-machine backup store is configured here.")
    if (!hosting?.restoreChecked) warnings.push("There is no successful restore check recorded in the last 30 days.")
    if (!listed?.members?.some((m: any) => m.role === "Owner")) warnings.push("Set up the owner and their second sign-in step.")
  }
  const deployed = readDeployedQuiet(loader.root)
  return {
    business: loader.config.name,
    runs: {
      mode: loader.mode,
      address: loader.address || "this computer only",
      on: process.env.SINGULAR_RUNS_ON || (loader.mode === "dev" ? `${os.hostname()}, in dev` : os.hostname()),
      deploys: deployed || loader.mode === "real" ? "a merge to main builds the image; the updater or host checks the new copy before switching" : "not deployed from here",
    },
    people: (listed?.members ?? []).map((m: any) => ({ name: m.name, ...(m.email ? { email: m.email } : {}), role: m.role, ...(m.secondStep ? { secondStep: m.secondStep } : {}) })),
    links,
    accounts,
    plugins,
    triggers,
    warnings,
  }
}

function readDeployedQuiet(root: string): any {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, brand.dir, "deployed.json"), "utf8"))
  } catch {
    return undefined
  }
}

/** The report as lines to read. */
export function auditText(r: AuditReport): string[] {
  const out = [`${r.business}'s ${brand.name} · ${r.runs.mode === "dev" ? "dev" : "the real one"} at ${r.runs.address} · ${r.runs.on}`, `Deploys: ${r.runs.deploys}`, ""]
  out.push(`People (${r.people.length})`)
  for (const p of r.people) out.push(`  ${p.name}${p.email ? ` <${p.email}>` : ""} · ${p.role}${p.secondStep && p.secondStep !== "not needed" ? ` · second step ${p.secondStep}` : ""}`)
  out.push("", `Agent links (${r.links.length})`)
  for (const l of r.links) out.push(`  ${l.name ?? "made when an agent signed in"} · ${l.madeBy} · ${l.reaches} · ${l.signedIn} signed in${l.keys ? ` · ${l.keys} key${l.keys === 1 ? "" : "s"}` : ""}`)
  out.push("", `Accounts (${r.accounts.length})`)
  for (const a of r.accounts) out.push(`  ${a.title}${a.label ? ` [${a.label}]` : ""} · ${a.kind} · ${a.forMember ? "one person's" : "everyone's"} · ${a.state} · key goes to ${a.hosts.join(", ")} · used by ${a.usedBy.join(", ") || "no plugin"}`)
  out.push("", `Plugins (${r.plugins.length})`)
  for (const p of r.plugins) out.push(`  ${p.name} · ${p.state} · ${p.runtime ?? "runtime rejected"}${p.revision ? " " + p.revision : ""} · ${p.tools} tools · reaches ${p.reaches.join(", ") || "nothing"} · accounts ${p.accounts.join(", ") || "none"}`)
  out.push("", `Triggers (${r.triggers.length})`)
  for (const t of r.triggers) out.push(`  ${t.plugin}.${t.name} · ${t.kind}${t.signature ? ` (${t.signature}${t.signedTime ? ", signed time" : ""})` : ""} · at most ${t.does} · ${t.state}`)
  out.push("", r.warnings.length ? `To look at (${r.warnings.length})` : "Nothing to look at.")
  for (const w of r.warnings) out.push(`  ! ${w}`)
  return out
}

/** What is worth a second look, from the report's parts. */
export function warningsOf(o: { links: AuditReport["links"]; accounts: AuditReport["accounts"]; plugins: AuditReport["plugins"]; triggers: AuditReport["triggers"]; members?: { name: string; role: string; secondStep?: string }[]; mode: string }): string[] {
  const warnings: string[] = []
  for (const l of o.links) {
    if (l.name && l.wide && MACHINE.test(l.name)) warnings.push(`The agent link "${l.name}" looks like a machine's, and reaches every plugin ${l.madeBy === "You" ? "you use" : `${l.madeBy} uses`}. End it if the machine no longer needs it.`)
  }
  for (const a of o.accounts) if (a.outside.length) warnings.push(`The account ${a.title} may send its key to ${a.outside.join(", ")}, beyond its service ${a.service}.`)
  for (const p of o.plugins) if (p.unlabelled.length) warnings.push(`${p.title} has wrapped tools nobody labelled (so they ask first, as Send): ${p.unlabelled.join(", ")}. Set each in its wraps file's labels.`)
  for (const t of o.triggers) if (t.kind === "webhook" && t.signature === "plain" && !t.signedTime) warnings.push(`The webhook ${t.title} (${t.plugin}) is signed the plain way with no signed time: a copied delivery is refused once, but an old one is not. Add "timestamp" to its signature if the sender signs one.`)
  if (o.members && o.mode !== "dev") for (const m of o.members) if ((m.role === "Owner" || m.role === "Admin") && m.secondStep === "not set up yet") warnings.push(`${m.name} (${m.role}) has no second step set up yet.`)
  return warnings
}
