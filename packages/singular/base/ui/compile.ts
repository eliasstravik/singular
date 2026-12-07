// A plugin's screens, made ready for the browser when they are asked for: each view file is bundled with esbuild into
// one script that hands its screen to the frame, and the Tailwind classes the screens use become one stylesheet.
// React and the kit are the frame's own copies, so a screen is small and looks like the rest.
import { createHash } from "node:crypto"
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import * as esbuild from "esbuild"
import { compile as tailwind } from "tailwindcss"

/** What a screen may import that the frame already has: React, and the kit. */
export const SHARED = ["react", "react/jsx-runtime", "react/jsx-dev-runtime", "react-dom", "@eliasstravik/singular/kit"]

/** The kit's parts, by name: what a screen may import from it (read from the built kit). */
let kitNames: Set<string> | undefined
export function kitParts(): Set<string> {
  if (kitNames) return kitNames
  const text = fs.readFileSync(path.join(DIST, "kit-server.js"), "utf8")
  const last = [...text.matchAll(/export\s*\{([^}]*)\}/g)].pop()?.[1] ?? ""
  kitNames = new Set(last.split(",").map((x) => x.trim().split(/\s+as\s+/).pop()!.trim()).filter(Boolean))
  return kitNames
}

/** The names a screen file takes from the kit that the kit does not have. */
export function unknownKitParts(source: string): string[] {
  const have = kitParts()
  const out: string[] = []
  // Types are not parts (they leave with the build): "import type { … }" and "type X" are not checked.
  for (const m of source.matchAll(/import\s*(type\s*)?\{([^}]*)\}\s*from\s*["']@eliasstravik\/singular\/kit["']/g)) {
    if (m[1]) continue
    for (const raw of m[2]!.split(",").map((x) => x.trim())) {
      if (!raw || raw.startsWith("type ")) continue
      const n = raw.split(/\s+as\s+/)[0]!.trim()
      if (!have.has(n)) out.push(n)
    }
  }
  return out
}

/** Pop-ups the kit no longer has: Singular opens a page of its own instead (SubPage, ConfirmCard). */
export const POPUPS = /\b(AlertDialog\w*|Dialog\w*|Sheet\w*|Drawer\w*)\b/

/** The pop-ups a screen file takes from the kit, by name. */
export function popupsIn(source: string): string[] {
  const out: string[] = []
  for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@eliasstravik\/singular\/kit["']/g))
    for (const n of m[1]!.split(",").map((x) => x.trim().split(/\s+as\s+/)[0]!.trim())) if (n && POPUPS.test(n) && new RegExp(`^${POPUPS.source}$`).test(n)) out.push(n)
  return out
}

type Built = { code: string; inputs: Record<string, number> }
const cache = new Map<string, Built>()

const mtime = (f: string) => {
  try {
    return fs.statSync(f).mtimeMs
  } catch {
    return -1
  }
}

/** Where a plugin keeps its screens: views/ for members; on the Site, public/ for anyone and users/ for signed-in users. */
export type Folder = "views" | "public" | "users"

/** A Site page's name: its path in public/ or users/, a part in brackets taking any value ("classes/[id]"). */
export const SITE_NAME = /^(?:_layout|(?:[a-z0-9][a-z0-9_-]*|\[[a-z][a-zA-Z0-9_]*\])(?:\/(?:[a-z0-9][a-z0-9_-]*|\[[a-z][a-zA-Z0-9_]*\]))*)$/

/** The view file for a view's name (or a Site page's), if the plugin has one. */
export function viewFile(dir: string, view: string, folder: Folder = "views"): string | undefined {
  if (folder === "views" ? !/^[a-z][a-z0-9_-]*$/.test(view) : !SITE_NAME.test(view)) return undefined
  for (const ext of ["tsx", "jsx", "ts", "js"]) {
    const f = path.join(dir, folder, `${view}.${ext}`)
    if (fs.existsSync(f)) return f
  }
  return undefined
}

// The compiler runs on the host. Check the resolved file before esbuild reads any source, including
// files selected through package entry points or links. Node's runtime wall starts only after bundling.
function pageFiles(dir: string): esbuild.Plugin {
  const roots = new Set([fs.realpathSync(dir)])
  for (const start of [dir, import.meta.dirname]) {
    for (let d = start; ; d = path.dirname(d)) {
      const modules = path.join(d, "node_modules")
      if (fs.existsSync(modules) && path.basename(fs.realpathSync(modules)) === "node_modules") roots.add(fs.realpathSync(modules))
      if (d === path.dirname(d)) break
    }
  }
  return {
    name: "page-files",
    setup(builder) {
      builder.onLoad({ filter: /.*/, namespace: "file" }, (args) => {
        const file = fs.realpathSync(args.path)
        if (file === path.join(DIST, "kit-server.js") || [...roots].some((root) => file.startsWith(root + path.sep))) return
        return { errors: [{ text: "A screen can only import files inside its plugin or installed dependencies." }] }
      })
    },
  }
}

/**
 * One screen as a script: it calls __singular.define("<plugin>/<view>", Screen) (a public page: "<plugin>/public:<page>").
 * Built again when a file it uses changed.
 */
export async function buildView(plugin: string, dir: string, view: string, opts: { minify?: boolean; folder?: Folder } = {}): Promise<string> {
  const folder = opts.folder ?? "views"
  const file = viewFile(dir, view, folder)
  if (!file) throw new Error(`There is no ${folder}/${view}.tsx in ${plugin}.`)
  const name = folder === "views" ? view : `${folder}:${view}`
  const key = `${file}|${opts.minify ? 1 : 0}`
  const had = cache.get(key)
  if (had && Object.entries(had.inputs).every(([f, t]) => mtime(f) === t)) return had.code
  const r = await esbuild.build({
    entryPoints: [file],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "__singularScreen",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    minify: !!opts.minify,
    metafile: true,
    logLevel: "silent",
    absWorkingDir: dir,
    tsconfigRaw: {},
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    footer: { js: `globalThis.__singular.define(${JSON.stringify(`${plugin}/${name}`)}, __singularScreen.default);` },
    plugins: [
      pageFiles(dir),
      {
        // A screen bundles only its own plugin's files and packages: never a file of another plugin, the repo's
        // settings or the machine's, by a relative or absolute path.
        name: "own-files",
        setup(b) {
          b.onResolve({ filter: /^(\.|\/)/ }, (a) => {
            const to = path.resolve(a.resolveDir || dir, a.path)
            const inside = (p: string) => p === dir || p.startsWith(dir + path.sep)
            if (inside(to) || a.importer.includes(`${path.sep}node_modules${path.sep}`)) return undefined
            return { errors: [{ text: `${path.relative(dir, a.importer) || a.importer} imports ${a.path}, outside ${plugin}'s folder: a screen uses only its own files, the kit and packages.` }] }
          })
        },
      },
      {
        name: "shared",
        setup(b) {
          const filter = new RegExp(`^(${SHARED.map((s) => s.replace(/[/.]/g, "\\$&")).join("|")})$`)
          b.onResolve({ filter }, (a) => ({ path: a.path, namespace: "shared" }))
          b.onLoad({ filter: /.*/, namespace: "shared" }, (a) => ({ contents: `module.exports = globalThis.__singular.modules[${JSON.stringify(a.path)}]`, loader: "js" }))
        },
      },
    ],
  })
  const inputs: Record<string, number> = {}
  for (const f of Object.keys(r.metafile!.inputs)) if (!f.startsWith("shared:")) inputs[path.resolve(dir, f)] = mtime(path.resolve(dir, f))
  for (const f of Object.keys(inputs)) {
    if (f.includes(`${path.sep}node_modules${path.sep}`)) continue
    const text = fs.readFileSync(f, "utf8")
    const used = popupsIn(text)
    // The Site is the business's own: a pop-up there is a warning in singular check, not a stop.
    if (used.length && folder === "views")
      throw new Error(`${path.relative(dir, f)} uses ${used.join(", ")}, and Singular has no pop-ups: they look wrong in a chat and on a phone. Give the form its own page instead (a view of its own, or SubPage with a back link; ConfirmCard to ask before something that can't be undone). See docs/kit.`)
    // A misspelt part would build and then break the screen: it is refused here, by name.
    const unknown = unknownKitParts(text).filter((n) => !used.includes(n))
    if (unknown.length) throw new Error(`${path.relative(dir, f)} takes ${unknown.join(", ")} from the kit, which has no such part${unknown.length === 1 ? "" : "s"}. The parts are listed in docs/kit.`)
  }
  const code = r.outputFiles![0]!.text
  cache.set(key, { code, inputs })
  return code
}

/** Why a view does not build, or undefined when it does. */
export async function viewProblem(plugin: string, dir: string, view: string, folder: Folder = "views"): Promise<string | undefined> {
  try {
    await buildView(plugin, dir, view, { folder })
    return undefined
  } catch (e: any) {
    const first = e?.errors?.[0]
    if (first) return `${folder}/${view}: ${first.text}${first.location ? ` (line ${first.location.line})` : ""}`
    return `${folder}/${view}: ${e?.message ?? e}`
  }
}

/**
 * A plugin's Site pages in public/ (or users/), by name: index answers at the plugin's address, classes at
 * …/classes, classes/[id] at …/classes/<any id>, classes/index at …/classes. Files starting with _ are not pages.
 */
export function publicPages(dir: string, folder: "public" | "users" = "public"): string[] {
  const d = path.join(dir, folder)
  if (!dir || !fs.existsSync(d)) return []
  const out: string[] = []
  const walk = (sub: string, depth: number) => {
    if (depth > 6) return
    let names: fs.Dirent[] = []
    try {
      names = fs.readdirSync(path.join(d, sub), { withFileTypes: true })
    } catch {
      return
    }
    for (const n of names) {
      const rel = sub ? `${sub}/${n.name}` : n.name
      if (n.isDirectory()) {
        if (/^([a-z0-9][a-z0-9_-]*|\[[a-z][a-zA-Z0-9_]*\])$/.test(n.name)) walk(rel, depth + 1)
        continue
      }
      if (!/\.(tsx|jsx|ts|js)$/.test(n.name) || n.name.endsWith(".d.ts") || n.name.startsWith("_")) continue
      const name = rel.replace(/\.[^.]+$/, "")
      if (SITE_NAME.test(name)) out.push(name)
    }
  }
  walk("", 0)
  return out.sort()
}

/** Pop-ups a Site page takes from the kit: allowed there, and singular check warns. */
export function sitePopups(dir: string): string[] {
  const out: string[] = []
  for (const folder of ["public", "users"] as const)
    for (const f of screenFiles(dir, folder)) {
      const used = popupsIn(fs.readFileSync(f, "utf8"))
      if (used.length) out.push(`${path.relative(dir, f)} uses ${used.join(", ")}: a pop-up on the Site is allowed, and it reads badly on a phone. A page of its own reads better.`)
    }
  return out
}

const serverCache = new Map<string, { key: string; code: string; inputs: Record<string, number> }>()
const PKG_REQUIRE = createRequire(import.meta.url)
const DIST = path.join(import.meta.dirname, "dist")

/**
 * A Site page for drawing on the server: the page, the kit and React as one module whose draw() runs the page's
 * load and meta and draws it to HTML. It runs in the plugin's own process, like its tools. key changes with its files.
 */
export async function buildServer(plugin: string, dir: string, folder: "public" | "users", name: string): Promise<{ key: string; code: string }> {
  const file = viewFile(dir, name, folder)
  if (!file) throw new Error(`There is no ${folder}/${name}.tsx in ${plugin}.`)
  const had = serverCache.get(file)
  if (had && Object.entries(had.inputs).every(([f, t]) => mtime(f) === t)) return had
  const pkgDir = (n: string) => path.dirname(PKG_REQUIRE.resolve(`${n}/package.json`))
  const r = await esbuild.build({
    stdin: {
      contents: `import * as P from ${JSON.stringify(file)}
import * as React from "react"
import { renderToString } from "react-dom/server"
export async function draw(a) {
  if (a.info) return { revalidate: typeof P.revalidate === "number" ? P.revalidate : 0, sitemap: P.sitemap ?? null, csp: P.csp ?? null }
  const data = typeof P.load === "function" ? await P.load({ params: a.params, user: a.user, url: a.url, call: a.call }) : null
  const meta = typeof P.meta === "function" ? await P.meta({ data, params: a.params }) : (P.meta ?? null)
  const props = { data: data ?? null, params: a.params, user: a.user, base: a.base, nav: a.nav, business: a.business, path: a.path }
  const html = renderToString(React.createElement(P.default, a.slot ? { ...props, children: React.createElement("singular-slot") } : props))
  return { data: data ?? null, meta, html }
}
`,
      resolveDir: dir,
      loader: "js",
      sourcefile: `${plugin}-${folder}-${name}-server.js`,
    },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    target: "node22",
    jsx: "automatic",
    minify: true,
    metafile: true,
    logLevel: "silent",
    absWorkingDir: dir,
    tsconfigRaw: {},
    legalComments: "none",
    loader: { ".css": "empty", ".svg": "dataurl", ".png": "dataurl", ".woff2": "empty", ".woff": "empty" },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [pageFiles(dir)],
    alias: { "@eliasstravik/singular/kit": path.join(DIST, "kit-server.js"), react: pkgDir("react"), "react-dom": pkgDir("react-dom") },
    banner: { js: "const require = (m) => process.getBuiltinModule(m);" },
  })
  const inputs: Record<string, number> = {}
  for (const f of Object.keys(r.metafile!.inputs)) {
    const abs = path.resolve(dir, f)
    if (!abs.includes(`${path.sep}node_modules${path.sep}`) && fs.existsSync(abs)) inputs[abs] = mtime(abs)
  }
  inputs[file] = mtime(file)
  const code = r.outputFiles![0]!.text
  const key = `${plugin}:${folder}:${name}:${createHash("sha256").update(code).digest("hex").slice(0, 16)}`
  const out = { key, code, inputs }
  serverCache.set(file, out)
  return out
}

const require = createRequire(import.meta.url)
const THEME = fs.readFileSync(path.join(import.meta.dirname, "views.css"), "utf8")
/** The last few stylesheets: the web app's (every plugin's files) and a chat's (one plugin's) take turns. */
const cssCache = new Map<string, string>()

/** The Tailwind classes every listed screen file uses, as one stylesheet with the kit's tokens. */
export async function viewsCss(files: string[]): Promise<string> {
  const key = files.map((f) => `${f}:${mtime(f)}`).join("|")
  const had = cssCache.get(key)
  if (had !== undefined) return had
  const words = new Set<string>()
  for (const f of files) {
    let text = ""
    try {
      text = fs.readFileSync(f, "utf8")
    } catch {
      continue
    }
    for (const w of text.split(/[\s"'`{}();,<>=]+/)) if (w && w.length < 120) words.add(w)
  }
  const c = await tailwind(THEME, {
    base: import.meta.dirname,
    loadStylesheet: async (id: string, base: string) => {
      const file = require.resolve(id.endsWith(".css") ? id : `${id}.css`, { paths: [base] })
      return { path: file, base: path.dirname(file), content: fs.readFileSync(file, "utf8") }
    },
  })
  const css = c.build([...words])
  if (cssCache.size >= 16) cssCache.delete(cssCache.keys().next().value!)
  cssCache.set(key, css)
  return css
}

/** Every view file under a plugin's views/ folder, and the files they reach in its own folder, for the stylesheet. */
export function screenFiles(dir: string, folder: Folder = "views"): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    let names: fs.Dirent[] = []
    try {
      names = fs.readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const n of names) {
      if (n.name === "node_modules" || n.name.startsWith(".")) continue
      const f = path.join(d, n.name)
      if (n.isDirectory()) walk(f)
      else if (/\.(tsx|jsx|ts|js)$/.test(n.name) && !n.name.endsWith(".d.ts")) out.push(f)
    }
  }
  walk(path.join(dir, folder))
  walk(path.join(dir, "components"))
  return out.sort()
}
