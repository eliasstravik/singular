// The HTTP door: one call per tool, for apps, stations and other systems, through the same guards as a click in the
// web app (Share, the role, the input's schema, the row rules) and the client's reach on top.
//
//   POST /api/v1/tools/<plugin>/<tool>   Authorization: Bearer <token or key>   → { result }
//   GET  /api/v1/openapi.json            what this caller may reach, as OpenAPI 3.1
//   GET  /api/v1/approvals/<id>          how a call that waited for a yes went
//
// Plain conventions, nothing of our own: errors are problem details (RFC 9457), an Idempotency-Key answers its first
// result again and runs nothing, RateLimit headers say what is left. Other websites call it only from the origins a
// client lists. It is no fourth agent tool: agents keep search, execute and show.
import { createHash } from "node:crypto"
import fs from "node:fs"
import type http from "node:http"
import { brand } from "../../src/brand.ts"
import type { ClientFile } from "../../src/clients.ts"
import { type Person, type PluginCtx, Refusal, type ToolInfo } from "../../src/index.ts"
import { logActor } from "../../src/logline.ts"
import { readManifest } from "../../src/manifest.ts"
import { baseOf } from "../../src/page.ts"
import { type ConnectionApi, shortTitle, type Who } from "../agent/index.ts"
import { refused } from "../agent/scope.ts"
import type { ApprovalsApi } from "../approvals/index.ts"
import { describe } from "./describe.ts"

const ASKS = ["Send", "Spend", "Delete"]
/** The base's tools a client itself uses, whatever it reaches. */
const PLUMBING = ["clients.answer", "clients.orders"]
/** Calls one caller may make a minute across all copies. */
export const API_LIMITS = { perMinute: 600, body: 1024 * 1024 }

const STATUS: Record<string, number> = { no_such_tool: 404, bad_input: 400, not_running: 503, failed: 500, not_shared: 403, not_allowed: 403, needs_sign_in: 401, declined: 403, failed_check: 422, too_long: 413, too_big: 413, too_many: 429, needs_answer: 409 }

function problem(res: http.ServerResponse, status: number, title: string, detail: string, code?: string, headers: Record<string, string> = {}, more: Record<string, unknown> = {}) {
  res.writeHead(status, { "content-type": "application/problem+json", "cache-control": "no-store", ...headers })
  res.end(JSON.stringify({ type: "about:blank", title, status, detail, ...(code ? { code } : {}), ...more }))
  return true
}

function json(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": status >= 400 ? "application/problem+json" : "application/json", "cache-control": "no-store", ...headers })
  res.end(JSON.stringify(body))
  return true
}

async function body(req: http.IncomingMessage, limit: number): Promise<{ input: unknown; hash: string }> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req.iterator({ destroyOnReturn: false })) {
    size += (c as Buffer).length
    if (size > limit) {
      req.resume()
      throw new Refusal("too_big", `The body is larger than ${limit} bytes.`)
    }
    chunks.push(c as Buffer)
  }
  const text = Buffer.concat(chunks).toString("utf8").trim()
  try {
    return { input: text ? JSON.parse(text) : undefined, hash: createHash("sha256").update(text).digest("hex") }
  } catch {
    throw new Refusal("bad_input", "The body must be JSON: the tool's input.")
  }
}

export function httpDoor(
  ctx: PluginCtx,
  o: { byName: (n: string) => ClientFile | undefined; all: () => ClientFile[]; conn: () => ConnectionApi | undefined; approvals: () => ApprovalsApi | undefined; title: () => string },
) {
  const db = () => ctx.from<any>("db")
  /** The calls left this minute for a caller, and when it starts again. */
  const limit = async (caller: string) => {
    const row = await db().one(`insert into http_rate (caller, hits, ends_at) values ($1, 1, now() + interval '1 minute')
      on conflict (caller) do update set
        hits = case when http_rate.ends_at <= now() then 1 else least(http_rate.hits + 1, $2) end,
        ends_at = case when http_rate.ends_at <= now() then excluded.ends_at else http_rate.ends_at end
      returning hits, greatest(1, ceil(extract(epoch from (ends_at - now()))))::integer as reset`, [caller, API_LIMITS.perMinute + 1])
    if (Math.random() < 0.01) await db().query("delete from http_rate where ends_at <= now()")
    const left = API_LIMITS.perMinute - row.hits
    const reset = row.reset as number
    return { left, reset, headers: { "ratelimit-policy": `"minute";q=${API_LIMITS.perMinute};w=60`, ratelimit: `"minute";r=${Math.max(0, left)};t=${reset}` } }
  }

  /** May this caller use this tool at all (before its input is looked at)? */
  const reachable = async (w: Who, t: ToolInfo): Promise<boolean> => {
    // A client's own plumbing (a station's answers and orders): not limited by its reach.
    if (PLUMBING.includes(t.name)) return w.person.kind === "device"
    if (refused(w.scope, t.name, t.does)) return false
    const p = ctx.plugins().find((x) => x.name === t.plugin)
    if (!p || p.state !== "running") return false
    const kind = w.person.kind ?? "member"
    let places: any = {}
    try {
      places = readManifest(p.dir, { base: p.from === "base" }).places ?? {}
    } catch {}
    const short = t.name.slice(t.plugin.length + 1)
    if (kind === "device") return (places.devices?.tools ?? []).includes(short)
    if (kind === "user") return [...(places.users?.tools ?? []), ...(places.public?.tools ?? [])].includes(short)
    if (p.from === "base") return true
    return (await ctx.need<{ mayUse: (x: Person, n: string) => Promise<boolean> }>("people")?.mayUse(w.person, t.plugin)) ?? true
  }

  ctx.route("/api/v1", async (req, res, url) => {
    if (url.pathname !== "/api/v1" && !url.pathname.startsWith("/api/v1/")) return false
    // Other websites: only from an origin the caller's client lists. No cookie is ever read here.
    const origin = req.headers.origin ? String(req.headers.origin) : undefined
    const listed = (w?: Who) => {
      if (!origin) return true
      const c = w?.client ? o.byName(w.client) : undefined
      return !!c?.origins?.includes(origin)
    }
    const cors = (w?: Who): Record<string, string> => (origin && listed(w) ? { "access-control-allow-origin": origin, vary: "origin", "access-control-expose-headers": "ratelimit, ratelimit-policy, www-authenticate, location" } : {})
    if (req.method === "OPTIONS") {
      // The preflight carries no token: say yes only to an origin some client lists.
      const some = origin ? o.all().some((c) => c.origins?.includes(origin)) : false
      if (!some) return problem(res, 403, "Not from this website", "This address answers other websites only from the origins a client lists.", "not_allowed")
      res.writeHead(204, { "access-control-allow-origin": origin!, vary: "origin", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "authorization, content-type, idempotency-key, dpop", "access-control-max-age": "600" })
      res.end()
      return true
    }
    const at = `${baseOf(req, ctx.address(), ctx.mode)}${url.pathname}`
    const w = await o.conn()?.who(req, at)
    if (!w) return problem(res, 401, "Sign in first", "Send a token from signing in through a client, or a key, as Authorization: Bearer <token>.", "needs_sign_in", { "www-authenticate": 'Bearer realm="singular"', ...cors() })
    logActor(w.person.id)
    if (!listed(w)) return problem(res, 403, "Not from this website", `This client does not list ${origin} in its "origins".`, "not_allowed")
    const head = cors(w)
    const caller = `${w.person.id}|${w.client ?? w.scope.id ?? ""}`
    const rate = await limit(caller)
    Object.assign(head, rate.headers)
    if (rate.left < 0) return problem(res, 429, "Too many calls", `At most ${API_LIMITS.perMinute} calls a minute. Try again in ${rate.reset} seconds.`, "too_many", { ...head, "retry-after": String(rate.reset) })

    if (req.method === "GET" && url.pathname === "/api/v1/openapi.json") {
      const tools: ToolInfo[] = []
      for (const t of ctx.tools(w.person)) if (await reachable(w, t)) tools.push(t)
      return json(res, 200, describe({ title: o.title(), version: version(), address: baseOf(req, ctx.address(), ctx.mode), tools, approvals: !!o.approvals() }), head)
    }
    const ap = /^\/api\/v1\/approvals\/([A-Za-z0-9_-]{4,80})$/.exec(url.pathname)
    if (req.method === "GET" && ap) {
      const a = await o.approvals()?.get(ap[1]!, w.person)
      if (!a) return problem(res, 404, "No such approval", `There is no approval "${ap[1]}" of yours.`, "bad_input", head)
      return json(res, 200, a, head)
    }
    const m = /^\/api\/v1\/tools\/([a-z][a-z0-9-]*)\/([a-z][a-z0-9_-]*)$/.exec(url.pathname)
    if (!m) return problem(res, 404, "Not here", "The HTTP door has POST /api/v1/tools/<plugin>/<tool>, GET /api/v1/openapi.json and GET /api/v1/approvals/<id>.", "no_such_tool", head)
    if (req.method !== "POST") return problem(res, 405, "Use POST", "A tool is called with POST and its input as the JSON body.", "bad_input", { ...head, allow: "POST" })
    const name = `${m[1]}.${m[2]}`
    const key = req.headers["idempotency-key"]
    if (key !== undefined && (typeof key !== "string" || !key.trim() || key.length > 200)) return problem(res, 400, "Invalid idempotency key", "Use a key between 1 and 200 characters.", "bad_input", head)
    let claimed = false
    const answer = async (status: number, b: unknown) => {
      if (claimed) await db().query("update remembered set status = $3, body = $4::jsonb, made_at = now() where caller = $1 and key = $2 and status = 0", [caller, key, status, JSON.stringify(b)])
      return json(res, status, b, head)
    }
    try {
      const t = ctx.tools(w.person).find((x) => x.name === name)
      if (!t || !(await reachable(w, t))) {
        const denial = t && !PLUMBING.includes(t.name) && refused(w.scope, t.name, t.does)
        if (denial) throw denial
        if (t && (w.person.kind === "device" || w.person.kind === "user")) throw new Refusal("not_shared", `${name} is not open to ${w.person.kind === "device" ? "devices" : "users"}.`)
        throw new Refusal(t ? "not_shared" : "no_such_tool", t ? `${name} is not shared with you.` : `There is no tool ${name}.`)
      }
      const { input, hash } = await body(req, API_LIMITS.body)
      if (key) {
        const row = await db().one(`insert into remembered (caller, key, tool, input_hash, status)
          values ($1, $2, $3, $4, 0)
          on conflict (caller, key) do update set tool = excluded.tool, input_hash = excluded.input_hash, status = 0, body = null, made_at = now()
          where remembered.status <> 0 and remembered.made_at <= now() - interval '24 hours'
          returning key`, [caller, key, name, hash])
        if (!row) {
          const was = await db().one("select tool, input_hash, status, body from remembered where caller = $1 and key = $2", [caller, key])
          if (was?.tool !== name || was.input_hash !== hash) return problem(res, 409, "Key already used", "This key belongs to a different tool or input.", "idempotency_conflict", head)
          if (was.status === 0) return problem(res, 409, "Call already started", "This key already started a call. Retry with this same key to check for its answer.", "idempotency_pending", head)
          if (was.status === 202) res.setHeader("location", `/api/v1/approvals/${was.body.id}`)
          return json(res, was.status, was.body, { ...head, "idempotent-replayed": "true" })
        }
        claimed = true
      }
      const c = w.client ? o.byName(w.client) : undefined
      // A send, spend or delete from a program (a system, a connector, a script's key) waits for a person's yes,
      // unless the client lists it as unattended and the owner said yes to that. A person's own tap in an app runs.
      const asking = t.asks ? await ctx.asking(name, input, w.person) : undefined
      if (w.via === "agent" && (ASKS.includes(t.does) || asking) && (c?.kind === "connector" || !c?.unattended?.includes(name))) {
        await ctx.call(name, input, w.person, { dryRun: true, via: "agent" })
        const approvals = o.approvals()
        if (!approvals) throw new Refusal("declined", `${name} ${t.does.toLowerCase()}s, so a person says yes first, and nothing here can ask them: base:approvals is not in ${brand.config}.`)
        const id = await approvals.ask({ tool: name, input: asking?.input ?? input ?? {}, person: w.person, answeredBy: "self", via: "agent", kind: asking?.kind ?? (ASKS.includes(t.does) ? t.does : "Change"), title: asking?.title ?? shortTitle(t.about), about: asking?.about ?? `${c?.title ?? "A program"} asks: ${t.about.replace(/\.$/, "")} (${name})`, ...(asking?.spend !== undefined ? { spend: asking.spend } : {}) })
        // Inside the person's standing yes for this tool: it ran at once.
        const ran = await approvals.get(id, w.person)
        if (ran && ran.state !== "waiting") {
          const o = ran.outcome as any
          if (ran.state === "done" && o?.ok) return answer(200, { result: o.result ?? null, approval: id })
          throw new Refusal(o?.error ?? "failed", String(o?.message ?? "It did not run."), o?.detail)
        }
        res.setHeader("location", `/api/v1/approvals/${id}`)
        return answer(202, { waitingForApproval: true, id, message: `A person says yes first: ${name} ${t.does.toLowerCase()}s. It runs once they do; GET /api/v1/approvals/${id} says how it went.` })
      }
      const result = await ctx.call(name, input, w.person, { via: w.via === "agent" ? "agent" : "person" })
      return answer(200, { result: result ?? null })
    } catch (e: any) {
      if (!(e instanceof Refusal)) {
        ctx.log("The client HTTP request failed", "error", { tool: name, actor: w.person.id, error: e?.name })
        return problem(res, 500, "It failed", "Something went wrong running it. It is in the logs.", "failed", head)
      }
      const status = STATUS[e.code] ?? 400
      const b = { type: "about:blank", title: titleOf(e.code), status, detail: String(e.message), code: e.code, ...(e.detail !== undefined ? { detail_data: e.detail } : {}) }
      return answer(status, b)
    }
  })
}

const titleOf = (code: string) =>
  ({ no_such_tool: "No such tool", bad_input: "Not the right input", not_running: "Not running", failed: "It failed", not_shared: "Not shared with you", not_allowed: "Not allowed", needs_sign_in: "Sign in first", declined: "Declined", failed_check: "A check failed", too_long: "Too long", too_big: "Too big", too_many: "Too many", needs_answer: "It asks something first" })[code] ?? "Refused"

let v: string | undefined
function version() {
  if (v) return v
  try {
    v = JSON.parse(fs.readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version as string
  } catch {
    v = "0"
  }
  return v
}
