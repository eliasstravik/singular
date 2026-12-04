// The web server's router: Hono, a standard small server library, on Node's own server (through @hono/node-server).
// Plugin pages still answer on Node's request and response (their handlers take (req, res, url)): Hono picks which
// handler runs, in what order, and what happens when none does. Nothing here reads a request's body: a handler
// reads it from Node's request itself, so it is never read twice.
import { randomBytes } from "node:crypto"
import type http from "node:http"
import { Hono, type Context, type Next } from "hono"
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response"
import type { Handler } from "./types.ts"
import { type Log, logPath } from "./logline.ts"
import { alertOut } from "./alert.ts"
import { BodyTooLarge } from "./page.ts"

/** What every handler gets: Node's own request and response, and whether one of them answered. */
export type Env = { Bindings: { incoming: http.IncomingMessage; outgoing: http.ServerResponse; answered?: boolean } }

/** A Hono app that matches on the address's path as written (not decoded), as Node's URL gives it. */
export function newApp(): Hono<Env> {
  return new Hono<Env>({ getPath: (r) => new URL(r.url).pathname })
}

/** The answer that tells Hono the handler wrote to Node's response itself. */
export const SENT = RESPONSE_ALREADY_SENT

/** A JSON answer, exactly as Singular has always sent it. */
export function json(c: Context<Env>, status: number, body: unknown, headers: Record<string, string> = {}) {
  return c.body(JSON.stringify(body), status as any, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers })
}

/**
 * Whether an error means the database is away for a moment (restarting, a network blink, full): the request is
 * answered 503 with Retry-After, and the pool connects again by itself on the next one.
 */
export function databaseAway(e: any): boolean {
  for (let depth = 0; e && depth < 8; depth++, e = e.cause) {
    const code = String(e.code ?? "")
    if (["EAI_AGAIN", "ENOTFOUND", "ENETUNREACH", "EHOSTUNREACH", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "57P01", "57P02", "57P03", "53300"].includes(code) || /^08[0-9A-Z]{3}$/.test(code)) return true
    if (/Connection terminated|connection timeout|timeout exceeded when trying to connect|Client has encountered a connection error|the database system is (starting|shutting) up/i.test(String(e.message ?? ""))) return true
  }
  return false
}

/** A request's id: the one the web proxy gave it (x-request-id), else a new one. It is in every log line about it. */
export function requestId(req: http.IncomingMessage): string {
  const given = req.headers["x-request-id"]
  if (typeof given === "string" && /^[\w.:-]{1,64}$/.test(given)) return given
  const id = randomBytes(8).toString("hex")
  req.headers["x-request-id"] = id
  return id
}

/** Whether a path falls under a plugin's address: the address itself, or anything below it. */
export function under(prefix: string, path: string): boolean {
  return prefix === "/" || path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : prefix + "/")
}

export type Route = { owner: string; value: { prefix: string; handler: Handler } }

/**
 * The plugins' routes as a Hono app: the longest address first (two of the same length in the order they came), a
 * handler that answers false lets the next one try, one that throws gets a plain 500 page and a line in the log.
 */
export function pluginRouter(routes: Route[], log: Log): Hono<Env> {
  const app = newApp()
  const sorted = [...routes].sort((a, b) => b.value.prefix.length - a.value.prefix.length)
  for (const r of sorted) {
    const prefix = r.value.prefix
    const h = async (c: Context<Env>, next: Next) => {
      const { incoming: req, outgoing: res } = c.env
      const url = new URL(req.url ?? "/", "http://localhost")
      // Hono's pattern is wider than the address in two small cases (the address with a "/" on its end, and a name
      // with Hono's own signs in it): this keeps exactly the address and what is below it.
      if (!under(prefix, url.pathname)) return next()
      try {
        if (await r.value.handler(req, res, url)) {
          c.env.answered = true
          return SENT
        }
      } catch (e: any) {
        const id = requestId(req)
        if (e instanceof BodyTooLarge) {
          if (!res.headersSent) {
            res.writeHead(413, { "content-type": "text/plain; charset=utf-8" })
            res.end(e.message)
          }
        } else if (databaseAway(e)) {
          log("The database is temporarily unavailable", "warn", { plugin: r.owner, requestId: id, path: logPath(url.pathname), method: req.method })
          if (!res.headersSent) {
            res.writeHead(503, { "content-type": "text/plain; charset=utf-8", "retry-after": "5" })
            res.end(`The database is away for a moment. Try again in a few seconds. (request ${id})`)
          }
        } else {
          log("The request failed", "error", { plugin: r.owner, requestId: id, path: logPath(url.pathname), method: req.method, error: e?.name })
          void alertOut({ title: `${req.method} ${logPath(url.pathname)} failed`, detail: String(e?.message ?? e), source: r.owner, requestId: id })
          if (!res.headersSent) {
            res.writeHead(500, { "content-type": "text/plain; charset=utf-8" })
            res.end(`Something went wrong here. It is written down on the computer that runs it, as request ${id}.`)
          }
        }
        c.env.answered = true
        return SENT
      }
      if (res.headersSent) {
        c.env.answered = true
        return SENT
      }
      return next()
    }
    if (prefix === "/" || /[:*{}()?+]/.test(prefix)) app.all("*", h)
    else app.all(`${prefix.replace(/\/$/, "")}/*`, h)
  }
  app.notFound(() => new Response(null, { status: 404 }))
  return app
}

/** Run a request through a router of Node handlers: true when one of them answered. Only its method and path go in. */
export async function dispatch(app: Hono<Env>, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  let request: Request
  try {
    request = new Request(new URL(req.url ?? "/", "http://localhost"), { method: req.method ?? "GET" })
  } catch {
    // A method the web's Request cannot carry (TRACE): no plugin answers it.
    return false
  }
  const env: Env["Bindings"] = { incoming: req, outgoing: res }
  await app.fetch(request, env)
  return !!env.answered
}
