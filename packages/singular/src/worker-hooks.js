// The TypeScript hook for a plugin's own process (src/worker.ts): the same as register.js and strip.js, run in the
// process's own thread, since the process may start no threads and no programs.
import { existsSync, readFileSync } from "node:fs"
import { registerHooks, stripTypeScriptTypes } from "node:module"
import { fileURLToPath } from "node:url"

/**
 * Code of the plugin itself (its folder, its packages), not the framework's own files. The framework may itself be in
 * a node_modules folder (installed from a registry): only packages under its own node_modules count as outside it.
 */
const FRAMEWORK = new URL("..", import.meta.url).href
export const isPluginCode = (parent, framework = FRAMEWORK) => !parent.startsWith(framework) || parent.startsWith(`${framework}node_modules/`)

process.removeAllListeners("warning")
process.on("warning", () => {})
/** Node's modules a plugin may not import: they write files (sqlite), reach the engine (v8, inspector) or start code. */
export const FORBIDDEN = new Set(["sqlite", "inspector", "inspector/promises", "v8", "vm", "wasi", "trace_events", "cluster", "repl", "worker_threads", "child_process", "module"])

const source = existsSync(new URL("./cli.ts", import.meta.url))
const guarded = !process.argv.includes("--no-guards")
registerHooks({
  resolve(specifier, context, next) {
    if (guarded && context.parentURL) {
      const id = specifier.replace(/^node:/, "")
      if (FORBIDDEN.has(id) && isPluginCode(context.parentURL)) {
        const e = new Error(`Not allowed: a plugin may not use node:${id}. It keeps its data in its own tables and files (ctx.db, ctx.files).`)
        e.code = "not_allowed"
        throw e
      }
    }
    if (source && (specifier === "@eliasstravik/singular" || specifier.startsWith("@eliasstravik/singular/"))) {
      context = { ...context, conditions: [...context.conditions, "singular-source"] }
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url.startsWith("file:") && url.includes("/node_modules/") && /\.(m?ts)$/.test(new URL(url).pathname)) {
      return { format: "module", source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), "utf8"), { mode: "strip" }), shortCircuit: true }
    }
    return next(url, context)
  },
})
