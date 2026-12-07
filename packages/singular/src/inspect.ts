// singular check: every plugin's manifest against its code, on a fresh throwaway database, then each plugin's
// own checks. Nothing in the repo or in .singular/ changes.
import { changedMigrations, checkBase } from "./migration-guard.ts"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { readConfig } from "./config.ts"
import { snapshot } from "./runtime.ts"
import type { PluginInfo } from "./types.ts"
import { brand } from "./brand.ts"
import { linksOut, Loader } from "./loader.ts"
import { sandbox } from "./isolate.ts"
import { readManifest } from "./manifest.ts"
import { refuse, split, SqlError } from "../base/storage/sql.ts"
import { publicPages, sitePopups } from "../base/ui/compile.ts"
import { viewFiles } from "./manifest.ts"
import { schemaProblems } from "./schema.ts"

export type PluginCheck = {
  name: string
  ok: boolean
  problems: string[]
  /** Named in its manifest but not offered here; it still loads. */
  missing: string[]
  /** Worth a look, not a failure: wrapped tools whose label nobody set (they are Send, so they ask). */
  notes: string[]
  checks?: { files: number; ok: boolean; output: string }
}

export type CheckReport = { ok: boolean; fatal?: string; plugins: PluginCheck[] }

const REGISTER = path.join(path.dirname(fileURLToPath(import.meta.url)), "register.js")

export async function checkRepo(root: string, only: string[] = []): Promise<CheckReport> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `${brand.command}-check-`))
  const loader = new Loader(root, { mode: "dev", dataDir, log: () => {} })
  try {
    const started = await loader.start()
    if (!started.ok) return { ok: false, fatal: started.fatal, plugins: [] }
    const unknown = only.filter((n) => !loader.plugin(n))
    if (unknown.length) return { ok: false, fatal: `${unknown.join(", ")}: not in ${brand.config}. It has: ${loader.plugins().map((p) => p.name).join(", ")}.`, plugins: [] }
    const out: PluginCheck[] = []
    const checked = new Map<string, PluginInfo>()
    const tools = loader.tools()
    const base = checkBase(root)
    for (const p of loader.plugins()) {
      if (only.length && !only.includes(p.name)) continue
      const problems: string[] = []
      const notes = tools.filter((t) => t.plugin === p.name && t.guessed).map((t) => `${t.name} is ${t.does} by default (nobody labelled it, so a read-only link never reaches it): set its label in its wraps file, "labels": { "${t.name.slice(p.name.length + 1)}": "View" }.`)
      if (p.state !== "running") problems.push(p.problem ?? "It did not load.")
      if (p.dir && fs.existsSync(p.dir)) {
        try {
          const manifest = readManifest(p.dir, { base: p.from === "base" })
          if (p.runtime !== "portable-v1" && !viewFiles(p.dir).length && !manifest.main && !publicPages(p.dir).length && !publicPages(p.dir, "users").length) problems.push(`It needs at least one screen: a file in views/, a Site page in public/ or users/ (or code that gives something, named by "main").`)
          if (p.state === "failed" && p.from !== "base") {
            const readable = await checkStatic(p.dir)
            for (const line of readable) if (!problems.includes(line)) problems.push(line)
          }
        } catch (e: any) {
          if (!problems.some((line) => line.includes(e.message))) problems.push(String(e.message ?? e))
        }
        for (const t of tools.filter((t) => t.plugin === p.name)) {
          if (!t.about?.trim()) problems.push(`${t.name}: say in "about" what it does.`)
          if (t.input) problems.push(...schemaProblems(t.input, `${t.name} input`))
        }
        problems.push(...(await loader.checkLines(p)))
        if (p.from === "repo") problems.push(...changedMigrations(root, p.sourceDir ?? p.dir, base))
        notes.push(...beyondRows(p.dir))
        notes.push(...sitePopups(p.dir))
      }
      out.push({ name: p.name, ok: problems.length === 0, problems, missing: p.missing, notes })
      checked.set(p.name, p)
    }
    // The database is the embedded one: let go of it before the checks open their own.
    await loader.stop()
    // Each plugin's own checks, in their own process, each on its own throwaway database.
    for (const c of out) {
      const plugin = checked.get(c.name)
      if (!plugin || !c.ok) continue
      const dir = plugin.sourceDir ?? plugin.dir
      const files = checkFiles(dir)
      if (!files.length) continue
      const r = await runChecks(root, plugin, files)
      c.checks = { files: files.length, ok: r.ok, output: r.output }
      if (!r.ok) c.ok = false
    }
    return { ok: out.every((c) => c.ok), plugins: out }
  } finally {
    await loader.stop()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
}

/**
 * Every statement that steps outside the row rules on purpose (ctx.db.asPlugin), one line each: a reviewer or an agent
 * reads these and no others to know what reaches beyond a user's own rows.
 */
export function beyondRows(dir: string): string[] {
  const out: string[] = []
  for (const folder of ["tools", "triggers", "channels"]) {
    const d = path.join(dir, folder)
    if (!fs.existsSync(d)) continue
    for (const f of fs.readdirSync(d).sort()) {
      if (!/\.(ts|js|mjs|tsx)$/.test(f)) continue
      fs.readFileSync(path.join(d, f), "utf8")
        .split("\n")
        .forEach((line, i) => {
          if (/\basPlugin\b/.test(line)) out.push(`${folder}/${f}:${i + 1} reaches beyond a user's own rows (asPlugin): ${line.trim().slice(0, 140)}`)
        })
    }
  }
  return out
}

function checkFiles(dir: string): string[] {
  const c = path.join(dir, "checks")
  if (!fs.existsSync(c)) return []
  return fs
    .readdirSync(c)
    .filter((f) => /\.(test|check)\.(ts|js|mjs)$/.test(f))
    .sort()
    .map((f) => path.join(c, f))
}

/**
 * What can be checked of a plugin without running any of its code: its manifest, its SQL, that every code file reads,
 * and no link out of its folder. An agent's draft gets only this before its person says yes.
 */
export async function checkStatic(dir: string): Promise<string[]> {
  const out: string[] = []
  try {
    const m = readManifest(dir)
    if (m.runtime !== "portable-v1" && !viewFiles(dir).length && !m.main && !publicPages(dir).length && !publicPages(dir, "users").length) out.push(`It needs at least one screen: a file in views/, a Site page in public/ or users/ (or code that gives something, named by "main").`)
  } catch (e: any) {
    out.push(`plugin.json: ${e.message}`)
  }
  for (const l of linksOut(dir)) out.push(`${l} is a link to a place outside the plugin's folder: copy the file in instead.`)
  for (const kind of ["migrations", "seed"]) {
    const d = path.join(dir, kind)
    if (!fs.existsSync(d)) continue
    for (const f of fs.readdirSync(d).filter((x) => x.endsWith(".sql")).sort()) {
      const text = fs.readFileSync(path.join(d, f), "utf8")
      try {
        for (const st of split(text)) {
          const why = refuse(st, kind === "migrations" && !/^\s*--\s*second step\b/i.test(text) ? "migration" : "query")
          if (why) out.push(`${kind}/${f}: ${why}`)
        }
      } catch (e) {
        out.push(`${kind}/${f}: ${e instanceof SqlError ? e.message : e}`)
      }
    }
  }
  const { transform } = await import("esbuild")
  for (const folder of ["tools", "triggers", "views", "channels", "public", "users", "components"]) {
    const d = path.join(dir, folder)
    if (!fs.existsSync(d)) continue
    for (const f of fs.readdirSync(d, { recursive: true }).map(String).filter((x) => /\.(ts|tsx|js|jsx|mts|mjs)$/.test(x))) {
      try {
        await transform(fs.readFileSync(path.join(d, f), "utf8"), { loader: /x$/.test(f) ? "tsx" : "ts", format: "esm" })
      } catch (e: any) {
        const first = e?.errors?.[0]
        out.push(`${folder}/${f}${first?.location ? `:${first.location.line}` : ""}: ${first?.text ?? e?.message ?? e}`)
      }
    }
  }
  return out
}

/**
 * A plugin's own checks, after its person's yes only, walled like plugin code: no settings (no vault, no database
 * address), a throwaway home and temporary folder, and on a machine with the system's sandbox (bubblewrap) no network
 * and nothing of the machine but Node, the framework and the copy being checked.
 */
function runChecks(root: string, plugin: PluginInfo, files: string[]): Promise<{ ok: boolean; output: string }> {
  const box = sandbox()
  if (!box.ok) return Promise.resolve({ ok: false, output: "Plugin checks need the Linux sandbox, bubblewrap. Run singular check on Linux with user namespaces enabled or in Singular's container." })
  return new Promise((resolve) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${brand.command}-checks-`))
    // Its own test run, with none of Singular's settings: only what Node needs to find itself.
    const env: Record<string, string> = { NODE_NO_WARNINGS: "1", TMPDIR: tmp, HOME: tmp, PATH: "/usr/bin:/bin" }
    const fixture = path.join(tmp, "repo")
    const spec = "./plugins/" + plugin.name
    const dir = path.join(fixture, spec)
    fs.mkdirSync(path.dirname(dir), { recursive: true })
    const source = plugin.sourceDir ?? plugin.dir
    const config = readConfig(root)
    try {
      // Only this plugin and framework code enter the test namespace. Other plugins, .git, the live
      // database, deployment files and the real environment are absent even for a hand-run check.
      const copy = snapshot(source, root, plugin.runtime ?? "node-v1", plugin.runtime === "application-v1" ? plugin.revision : undefined)
      try {
        fs.cpSync(copy.dir, dir, { recursive: true, filter: (file) => !path.basename(file).startsWith(".") })
      } finally { fs.rmSync(copy.home, { recursive: true, force: true }) }
      // The fixture uses only its own config and sanitized npm metadata. Verify the deployment pin above before
      // generating its fixture counterpart. Dependencies are mounted read-only below.
      fs.symlinkSync(fs.realpathSync(path.join(root, "node_modules")), path.join(fixture, "node_modules"), "dir")
      const lockFile = path.join(root, "package-lock.json")
      const lock = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, "utf8")) : {}
      const packages = Object.fromEntries(Object.entries(lock.packages ?? {}).map(([k, v]) => {
        const { version, integrity, dev, optional } = v as Record<string, unknown>
        return [k, { version, integrity, dev, optional }]
      }))
      fs.writeFileSync(path.join(fixture, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }))
      const policy = plugin.runtime === "application-v1" ? { [spec]: snapshot(dir, fixture, "application-v1", undefined, true).revision } : undefined
      fs.writeFileSync(path.join(fixture, brand.config), JSON.stringify({ name: "Plugin check", plugins: [...config.plugins.filter((s) => s.startsWith("base:")), spec], runtimes: policy }))
    } catch (e: any) {
      fs.rmSync(tmp, { recursive: true, force: true })
      resolve({ ok: false, output: String(e.message ?? e) })
      return
    }
    const node = [process.execPath, "--import", REGISTER, "--test", "--test-reporter=spec", "--test-concurrency=1", ...files.map((f) => path.join(dir, path.relative(source, f)))]
    const real = (p: string) => {
      try {
        return fs.realpathSync(p)
      } catch {
        return p
      }
    }
    const pkg = real(path.resolve(path.dirname(REGISTER), ".."))
    const reads = new Set([pkg, path.dirname(path.dirname(real(process.execPath)))])
    // Every node_modules folder Node would look in, from the copy and from the framework.
    for (const from of [real(root), pkg])
      for (let d = from; ; d = path.dirname(d)) {
        if (fs.existsSync(path.join(d, "node_modules"))) reads.add(real(path.join(d, "node_modules")))
        if (path.dirname(d) === d) break
      }
    const args = ["--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--tmpfs", "/tmp", "--ro-bind", "/usr", "/usr", "--ro-bind-try", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64", "--ro-bind-try", "/bin", "/bin", ...[...reads].filter((r) => fs.existsSync(r) && !real(root).startsWith(r + path.sep)).flatMap((r) => ["--ro-bind", r, r]), "--bind", tmp, tmp, "--dev", "/dev", ...(box.proc ? ["--proc", "/proc"] : []), "--chdir", fixture, "--", ...node]
    const child = spawn(box.bin, args, { cwd: root, env })
    const outputLimit = 1024 * 1024
    let output = ""
    let failure = ""
    const timer = setTimeout(() => {
      failure = "The plugin's checks ran for more than two minutes."
      child.kill("SIGKILL")
    }, 120_000)
    const append = (data: Buffer) => {
      if (output.length >= outputLimit) return
      output += String(data).slice(0, outputLimit - output.length)
    }
    child.stdout.on("data", append)
    child.stderr.on("data", append)
    child.on("error", (e) => { failure = e.message })
    child.on("close", (code) => {
      clearTimeout(timer)
      fs.rmSync(tmp, { recursive: true, force: true })
      resolve({ ok: code === 0 && !failure, output: [failure, output].filter(Boolean).join("\n") })
    })
  })
}
