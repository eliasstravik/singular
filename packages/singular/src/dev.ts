// singular dev: the loader on this computer, with test data, reachable on 127.0.0.1 only. The person at the
// computer is the owner without signing in. A saved file reloads its plugin.
// While it runs, `singular call` on the same computer reaches it through a key kept in .singular/dev.json.
import { type ChildProcess, spawn } from "node:child_process"
import { randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import http from "node:http"
import path from "node:path"
import { getRequestListener } from "@hono/node-server"
import type { Context } from "hono"
import type { PeopleApi } from "../base/members/index.ts"
import { brand } from "./brand.ts"
import { cleanBackupStage } from "./backup-stage.ts"
import { DEV_OWNER, Loader, pluginWall } from "./loader.ts"
import { type Log, logPath, requestLog } from "./logline.ts"
import { withServerLanguage } from "./i18n.ts"
import { BodyTooLarge, FORM_BYTES, isForm, knownHost } from "./page.ts"
import { alertOut } from "./alert.ts"
import { databaseAway, type Env, json, newApp, requestId, SENT } from "./router.ts"
import { Refusal } from "./types.ts"

/** The running copy: its port on 127.0.0.1, its process, the command's key; and for dev, what started it and where people reach it. */
export type Running = { port: number; pid: number; key: string; by?: "dev" | "mcp"; address?: string }

/** Where people reach dev from outside this computer, when its person said so (`dev --address`): kept in .singular/. */
function addressFile(root: string) {
  return path.join(root, brand.dir, "address")
}
export function outsideAddress(root: string): string | undefined {
  try {
    return fs.readFileSync(addressFile(root), "utf8").trim() || undefined
  } catch {
    return undefined
  }
}
/** Keep dev's outside address ("off" forgets it). It must be a whole web address, like https://box.example.ts.net. */
export function setOutsideAddress(root: string, given: string): string | undefined {
  if (given === "off" || given === "") {
    fs.rmSync(addressFile(root), { force: true })
    return undefined
  }
  let u: URL
  try {
    u = new URL(given)
  } catch {
    throw new Error(`"${given}" is not a web address: give the whole one, like https://box.example.ts.net (or "off").`)
  }
  if (!["http:", "https:"].includes(u.protocol) || u.search || u.hash) throw new Error(`"${given}" is not a web address: give the whole one, like https://box.example.ts.net (or "off").`)
  const clean = `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`
  fs.mkdirSync(path.join(root, brand.dir), { recursive: true })
  fs.writeFileSync(addressFile(root), clean + "\n")
  return clean
}

export function runningFile(root: string) {
  return path.join(root, brand.dir, "dev.json")
}

/**
 * The copy running for this repo, if there is one and its process is alive: the dev copy, or inside the real one's
 * box (SINGULAR_DATA set) the real one.
 */
export function findRunning(root: string): Running | undefined {
  try {
    const file = process.env.SINGULAR_DATA ? path.join(process.env.SINGULAR_DATA, `running-${os.hostname()}.json`) : runningFile(root)
    const r = JSON.parse(fs.readFileSync(file, "utf8")) as Running
    process.kill(r.pid, 0)
    return r
  } catch {
    return undefined
  }
}

export type DevServer = { loader: Loader; port: number; address: string; local?: string; stop: (graceMs?: number) => Promise<void>; vault?: { address: string; child: () => ChildProcess } }

export async function startDev(root: string, opts: { port?: number; safe?: boolean; by?: "dev" | "mcp"; log?: (event: Record<string, unknown>) => void } = {}): Promise<DevServer> {
  if (opts.port !== undefined && (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535)) throw new Error("The dev port must be a whole number from 0 to 65535.")
  const log = opts.log ?? (() => {})
  const other = findRunning(root)
  if (other)
    throw new Error(
      `${brand.name} is already running in dev for this repo, at ${other.address ?? `http://127.0.0.1:${other.port}`} (process ${other.pid}${other.by === "mcp" ? ", started by the agent connection" : ""}).${other.by === "mcp" ? " Open that address; it stops when the agent app ends its connection." : ""}`,
    )
  // The vault, as its own process beside this one: its keys stay in .singular/vault/, never in the repo.
  const vault = await devVault(root, (line) => log({ event: "log", line })).catch((e: any) => {
    log({ event: "log", line: `✗ the vault did not start, so accounts cannot be used: ${e?.message ?? e}` })
    return undefined
  })
  const loader = new Loader(root, { mode: "dev", safe: opts.safe, log: (line) => log({ event: "log", line }) })
  const started = await loader.start()
  if (started.plugins.some((p) => p.runtime === "node-v1") && pluginWall("dev") === "node") loader.log("Legacy Node plugins use dev permissions. Production requires Linux with bubblewrap.", "warn")
  if (!started.ok) {
    await loader.stop()
    vault?.stop()
    throw new Error(started.fatal)
  }
  const key = randomBytes(24).toString("base64url")
  const server = liveLine(http.createServer(answer(loader, key)), loader)
  let port: number
  try {
    port = await listen(server, opts.port ?? 4100)
  } catch (e) {
    await loader.stop()
    vault?.stop()
    throw e
  }
  // Links Singular hands out (approvals, screens, invitations) use the outside address when its person gave one.
  const address = outsideAddress(root) ?? `http://127.0.0.1:${port}`
  loader.address = address
  fs.writeFileSync(runningFile(root), JSON.stringify({ port, pid: process.pid, key, by: opts.by ?? "dev", address } satisfies Running), { mode: 0o600 })

  // Reload a repo plugin when one of its files is saved; start everything again when the config changes.
  let timer: NodeJS.Timeout | undefined
  const pending = new Set<string>()
  let busy: Promise<unknown> = Promise.resolve()
  const watcher = fs.watch(root, { recursive: true }, (_e, file) => {
    if (!file) return
    const f = String(file)
    const top = f.split(path.sep)[0]!
    if (["node_modules", ".git", brand.dir].includes(top)) return
    pending.add(f)
    clearTimeout(timer)
    timer = setTimeout(() => {
      const files = [...pending]
      pending.clear()
      busy = busy.then(async () => {
        // Building in dev: a new plugins/<name>/ with a plugin.json is added to the config by itself.
        const listed = listNew(root, files)
        if (listed.length) log({ event: "log", line: `+ ${listed.join(", ")}: new in plugins/, added to ${brand.config}` })
        if (listed.length || files.includes(brand.config)) {
          const r = await loader.sync()
          if (r.restarted) log({ event: "restarted", ok: !r.fatal, fatal: r.fatal, plugins: loader.plugins() })
          else if (r.fatal) log({ event: "log", line: `✗ ${r.fatal}` })
          else {
            for (const n of r.added) log({ event: "reloaded", plugin: loader.plugin(n), ms: 0, added: true })
            for (const n of r.removed) log({ event: "log", line: `- ${n}: left ${brand.config}, stopped` })
          }
        }
        const names = new Set(files.map((x) => loader.pluginFor(x)).filter((x): x is string => !!x && !listed.includes(x)))
        for (const n of names) {
          const t = Date.now()
          const p = await loader.reload(n)
          if (p) log({ event: "reloaded", plugin: p, ms: Date.now() - t })
        }
      })
    }, 150)
  })

  return {
    loader,
    port,
    address,
    ...(vault ? { vault: { address: vault.address, child: vault.child } } : {}),
    local: `http://127.0.0.1:${port}`,
    stop: async () => {
      clearTimeout(timer)
      watcher.close()
      await busy
      // An open browser tab keeps its connection: close those too, or stopping waits for the tab.
      const closed = new Promise<void>((r) => server.close(() => r()))
      server.closeAllConnections?.()
      await closed
      await loader.stop()
      vault?.stop()
      try {
        const r = JSON.parse(fs.readFileSync(runningFile(root), "utf8"))
        if (r.pid === process.pid) fs.rmSync(runningFile(root))
      } catch {}
    },
  }
}

/**
 * Start the dev vault: `singular vault` as a process of its own, on 127.0.0.1, with its key folder in .singular/vault/.
 * Singular finds it through SINGULAR_VAULT and SINGULAR_VAULT_TOKEN, as the real one does.
 */
async function devVault(root: string, log: (line: string) => void = () => {}): Promise<{ address: string; stop: () => void; child: () => ChildProcess }> {
  const token = randomBytes(24).toString("base64url")
  const keys = path.join(root, brand.dir, "vault")
  let stopping = false
  let tries = 0
  const start = (port: number) => {
    const child = spawn(process.execPath, [path.join(import.meta.dirname, "..", "bin", `${brand.command}.js`), "vault"], {
      env: { ...process.env, SINGULAR_VAULT_TOKEN: token, SINGULAR_VAULT_KEYS: keys, SINGULAR_VAULT_BACKUPS: path.join(keys, "backups"), SINGULAR_VAULT_LISTEN: "127.0.0.1", SINGULAR_VAULT_PORT: String(port), SINGULAR_VAULT_ALLOW: "", SINGULAR_VAULT_PARENT: String(process.pid) },
      stdio: ["ignore", "pipe", "pipe"],
    })
    const ready = new Promise<number>((resolve, reject) => {
      let said = ""
      const t = setTimeout(() => reject(new Error("it did not answer in 20 seconds")), 20_000)
      child.stdout!.on("data", (b) => {
        said += String(b)
        const m = /listens on (\d+)/.exec(said)
        if (m) {
          clearTimeout(t)
          resolve(Number(m[1]))
        }
      })
      child.stderr!.on("data", (b) => (said += String(b)))
      child.once("exit", (code) => {
        clearTimeout(t)
        reject(new Error(`it stopped (${code}): ${said.trim().split("\n").slice(-2).join(" ")}`))
      })
    })
    return { child, ready }
  }
  let now = start(0)
  const port = await now.ready
  now.child.stdout!.resume()
  // On a machine the box's restart rule brings the vault back; in dev, this does: on the same port, so the address
  // Singular holds stays right. Five quick failures in a row and it stops trying, and says so.
  const watch = () =>
    now.child.once("exit", (code) => {
      if (stopping) return
      if (++tries > 5) return log(`✗ the vault stopped (${code}) and did not stay up after 5 tries: restart dev.`)
      log(`the vault stopped (${code}): starting it again`)
      setTimeout(() => {
        if (stopping) return
        now = start(port)
        now.ready.then(
          () => {
            now.child.stdout!.resume()
            setTimeout(() => (tries = 0), 30_000).unref()
          },
          () => {},
        )
        watch()
      }, 500 * tries)
    })
  watch()
  const had = { address: process.env.SINGULAR_VAULT, token: process.env.SINGULAR_VAULT_TOKEN }
  const address = `http://127.0.0.1:${port}`
  process.env.SINGULAR_VAULT = address
  process.env.SINGULAR_VAULT_TOKEN = token
  return {
    address,
    child: () => now.child,
    stop: () => {
      stopping = true
      now.child.kill()
      if (process.env.SINGULAR_VAULT === address) {
        if (had.address === undefined) delete process.env.SINGULAR_VAULT
        else process.env.SINGULAR_VAULT = had.address
        if (had.token === undefined) delete process.env.SINGULAR_VAULT_TOKEN
        else process.env.SINGULAR_VAULT_TOKEN = had.token
      }
    },
  }
}

/**
 * The plugins/<name>/ folders that just got a plugin.json and are not in the config yet: listed in it, in order.
 * Only a folder whose plugin.json was just written counts, so a plugin left out of the config on purpose stays out.
 */
function listNew(root: string, files: string[]): string[] {
  const out: string[] = []
  for (const f of files) {
    const m = /^plugins[\\/]([a-z][a-z0-9-]*)[\\/]plugin\.json$/.exec(f)
    if (!m || !fs.existsSync(path.join(root, f))) continue
    try {
      const c = JSON.parse(fs.readFileSync(path.join(root, brand.config), "utf8"))
      const entry = `./plugins/${m[1]}`
      const has = (c.plugins as string[]).some((p) => p.replace(/\/$/, "") === entry || p.replace(/\/$/, "") === `plugins/${m[1]}`)
      if (has) continue
      c.plugins.push(entry)
      fs.writeFileSync(path.join(root, brand.config), JSON.stringify(c, null, 2) + "\n")
      out.push(m[1]!)
    } catch {}
  }
  return out
}

/**
 * The real one, as its box runs it (`singular start`): the loader in the real mode, its data in dataDir, the repo
 * cloned from the origin first when it is not here yet. People reach it on `listen` (inside the box: every address of
 * the box, behind the web proxy); the command's own way in listens on 127.0.0.1 only, with a key in dataDir.
 */
export async function startReal(root: string, opts: { dataDir: string; port?: number; listen?: string; safe?: boolean; address?: string; log?: Log }): Promise<DevServer> {
  const log = opts.log ?? ((l) => console.log(l))
  const available = process.constrainedMemory()
  if (available && available < 1024 ** 3) throw new Error("Singular needs at least 1 GiB of memory. Raise the memory limit and start it again.")
  fs.mkdirSync(opts.dataDir, { recursive: true })
  cleanBackupStage(opts.dataDir)
  const loader = new Loader(root, { mode: "real", dataDir: opts.dataDir, safe: opts.safe, log })
  if (opts.address) loader.address = opts.address
  const started = await loader.start()
  if (!started.ok) {
    await loader.stop()
    throw new Error(started.fatal)
  }
  const storage = loader.plugins().find((p) => p.name === "storage")
  if (storage && storage.state !== "running") {
    await loader.stop()
    throw new Error(storage.problem ?? "Storage could not start.")
  }
  // A plugin that failed keeps the box from being ready: say which and why, so a host's log shows it.
  for (const p of loader.plugins()) if (p.state === "failed") log(`${p.name} did not start: ${p.problem ?? "no reason given"}`, "error")
  const server = liveLine(http.createServer(answer(loader, "", { command: false })), loader)
  const port = await listen(server, opts.port ?? 3000, opts.listen ?? "127.0.0.1", 0)
  if (!opts.address) loader.address = `http://127.0.0.1:${port}`
  const key = randomBytes(24).toString("base64url")
  const inside = http.createServer(answer(loader, key))
  const insidePort = await listen(inside, 0, "127.0.0.1", 0)
  // A candidate box, started by the updater beside the real one, keeps its own way in.
  // Each copy (deploy --copies) its own, by its host name, so a command run inside one box finds that box.
  const file = path.join(opts.dataDir, process.env.SINGULAR_CANDIDATE ? "running-candidate.json" : `running-${os.hostname()}.json`)
  fs.writeFileSync(file, JSON.stringify({ port: insidePort, pid: process.pid, key } satisfies Running), { mode: 0o600 })
  return {
    loader,
    port,
    address: loader.address,
    stop: async (graceMs = 0) => {
      // A graceful stop: no new requests, the ones under way get up to graceMs to finish, then the rest are cut.
      for (const s of [server, inside]) {
        const closed = new Promise<void>((r) => s.close(() => r()))
        s.closeIdleConnections?.()
        const cut = setTimeout(() => s.closeAllConnections?.(), graceMs)
        await closed
        clearTimeout(cut)
      }
      await loader.stop()
      try {
        if (JSON.parse(fs.readFileSync(file, "utf8")).pid === process.pid) fs.rmSync(file)
      } catch {}
    },
  }
}

/** Serve a started loader on 127.0.0.1 (tests use it for the real mode). */
export async function serve(loader: Loader, port: number): Promise<{ address: string; close: () => Promise<void> }> {
  const key = randomBytes(24).toString("base64url")
  const server = liveLine(http.createServer(answer(loader, key)), loader)
  const p = await listen(server, port)
  loader.address = `http://127.0.0.1:${p}`
  return {
    address: loader.address,
    close: async () => {
      server.closeAllConnections?.()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

/** The lines that stay open: a page's WebSocket at /_live goes to Live; any other is refused. */
function liveLine(server: http.Server, loader: Loader): http.Server {
  // Lines that stay open are not the server's connections any more: closing it ends them too.
  const open = new Set<import("node:stream").Duplex>()
  const closeAll = server.closeAllConnections.bind(server)
  server.closeAllConnections = () => {
    closeAll()
    for (const s of open) s.destroy()
    open.clear()
  }
  server.on("upgrade", (req, socket, head) => {
    open.add(socket)
    socket.once("close", () => open.delete(socket))
    type Up = { upgrade: (r: http.IncomingMessage, s: import("node:stream").Duplex, h: Buffer) => boolean }
    // A page's live line (/_live).
    if (!loader.need<Up>("live")?.upgrade(req, socket, head)) socket.destroy()
  })
  return server
}

function listen(server: http.Server, from: number, host = "127.0.0.1", tries = 50): Promise<number> {
  return new Promise((resolve, reject) => {
    const tryPort = (p: number) => {
      server.once("error", (e: any) => {
        if (e.code === "EADDRINUSE" && p < from + tries) tryPort(p + 1)
        else reject(e)
      })
      // 127.0.0.1 only in dev: it is never reachable from another computer. The real one's box listens on its own
      // network, where only the web proxy reaches it.
      server.listen(p, host, () => resolve((server.address() as any).port))
    }
    tryPort(from)
  })
}

/**
 * Everything a web request meets, on Hono's router: this Singular's own names only, its status, the command's own way
 * in, the Site's name, then the plugins' routes; a JSON 404 when nothing answers. Plugin pages answer on Node's own
 * request and response; nothing here reads a body before they do.
 */
function answer(loader: Loader, key: string, opts: { command?: boolean } = {}): http.RequestListener {
  const app = newApp()
  const status = (c: Context<Env>) => json(c, 200, { ok: true })
  const statusPath = `/_${brand.command}/status`
  // Ready: started, and the database answers. A host's or the updater's check waits for this before it sends anyone.
  const readyPath = `/_${brand.command}/ready`
  const ready = async (c: Context<Env>) => {
    const storage = loader.need<{ ping?: () => Promise<void> }>("storage")
    try {
      if (!storage && loader.plugins().some((p) => p.name === "storage")) throw new Error("Storage is unavailable.")
      if ((loader.mode === "real" || process.env.SINGULAR_CANDIDATE || process.env.SINGULAR_DEFER_MIGRATIONS) && loader.plugins().some((p) => p.state === "failed")) {
        return json(c, 503, { ready: false }, { "retry-after": "5" })
      }
      await storage?.ping?.()
      return json(c, 200, { ready: true })
    } catch {
      return json(c, 503, { ready: false, why: "the database does not answer" }, { "retry-after": "5" })
    }
  }
  app.use("*", async (c, next) => {
    const req = c.env.incoming
    // Every request has an id, in its answer and in every log line about it.
    c.env.outgoing.setHeader("x-request-id", requestId(req))
    // On https, browsers are told to come back only over https, for a year.
    if (loader.mode === "real" && loader.address.startsWith("https://")) c.env.outgoing.setHeader("strict-transport-security", "max-age=31536000")
    // Only this Singular's own host names: a page on another name pointed at 127.0.0.1 gets nothing. A host's health
    // check (it names the box its own way) still hears "up", and nothing more.
    if (!knownHost(req, loader.address)) {
      if (req.method === "GET" && c.req.path === statusPath) return json(c, 200, { ok: true })
      if (req.method === "GET" && c.req.path === readyPath) return ready(c)
      return c.body(`This ${brand.name} answers only at its own address (${loader.address || "127.0.0.1"}), not at ${String(req.headers.host ?? "no host")}.\n`, 421, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" })
    }
    if (Number(req.headers["content-length"]) > FORM_BYTES && isForm(req)) {
      req.resume()
      return json(c, 413, { error: "too_big", message: "The form is too big." })
    }
    return next()
  })
  app.get(statusPath, status)
  app.get(readyPath, ready)
  // A request that failed: the database away is a 503 to try again; anything else is a 500 with its id, an error
  // line in the log, and a post to SINGULAR_ALERT_URL when it is set.
  app.onError((e, c) => {
    const id = requestId(c.env.incoming)
    if (e instanceof BodyTooLarge) return json(c, 413, { error: "too_big", message: e.message, requestId: id })
    if (databaseAway(e)) {
      loader.log("The database is temporarily unavailable", "warn", { requestId: id, method: c.req.method, path: logPath(c.req.path) })
      return json(c, 503, { error: "unavailable", message: "The database is away for a moment. Try again in a few seconds.", requestId: id }, { "retry-after": "5" })
    }
    loader.log("The request failed", "error", { requestId: id, method: c.req.method, path: logPath(c.req.path), error: e.name })
    void alertOut({ title: `${c.req.method} ${logPath(c.req.path)} failed`, detail: e.message, source: "web", requestId: id })
    return json(c, 500, { error: "failed", message: `Something went wrong here. It is written down on the computer that runs it, as request ${id}.`, requestId: id })
  })
  // The command's own way in, for `singular call` and `singular mcp` on this computer while dev runs.
  const command = async (c: Context<Env>) => {
    const { incoming: req, outgoing: res } = c.env
    const mcpPath = c.req.path === `/_${brand.command}/mcp`
    if (opts.command === false || !key) return json(c, 404, { error: "not_found", message: "No plugin answers at this address." })
    const given = Buffer.from(String(req.headers["x-key"] ?? ""))
    const want = Buffer.from(key)
    if (given.length !== want.length || !timingSafeEqual(given, want)) return json(c, 403, { error: "not_allowed", message: "Wrong key." })
    if (mcpPath) {
      // `singular mcp`'s agent connection, as the person on the machine: the MCP SDK's Streamable HTTP, sessions and all.
      const conn = loader.need<{ serve: (req: http.IncomingMessage, res: http.ServerResponse, body: unknown, p: typeof DEV_OWNER) => Promise<void> }>("connection")
      let body: unknown
      if (req.method === "POST")
        try {
          body = JSON.parse(await readAll(req))
        } catch {
          return json(c, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body must be JSON." } })
        }
      if (!conn) return json(c, 200, { jsonrpc: "2.0", id: (body as any)?.id ?? null, error: { code: -32601, message: `The agent connection is not on: add base:agent to ${brand.config}.` } })
      await conn.serve(req, res, body, DEV_OWNER)
      return SENT
    }
    let body: any
    try {
      body = JSON.parse((await readAll(req)) || "{}")
    } catch {
      return json(c, 400, { error: "bad_input", message: "The body must be JSON." })
    }
    try {
      return json(c, 200, await commandCall(loader, body))
    } catch (e: any) {
      if (e instanceof Refusal || e?.name === "Refusal") return json(c, 200, { ok: false, error: e.code, message: e.message, detail: e.detail })
      return json(c, 500, { ok: false, error: "failed", message: String(e?.message ?? e) })
    }
  }
  app.post(`/_${brand.command}/*`, command)
  app.on(["GET", "DELETE"], `/_${brand.command}/mcp`, command)
  app.all("*", async (c, next) => {
    const { incoming: req, outgoing: res } = c.env
    const url = new URL(req.url ?? "/", "http://127.0.0.1")
    // The Site's own name (its domain when deployed): only its pages, /account and what they load answer there.
    const site = loader.need<{ onSite: (r: http.IncomingMessage) => boolean; address: () => string; serve: (r: http.IncomingMessage, s: http.ServerResponse, u: URL, rest: () => Promise<boolean>) => Promise<boolean> }>("site")
    if (site?.onSite(req)) {
      if (await site.serve(req, res, url, () => loader.handle(req, res))) return SENT
      return json(c, 404, { error: "not_found", message: "Nothing answers at this address." })
    }
    // A user's pages live on the Site's name: on the team's address, /account goes there.
    if (site && /^\/account(\/|$)/.test(url.pathname) && site.address() !== loader.address && req.method === "GET") return c.body(null, 302, { location: `${site.address()}${url.pathname}${url.search}`, "cache-control": "no-store" })
    if (await loader.handle(req, res)) return SENT
    return next()
  })
  app.get("/", status)
  app.notFound((c) => json(c, 404, { error: "not_found", message: "No plugin answers at this address." }))
  const listener = getRequestListener((r, env) => app.fetch(r, env), {
    // Better Auth and the rest keep the platform's own Request and Response.
    overrideGlobalObjects: false,
    // A Host header no web address can be made of: refused like any other name that is not this Singular's.
    errorHandler: () => new Response(`This ${brand.name} answers only at its own address (${loader.address || "127.0.0.1"}).\n`, { status: 421, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } }),
  })
  return (req, res) => {
    const request = { requestId: requestId(req) }
    const started = performance.now()
    const method = req.method
    const path = logPath(req.url)
    res.once("close", () => loader.log("Request completed", "info", {
      ...request, method, path, status: res.writableFinished ? res.statusCode : 499, durationMs: Math.round(performance.now() - started),
    }))
    // HEAD is GET without the body: Node already leaves the body out of a HEAD's answer, so the rest answers it as GET.
    if (req.method === "HEAD") req.method = "GET"
    requestLog.run(request, () => {
      const accept = typeof req.headers["accept-language"] === "string" ? req.headers["accept-language"] : undefined
      withServerLanguage(loader.root, accept, loader.need<{ business: () => string }>("language")?.business(), () => { void listener(req, res) })
    })
  }
}

/** A request's whole body as text (the command's own way in: JSON from `singular call`). */
async function readAll(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const ch of req) chunks.push(ch as Buffer)
  return Buffer.concat(chunks).toString("utf8")
}

type Approvals = { waiting: (p?: typeof DEV_OWNER) => Promise<unknown[]>; answerOnMachine: (id: string, yes: boolean) => Promise<unknown> }

/**
 * What the command asks for, run here as the person on the machine: a tool, the list, an approval's answer, or one
 * of the machine's own jobs (a new owner link, a backup now, a look at the repo now).
 */
export async function commandCall(loader: Loader, body: { tool?: string; input?: unknown; dryRun?: boolean; list?: boolean; answer?: { id: string; yes: boolean }; machine?: "owner-link" | "backup" | "backup-before-update" | "backup-check" | "revoke" | "audit" | "vault-rotate" }) {
  if (body.machine === "vault-rotate") {
    const { vaultClient } = await import("./vault.ts")
    const v = vaultClient()
    if (!v) return { ok: false, error: "failed", message: "There is no vault here." }
    return { ok: true, result: await v.rotate() }
  }
  if (body.machine === "audit") {
    const { audit } = await import("./audit.ts")
    return { ok: true, result: await audit(loader) }
  }
  if (body.machine === "revoke") {
    const accounts = loader.need<{ revoke: () => Promise<unknown> }>("accounts")
    if (!accounts) return { ok: false, error: "no_such_tool", message: `Accounts is not on: add base:accounts to ${brand.config}.` }
    return { ok: true, result: await accounts.revoke() }
  }
  if (body.machine) {
    if (body.machine === "owner-link") {
      if (loader.mode === "dev") return { ok: false, error: "failed", message: `In dev you are the owner without signing in: there is no owner link. The real one prints one at deploy, and ${brand.command} owner-link on its machine prints a new one.` }
      const people = loader.need<{ ownerLink: () => Promise<{ link: string; endsAt: string }> }>("people")
      if (!people) return { ok: false, error: "no_such_tool", message: `Members is not on: add base:members to ${brand.config}.` }
      return { ok: true, result: await people.ownerLink() }
    }
    const hosting = loader.need<{ backup: (by: string, beforeUpdate?: boolean) => Promise<unknown>; checkBackup: (by: string) => Promise<unknown> }>("hosting")
    if (!hosting) return { ok: false, error: "no_such_tool", message: `Hosting is not on: add base:hosting to ${brand.config}.` }
    if (body.machine === "backup-before-update") return { ok: true, result: await hosting.backup("the updater", true) }
    if (body.machine !== "backup" && body.machine !== "backup-check") return { ok: false, error: "bad_input", message: `"${body.machine}" is not something the machine asks for.` }
    return { ok: true, result: body.machine === "backup" ? await hosting.backup("the command") : await hosting.checkBackup("the command") }
  }
  const approvals = loader.need<Approvals>("approvals")
  if (body.answer) {
    if (!approvals) return { ok: false, error: "no_such_tool", message: `Nothing here holds approvals: add base:approvals to ${brand.config}.` }
    return { ok: true, result: await approvals.answerOnMachine(String(body.answer.id), !!body.answer.yes) }
  }
  if (body.list) return { ok: true, tools: loader.tools(), waiting: approvals ? await approvals.waiting() : [] }
  const tool = String(body.tool ?? "")
  let person = DEV_OWNER
  if (loader.mode === "real" && ["agent.make_key", "agent.connections", "agent.revoke"].includes(tool)) {
    // A real key must belong to a real member. Only the private machine listener reaches this command.
    const people = loader.need<PeopleApi>("people")
    const owner = (await people?.admins())?.find((member) => member.role === "Owner")
    if (!owner) throw new Refusal("not_allowed", "Set up the owner on this server before managing script keys.")
    person = owner
  }
  return { ok: true, result: await loader.call(tool, body.input, person, { dryRun: !!body.dryRun }) }
}
