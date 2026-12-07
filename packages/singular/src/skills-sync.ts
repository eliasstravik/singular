// singular skills sync: small pointer skills in an agent app's own skills folder (Claude Code's ~/.claude/skills), one
// per skill a Singular serves. Agent apps start only the skills they find on the machine, by their description; each
// pointer has the real one's description and says to read it whole through the Singular's connection. Run again to
// refresh: changed ones are rewritten, gone ones removed. Only folders this command made (a .singular-pointer file in
// each, naming the Singular) are ever changed or removed.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { brand } from "./brand.ts"

export type SkillList = { business: string; address: string; skills: { name: string; about: string; files?: string[] }[] }
export type SyncResult = { ok: boolean; message: string; to: string; written: string[]; unchanged: string[]; removed: string[]; skipped: string[] }

const MARK = ".singular-pointer"

/** A name for a folder of skills: lower case letters, digits and dashes. */
export const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

export function defaultTo(): string {
  return path.join(os.homedir(), ".claude", "skills")
}

/**
 * agent.skills through a Singular's /mcp with no sign-in of its own: for an exe.dev VM whose integration
 * (https://<name>.int.exe.xyz) adds the pass on the way out. One stateless call of execute.
 */
export async function skillsOverMcp(address: string, input: { read?: string }): Promise<Record<string, any>> {
  const url = /\/mcp(\/l\/[^/]+)?$/.test(address) ? address : `${address.replace(/\/+$/, "")}/mcp`
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code: `async () => tools.agent.skills(${JSON.stringify(input)})` } } }),
  })
  if (r.status === 401) return { ok: false, error: "needs_sign_in", message: `${address} wants a sign-in: run ${brand.command} login ${address} first, or call it through an exe.dev integration that holds a pass.` }
  const b: any = await r.json().catch(() => null)
  if (!r.ok || !b) return { ok: false, error: "failed", message: `${url} answered ${r.status}.` }
  if (b.error) return { ok: false, error: "failed", message: String(b.error.message ?? "failed") }
  const sc = b.result?.structuredContent
  if (b.result?.isError) return { ok: false, error: sc?.error ?? "failed", message: sc?.message ?? b.result?.content?.[0]?.text ?? "failed" }
  return { ok: true, result: sc?.result }
}

/** A pointer skill's whole SKILL.md. */
export function pointerText(list: SkillList, k: SkillList["skills"][number], own: string, server?: string): string {
  const where = server ? `the MCP server "${server}" (${list.business}'s ${brand.name}, ${list.address}/mcp)` : `${list.business}'s ${brand.name} MCP connection (${list.address}/mcp)`
  const description = k.about.replace(/\s+/g, " ").trim()
  return [
    "---",
    `name: ${own}`,
    `description: ${JSON.stringify(description)}`,
    "---",
    "",
    `This is a pointer: the real skill "${k.name}" lives in ${where}. Read it whole before doing anything else, then follow it:`,
    "",
    `- its search tool: search({ read: "${k.name}" }), or the resource skill://${k.name}`,
    ...(k.files?.length ? [`- its other files the same way, when it points at one: ${k.files.map((f) => `"${k.name}/${f}"`).join(", ")}`] : []),
    `- without that connection, from a shell signed in with \`${brand.command} login ${list.address}\`: \`${brand.command} skills read ${k.name} --at ${list.address}\``,
    "",
    `Made by \`${brand.command} skills sync\`; run it again to refresh. Edit the real skill, not this file.`,
    "",
  ].join("\n")
}

/** Write, refresh and prune the pointers for one Singular's skills in a folder. */
export function syncPointers(list: SkillList, o: { to: string; prefix?: string; server?: string; dryRun?: boolean }): SyncResult {
  const to = path.resolve(o.to.replace(/^~(?=$|\/)/, os.homedir()))
  const prefix = o.prefix ?? `${slug(list.business) || "singular"}-`
  const out: SyncResult = { ok: true, message: "", to, written: [], unchanged: [], removed: [], skipped: [] }
  if (!o.dryRun) fs.mkdirSync(to, { recursive: true })
  const ours = (dir: string) => {
    try {
      return fs.readFileSync(path.join(dir, MARK), "utf8").trim() === list.address
    } catch {
      return false
    }
  }
  const want = new Set<string>()
  for (const k of list.skills) {
    const own = slug(`${prefix}${k.name.replace(/\//g, "-")}`).slice(0, 64).replace(/-+$/, "")
    if (!own || want.has(own)) continue
    want.add(own)
    const dir = path.join(to, own)
    if (fs.existsSync(dir) && !ours(dir)) {
      out.skipped.push(own)
      continue
    }
    const text = pointerText(list, k, own, o.server)
    const file = path.join(dir, "SKILL.md")
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) {
      out.unchanged.push(own)
      continue
    }
    out.written.push(own)
    if (o.dryRun) continue
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file, text)
    fs.writeFileSync(path.join(dir, MARK), list.address + "\n")
  }
  // A pointer this Singular made before whose skill is gone.
  if (fs.existsSync(to))
    for (const f of fs.readdirSync(to).sort()) {
      const dir = path.join(to, f)
      if (want.has(f) || !fs.statSync(dir).isDirectory() || !ours(dir)) continue
      out.removed.push(f)
      if (!o.dryRun) fs.rmSync(dir, { recursive: true, force: true })
    }
  const n = (x: string[]) => x.length
  out.message = `${o.dryRun ? "Would write" : "Wrote"} ${n(out.written)}, ${n(out.unchanged)} unchanged, ${o.dryRun ? "would remove" : "removed"} ${n(out.removed)} pointer skill${n(out.removed) === 1 ? "" : "s"} for ${list.business} in ${to}.${out.skipped.length ? ` Left alone (not made by this command): ${out.skipped.join(", ")}.` : ""}`
  return out
}
