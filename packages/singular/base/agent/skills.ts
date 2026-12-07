// A plugin's skills, in the shared format agent apps use: skills/<name>/SKILL.md with a header that names it and says
// when to use it (`name:` and `description:` between two `---` lines), and any other files beside it (references,
// examples) that an agent reads when the skill points at them. A single skills/<name>.md works too.
import fs from "node:fs"
import path from "node:path"

/**
 * A skill: from a file (a plugin's skills/ folder, the framework's own), or kept in the app's database (base Skills:
 * its whole SKILL.md as text, and its other files by path).
 */
export type Skill = { name: string; about: string; file?: string; dir?: string; files?: string[]; text?: string; own?: Record<string, string> }

/** A skill's SKILL.md (or a doc's text). */
export const textOf = (s: Skill): Buffer => (s.text !== undefined ? Buffer.from(s.text, "utf8") : fs.readFileSync(s.file!))

/** One of a skill's other files, by its path inside its folder: kept in the app, or on disk (never outside the folder). */
export function fileOf(s: Skill, rel: string): Buffer | undefined {
  if (s.own) return Object.hasOwn(s.own, rel) ? Buffer.from(s.own[rel]!, "utf8") : undefined
  const f = skillFile(s, rel)
  return f ? fs.readFileSync(f) : undefined
}

/** A skill file's header: name and description (and any other plain fields). */
export function headerOf(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  if (!m) return {}
  const out: Record<string, string> = {}
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (kv) out[kv[1]!] = kv[2]!.trim().replace(/^(["'])(.*)\1$/, "$2")
  }
  return out
}

/** Every file of a skill's folder but its SKILL.md, as paths inside it. */
function filesOf(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string, rel: string) => {
    for (const f of fs.readdirSync(d).sort()) {
      if (f.startsWith(".")) continue
      const full = path.join(d, f)
      const r = rel ? `${rel}/${f}` : f
      if (fs.statSync(full).isDirectory()) walk(full, r)
      else if (r !== "SKILL.md") out.push(r)
      if (out.length >= 200) return
    }
  }
  walk(dir, "")
  return out
}

/** A plugin's skills: its own name and description from each header, else the folder's name and the plugin's words. */
export function pluginSkills(plugin: { name: string; title: string; dir: string }): Skill[] {
  const dir = path.join(plugin.dir, "skills")
  if (!fs.existsSync(dir)) return []
  const out: Skill[] = []
  for (const f of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, f)
    const isDir = fs.statSync(full).isDirectory()
    const file = isDir ? path.join(full, "SKILL.md") : full
    if (!file.endsWith(".md") || !fs.existsSync(file)) continue
    const h = headerOf(fs.readFileSync(file, "utf8"))
    const own = (h.name || (isDir ? f : f.replace(/\.md$/, ""))).trim()
    out.push({ name: `${plugin.name}/${own}`, about: h.description || `${plugin.title}: know-how from its maker.`, file, ...(isDir ? { dir: full, files: filesOf(full) } : {}) })
  }
  return out
}

/** One of a skill's other files, by its path inside the skill's folder: never outside it. */
export function skillFile(s: Skill, rel: string): string | undefined {
  if (!s.dir || !rel || rel.includes("\0")) return undefined
  const full = path.resolve(s.dir, rel)
  if (!full.startsWith(s.dir + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return undefined
  if (fs.statSync(full).size > 512 * 1024) return undefined
  return full
}

/** What is wrong with a plugin's skills, for check. */
export function skillProblems(plugin: { dir: string }): string[] {
  const dir = path.join(plugin.dir, "skills")
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const f of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, f)
    if (!fs.statSync(full).isDirectory()) continue
    const file = path.join(full, "SKILL.md")
    if (!fs.existsSync(file)) {
      out.push(`skills/${f} has no SKILL.md: a skill's folder holds its SKILL.md, and its other files beside it.`)
      continue
    }
    const h = headerOf(fs.readFileSync(file, "utf8"))
    if (!h.description) out.push(`skills/${f}/SKILL.md has no description in its header: start it with ---, name: ${f}, description: <when to use it>, ---.`)
    if (h.name && !/^[a-z0-9][a-z0-9-]*$/.test(h.name)) out.push(`skills/${f}/SKILL.md: its name is lower case letters, digits and dashes.`)
  }
  return out
}
