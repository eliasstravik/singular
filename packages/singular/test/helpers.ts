import nodeHttp from "node:http"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"

export const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
// The ready gate runs these fixtures beside the installed JavaScript and assets.
const FRAMEWORK = path.basename(PKG) === "runtime" ? path.dirname(PKG) : PKG
export const BIN = path.join(FRAMEWORK, "bin", "singular.js")

/** A throwaway repo: singular.json listing Storage and these plugins, each a map of file → text. */
export function repo(plugins: Record<string, Record<string, string>>, opts: { name?: string; extra?: string[]; people?: boolean; accounts?: boolean; triggers?: boolean; users?: boolean; live?: boolean } = {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "singular-test-"))
  const base = opts.people
    ? ["base:storage", "base:members", "base:approvals", ...(opts.accounts || opts.users ? ["base:accounts"] : []), ...(opts.users ? ["base:mail", "base:users"] : []), ...(opts.triggers ? ["base:triggers", "base:activity"] : []), ...(opts.live || opts.users ? ["base:live"] : []), "base:ui", "base:agent", "base:plugins"]
    : ["base:storage"]
  fs.writeFileSync(path.join(root, "singular.json"), JSON.stringify({ name: opts.name ?? "Acme", plugins: [...base, ...Object.keys(plugins).map((p) => `./plugins/${p}`), ...(opts.extra ?? [])] }))
  for (const [name, files] of Object.entries(plugins)) write(root, `plugins/${name}`, files)
  // Plugins import the framework by its package name.
  fs.mkdirSync(path.join(root, "node_modules", "@eliasstravik"), { recursive: true })
  fs.symlinkSync(FRAMEWORK, path.join(root, "node_modules", "@eliasstravik", "singular"))
  return root
}

export function write(root: string, dir: string, files: Record<string, string>) {
  for (const [f, text] of Object.entries(files)) {
    const file = path.join(root, dir, f)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
}

export const manifest = (name: string, more: Record<string, unknown> = {}) => JSON.stringify({ name, title: name[0]!.toUpperCase() + name.slice(1), about: `The ${name} plugin.`, ...more })
export const VIEW = "export default function View() { return null }\n"

/** A notes plugin on every rung up to tools. */
export const notes = (): Record<string, string> => ({
  "plugin.json": manifest("notes"),
  "views/list.tsx": VIEW,
  "migrations/001-notes.sql": "create table notes (id bigint generated always as identity primary key, text text not null);\n",
  "seed/notes.sql": "insert into notes (text) values ('Order more flour');\n",
  "tools/add.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Add a note.", input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  run: (i: { text: string }, ctx) => ctx.db.one("insert into notes (text) values ($1) returning *", [i.text]) })
`,
  "tools/list.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Every note.", run: (_i, ctx) => ctx.db.query("select text from notes order by id") })
`,
})

export function rm(root: string) {
  fs.rmSync(root, { recursive: true, force: true })
}

/** A notes plugin with a tool that deletes, which an agent may only run with its person's yes. */
export const notesWithDelete = (): Record<string, string> => ({
  ...notes(),
  "tools/clear.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Delete", about: "Delete every note.", run: async (_i, ctx) => ({ deleted: (await ctx.db.query("delete from notes returning id")).length }) })
`,
})

/** One request the way a browser sends it, by Node's own http client: its status, headers and text. */
function navigate(url: string, o: { method: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; headers: Headers; text: string }> {
  return new Promise((resolve, reject) => {
    const req = nodeHttp.request(url, { method: o.method, headers: { ...o.headers, ...(o.body !== undefined ? { "content-length": String(Buffer.byteLength(o.body)) } : {}) } }, (res) => {
      const chunks: Buffer[] = []
      res.on("data", (c) => chunks.push(c))
      res.on("end", () => {
        const h = new Headers()
        for (const [k, v] of Object.entries(res.headers)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) h.append(k, x)
        resolve({ status: res.statusCode ?? 0, headers: h, text: Buffer.concat(chunks).toString("utf8") })
      })
      res.on("error", reject)
    })
    req.on("error", reject)
    req.end(o.body)
  })
}

/** A small browser: keeps cookies, does not follow redirects, sends forms. */
export class Browser {
  jar = new Map<string, string>()
  base: string
  constructor(base: string) {
    this.base = base
  }
  async go(pathOrUrl: string, form?: Record<string, string>, headers: Record<string, string> = {}) {
    const url = pathOrUrl.startsWith("http") ? pathOrUrl : this.base + pathOrUrl
    // A browser opening a page says so (Sec-Fetch-Mode: navigate). Node's fetch always says "cors", like a page's
    // script, so this browser uses Node's own client.
    const res = await navigate(url, {
      method: form ? "POST" : "GET",
      headers: { accept: "text/html,application/xhtml+xml", "sec-fetch-mode": "navigate", cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(form ? { "content-type": "application/x-www-form-urlencoded", origin: new URL(url).origin } : {}), ...headers },
      body: form ? new URLSearchParams(form).toString() : undefined,
    })
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(";")
      const i = kv!.indexOf("=")
      const k = kv!.slice(0, i)
      const v = kv!.slice(i + 1)
      if (/Max-Age=0/.test(c)) this.jar.delete(k)
      else this.jar.set(k, v)
    }
    return { status: res.status, location: res.headers.get("location") ?? "", text: res.text, headers: res.headers }
  }
  /** Run a tool as this browser's person, the way the screens do. */
  async call(tool: string, input?: unknown): Promise<{ ok: boolean; result?: any; error?: string; message?: string }> {
    const res = await fetch(this.base + "/_ui/call", {
      method: "POST",
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), "content-type": "application/json", origin: this.base, "x-singular": "1" },
      body: JSON.stringify({ tool, input }),
    })
    return res.status === 401 ? { ok: false, error: "needs_sign_in" } : res.json()
  }
  /** Answer an approval, the way the Approvals page does. */
  async answer(id: string, yes: boolean, where = "approvals") {
    const res = await fetch(this.base + "/_approvals/answer", {
      method: "POST",
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), "content-type": "application/json", origin: this.base, "x-singular": "1" },
      body: JSON.stringify({ id, yes, where }),
    })
    return res.json()
  }
}

/** A stand-in code host: repos under one folder, fetched as file://<folder>/<owner>/<repo>.git. */
export function codeHost(): { dir: string; url: string; repo: (full: string, files: Record<string, string>, tag?: string) => string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-host-"))
  return {
    dir,
    url: `file://${dir}`,
    repo(full, files, tag) {
      const at = path.join(dir, `${full}.git`)
      fs.mkdirSync(at, { recursive: true })
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Maker", "-c", "user.email=maker@example.com", ...args], { cwd: at, stdio: "pipe", encoding: "utf8" })
      if (!fs.existsSync(path.join(at, ".git"))) git("init", "-q", "-b", "main")
      write(at, "", files)
      git("add", "-A")
      git("commit", "-q", "-m", "A version")
      if (tag) git("tag", tag)
      return git("rev-parse", "HEAD").trim()
    },
  }
}

/** Make a folder a git repository with one commit, as `singular new` does. */
export function gitInit(root: string) {
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: root, stdio: "pipe", encoding: "utf8" })
  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\n.singular/\n")
  git("init", "-q", "-b", "main")
  git("add", "-A")
  git("commit", "-q", "-m", "Start")
  return (...args: string[]) => git(...args)
}

/** A fresh database on the server for one test; dropped afterwards. */
export async function freshDb(): Promise<{ url: string; drop: () => Promise<void> }> {
  const { default: pg } = await import("pg")
  const name = `singular_test_${randomBytes(5).toString("hex")}`
  const admin = new pg.Client({ connectionString: process.env.SINGULAR_TEST_DATABASE_URL })
  await admin.connect()
  await admin.query(`create database ${name}`)
  await admin.end()
  const u = new URL(process.env.SINGULAR_TEST_DATABASE_URL!)
  u.pathname = `/${name}`
  return {
    url: u.toString(),
    drop: async () => {
      const c = new pg.Client({ connectionString: process.env.SINGULAR_TEST_DATABASE_URL })
      await c.connect()
      await c.query(`drop database if exists ${name} with (force)`)
      await c.end()
    },
  }
}


/** The newest code mailed to this address (caught in the mailbox: no sending service in a test). */
export async function codeFor(mail: { caught: (to?: string) => Promise<{ subject: string }[]> }, email: string): Promise<string> {
  for (let i = 0; i < 50; i++) {
    const m = (await mail.caught(email))[0]
    const c = m && /\b(\d{6})\b/.exec(m.subject)?.[1]
    if (c) return c
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`No code reached ${email}.`)
}

/** A browser through the redirects on this Singular, to the page it lands on (or the address elsewhere it is sent to). */
export async function walk(browser: Browser, to: string, form?: Record<string, string>) {
  let at = new URL(to, browser.base)
  let r = await browser.go(at.pathname + at.search, form)
  for (let i = 0; i < 10 && r.status >= 300 && r.status < 400; i++) {
    const next = new URL(r.location, at)
    if (next.origin !== new URL(browser.base).origin) return { ...r, at: next }
    at = next
    r = await browser.go(at.pathname + at.search)
  }
  return { ...r, at }
}

/** How many of these moments fall in the busiest window of `ms` (less `slack` ms, for timers and the network). */
export function mostInAnyWindow(times: number[], ms: number, slack = 15): number {
  const t = [...times].sort((a, b) => a - b)
  let most = 0
  for (let i = 0; i < t.length; i++) most = Math.max(most, t.filter((x) => x >= t[i]! && x < t[i]! + ms - slack).length)
  return most
}
