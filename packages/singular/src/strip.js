// Lets the framework and any plugin shipped as a package run straight from TypeScript, with no build step.
// Node strips types itself everywhere except inside node_modules; this hook does the same there.
// It also carries a reload's version mark from a plugin's file to the files it imports, so a saved plugin
// reloads whole, not just its first file.
process.removeAllListeners("warning")
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { stripTypeScriptTypes } from "node:module"
import { fileURLToPath } from "node:url"

const source = existsSync(new URL("./cli.ts", import.meta.url))

export async function resolve(specifier, context, next) {
  if (source && (specifier === "@eliasstravik/singular" || specifier.startsWith("@eliasstravik/singular/"))) {
    context = { ...context, conditions: [...context.conditions, "singular-source"] }
  }
  const out = await next(specifier, context)
  const parent = context.parentURL
  if (parent && specifier.startsWith(".") && out.url.startsWith("file:") && !out.url.includes("?")) {
    const from = new URL(parent).searchParams
    const mark = from.get("reload")
    const scope = from.get("scope")
    // Only the plugin's own files: the framework and shared packages stay one copy.
    if (mark && scope && fileURLToPath(out.url).startsWith(scope)) return { ...out, url: `${out.url}?reload=${mark}&scope=${encodeURIComponent(scope)}` }
  }
  return out
}

export async function load(url, context, next) {
  if (url.startsWith("file:") && url.includes("/node_modules/")) {
    const pathname = new URL(url).pathname
    if (/\.(m?ts)$/.test(pathname)) {
      const source = await readFile(fileURLToPath(url), "utf8")
      return { format: "module", source: stripTypeScriptTypes(source, { mode: "strip" }), shortCircuit: true }
    }
  }
  return next(url, context)
}
