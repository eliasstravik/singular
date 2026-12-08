// Live: one WebSocket per open page, named channels a rule lets people join, who is there, and events the moment a
// tool sends them. Laravel broadcasting's shape (Phoenix Channels, Action Cable are the same): a plugin's
// channels/<name>.ts says who may join; ctx.live.send(...) in a tool sends; useChannel(...) in a page hears. A page
// never speaks on the line: it calls a tool, so every guard still holds. Between boxes the events go through
// Postgres (NOTIFY and LISTEN) and who is where sits in a table: nothing lives only in one box's memory but its own
// open sockets. The team's open screens hear "something changed" here too, instead of asking again and again.
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import type http from "node:http"
import path from "node:path"
import type { Duplex } from "node:stream"
import { type WebSocket, WebSocketServer } from "ws"
import { type ChannelDef, type Db, type Person, plugin, Refusal, type Via } from "../../src/index.ts"
import { baseOf, knownHost } from "../../src/page.ts"
import type { StorageApi } from "../storage/index.ts"
import { showsPlugin } from "../agent/scope.ts"

/** Per person, per box: open pages, channels on one page, and what one page may say a second. */
export const LIVE_LIMITS = { connections: 10, channels: 50, perSecond: 20, payload: 7000 }
/** The one Postgres channel all boxes hear. */
const PG_CHANNEL = "singular_live"
/** The team's own channel: "something changed in <plugin>", so open screens read again. */
export const CHANGES = "singular.changes"
/** A device's own channel, with its id after: the orders plugins send it. */
export const DEVICE_ORDERS = "clients.device"

type Who = { person: Person; via: Via; kind: "member" | "user" | "device" | "public"; scope?: { plugins?: string[]; limits?: { services?: string[] } } }
type Conn = { id: string; ws: WebSocket; who: Who; channels: Set<string>; said: number[]; alive: boolean }
type PeopleApi = { who: (req: http.IncomingMessage) => Promise<Person | undefined>; mayUse?: (person: Person, plugin: string) => Promise<boolean> }
const STRANGER: Person = { id: "outside", name: "Someone outside", role: "Guest" }

/** What Live offers the base's other code, as need("live"). */
export type LiveApi = {
  /** Take a request to /_live over to the line (the server's "upgrade"); anything else is not its. */
  upgrade: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => boolean
  /** Send an event on a channel by its full name, from the base's own code. */
  send: (channel: string, event: string, data?: unknown) => Promise<void>
  /** How many pages are open on this box (for Settings and the tests). */
  open: () => number
}

export default plugin({
  start(ctx) {
    const box = randomBytes(6).toString("hex")
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const storage = () => ctx.need<StorageApi>("storage")!
    const conns = new Map<string, Conn>()
    const byChannel = new Map<string, Set<Conn>>()
    const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 })

    // ---------- the line between boxes ----------
    let unlisten: (() => Promise<void>) | undefined
    const deliver = (ch: string, msg: unknown) => {
      const text = JSON.stringify(msg)
      for (const c of byChannel.get(ch) ?? []) if (c.ws.readyState === 1) c.ws.send(text)
    }
    const heard = async (payload: string) => {
      let m: { ch: string; ev?: string; d?: unknown; p?: true }
      try {
        m = JSON.parse(payload)
      } catch {
        return
      }
      if (!byChannel.has(m.ch)) return
      if (m.p) deliver(m.ch, { t: "presence", ch: m.ch, present: await presentOn(m.ch) })
      else deliver(m.ch, { t: "event", ch: m.ch, event: m.ev, data: m.d ?? null })
    }
    const send = async (ch: string, event: string, data?: unknown) => {
      const payload = JSON.stringify({ ch, ev: event, d: data ?? null })
      if (Buffer.byteLength(payload) > LIVE_LIMITS.payload)
        throw new Refusal("bad_input", `A live event carries at most ${LIVE_LIMITS.payload} bytes. Send what changed (an id), and let the page read the rest with a tool.`)
      await storage().notify(PG_CHANNEL, payload)
    }

    // ---------- presence ----------
    const presentOn = async (ch: string) =>
      (await db().query<{ who: any }>("select distinct on (who->>'id') who from presence where channel = $1 and seen_at > now() - interval '90 seconds' order by who->>'id', seen_at desc", [ch])).map((r) => r.who)

    // ---------- channels ----------
    const defs = new Map<string, { at: number; def: ChannelDef }>()
    const channelDef = async (pluginName: string, name: string): Promise<ChannelDef | undefined> => {
      const p = ctx.plugins().find((x) => x.name === pluginName && x.state === "running")
      if (!p?.dir || !/^[a-z][a-z0-9_-]*$/.test(name)) return undefined
      const file = ["ts", "js"].map((e) => path.join(p.dir, "channels", `${name}.${e}`)).find((f) => fs.existsSync(f))
      if (!file) return undefined
      const at = fs.statSync(file).mtimeMs
      const had = defs.get(file)
      if (had?.at === at) return had.def
      const def = ((await ctx.importFresh(file, p.dir)) as { default: ChannelDef }).default ?? {}
      defs.set(file, { at, def })
      return def
    }

    /** May this person join this channel? The channel's own rule, run as them (their own rows apply). */
    const mayJoin = async (who: Who, ch: string): Promise<{ ok: true; presence?: Record<string, unknown> } | { ok: false; why: string }> => {
      if (ch === CHANGES) return who.kind === "member" && who.person.id !== "outside" ? { ok: true } : { ok: false, why: "This channel is the team's." }
      // A station's own line: the orders plugins send it (ctx.devices.send). Only that device hears it.
      if (ch.startsWith(`${DEVICE_ORDERS}.`)) return who.kind === "device" && ch === `${DEVICE_ORDERS}.${who.person.id}` ? { ok: true } : { ok: false, why: "This channel is a device's own." }
      const m = /^([a-z][a-z0-9-]*)\.([a-z][a-z0-9_-]*)(?:\.([A-Za-z0-9_:-]{1,100}))?$/.exec(ch)
      if (!m) return { ok: false, why: `"${ch}" is not a channel's name: <plugin>.<channel>, or <plugin>.<channel>.<id>.` }
      const def = await channelDef(m[1]!, m[2]!)
      if (!def) return { ok: false, why: `There is no channel "${m[1]}.${m[2]}": a plugin names one in its channels/ folder.` }
      const who_ = def.who ?? ["members"]
      // A client's sign-in reaches only its plugins: its line hears only theirs.
      if (who.scope && !showsPlugin(who.scope, m[1]!)) return { ok: false, why: "This app does not reach that." }
      const allowed = who.kind === "member" ? who_.includes("members") : who.kind === "user" ? who_.includes("users") || who_.includes("public") : who.kind === "device" ? who_.includes("devices") : who_.includes("public")
      if (!allowed) return { ok: false, why: who.kind === "public" ? "Sign in to hear this." : "This channel is not open to you." }
      if ((await ctx.need<{ isOff?: (n: string) => Promise<boolean> }>("plugins")?.isOff?.(m[1]!))) return { ok: false, why: "This is not available." }
      // A member hears only a plugin shared with them, as its tools answer only them (Share).
      if (who.kind === "member" && !((await ctx.need<PeopleApi>("people")?.mayUse?.(who.person, m[1]!)) ?? true)) return { ok: false, why: "This channel is not open to you." }
      try {
        const tc = ctx.toolCtx(m[1]!, who.person, { via: who.via })
        if (def.join && !(await def.join(m[3] !== undefined ? { id: m[3] } : {}, tc))) return { ok: false, why: "This channel is not open to you." }
        const presence = def.presence ? await def.presence(tc) : undefined
        return { ok: true, ...(presence ? { presence: { ...presence, id: who.person.id } } : {}) }
      } catch (e: any) {
        return { ok: false, why: String(e?.message ?? "This channel is not open to you.").slice(0, 200) }
      }
    }

    const join = async (c: Conn, ch: string, ref: unknown) => {
      if (c.channels.has(ch)) return c.ws.send(JSON.stringify({ t: "joined", ch, ref }))
      if (c.channels.size >= LIVE_LIMITS.channels) return c.ws.send(JSON.stringify({ t: "refused", ch, ref, message: `At most ${LIVE_LIMITS.channels} channels on one page.` }))
      const r = await mayJoin(c.who, ch)
      if (!r.ok) return c.ws.send(JSON.stringify({ t: "refused", ch, ref, message: r.why }))
      if (c.ws.readyState !== 1) return
      c.channels.add(ch)
      let set = byChannel.get(ch)
      if (!set) byChannel.set(ch, (set = new Set()))
      set.add(c)
      if (r.presence) {
        await db().query("insert into presence (conn, channel, box, who) values ($1, $2, $3, $4::jsonb) on conflict (conn, channel) do update set who = excluded.who, seen_at = now()", [c.id, ch, box, JSON.stringify(r.presence)])
        await storage().notify(PG_CHANNEL, JSON.stringify({ ch, p: true }))
      }
      c.ws.send(JSON.stringify({ t: "joined", ch, ref, ...(r.presence ? { present: await presentOn(ch) } : {}) }))
    }
    const leave = async (c: Conn, ch: string) => {
      if (!c.channels.delete(ch)) return
      const set = byChannel.get(ch)
      set?.delete(c)
      if (set && !set.size) byChannel.delete(ch)
      const gone = await db().query("delete from presence where conn = $1 and channel = $2 returning conn", [c.id, ch]).catch(() => [])
      if (gone.length) await storage().notify(PG_CHANNEL, JSON.stringify({ ch, p: true })).catch(() => {})
    }
    const drop = async (c: Conn) => {
      conns.delete(c.id)
      for (const ch of [...c.channels]) await leave(c, ch).catch(() => {})
    }

    // ---------- who is on the line ----------
    const whoOf = async (req: http.IncomingMessage): Promise<Who> => {
      const site = ctx.need<{ onSite: (r: http.IncomingMessage) => boolean }>("site")
      // On the Site's own name only users and strangers; on the team's address a member first.
      if (!site?.onSite(req)) {
        const m = await ctx.need<PeopleApi>("people")?.who(req)
        if (m && m.id !== "outside") return { person: m, via: "person", kind: "member" }
      }
      const u = await ctx.need<PeopleApi>("users")?.who(req)
      if (u) return { person: u, via: "person", kind: "user" }
      return { person: STRANGER, via: "public", kind: "public" }
    }

    /** The line opened with a client's token: who it is for, and what its client reaches. */
    const byToken = async (req: http.IncomingMessage): Promise<Who | undefined> => {
      const at = `${baseOf(req, ctx.address(), ctx.mode)}/_live`
      const w = await ctx.need<{ who: (r: http.IncomingMessage, at?: string) => Promise<any> }>("connection")?.who(req, at).catch(() => undefined)
      if (!w) return undefined
      const kind = (w.person.kind ?? "member") as "member" | "user" | "device"
      return { person: w.person, via: "person", kind, ...(w.scope?.plugins || w.scope?.limits?.services ? { scope: { ...(w.scope.plugins ? { plugins: w.scope.plugins } : {}), ...(w.scope.limits?.services ? { limits: { services: w.scope.limits.services } } : {}) } } : {}) }
    }
    const upgrade = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url ?? "/", "http://x")
      if (url.pathname !== "/_live") return false
      const refuse = (code: number, why: string) => {
        socket.write(`HTTP/1.1 ${code} ${why}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${why}\n`)
        socket.destroy()
        return true
      }
      if (!knownHost(req, ctx.address())) return refuse(421, "Not this address")
      // An app or a station opens the line with its own token (no cookie is read then): it is that client's sign-in.
      // A web view cannot set a header on a WebSocket, so it may send the token as a subprotocol instead
      // ("singular", "singular.token.<token>"), as Kubernetes does; a device's token needs its proof, so a header.
      const offered = String(req.headers["sec-websocket-protocol"] ?? "")
        .split(",")
        .map((x) => x.trim())
      const inProtocol = offered.find((x) => x.startsWith("singular.token."))
      if (inProtocol && !req.headers.authorization) req.headers.authorization = `Bearer ${inProtocol.slice(15)}`
      const token = /^(Bearer|DPoP)\s/i.test(String(req.headers.authorization ?? ""))
      // Only from this Singular's own pages: a page elsewhere cannot open the line with the visitor's cookie.
      const origin = String(req.headers.origin ?? "")
      if (!token)
        try {
          if (!origin || new URL(origin).host !== String(req.headers.host ?? "")) return refuse(403, "Not from this page")
        } catch {
          return refuse(403, "Not from this page")
        }
      void (async () => {
        const who = token ? await byToken(req) : await whoOf(req).catch(() => undefined)
        if (token && !who) return refuse(401, "Sign in first")
        if (!who) return refuse(500, "It did not answer")
        const mine = [...conns.values()].filter((c) => c.who.person.id === who.person.id && who.person.id !== "outside").length
        if (mine >= LIVE_LIMITS.connections) return refuse(429, "Too many open pages")
        wss.handleUpgrade(req, socket, head, (ws) => {
          const c: Conn = { id: randomBytes(12).toString("base64url"), ws, who, channels: new Set(), said: [], alive: true }
          conns.set(c.id, c)
          ws.on("pong", () => (c.alive = true))
          ws.on("close", () => void drop(c))
          ws.on("error", () => void drop(c))
          ws.on("message", (raw) => {
            const now = Date.now()
            c.said = c.said.filter((t) => now - t < 1000)
            c.said.push(now)
            if (c.said.length > LIVE_LIMITS.perSecond) return ws.close(1008, "Too many messages")
            let m: { t?: string; ch?: unknown; ref?: unknown }
            try {
              m = JSON.parse(String(raw))
            } catch {
              return ws.close(1003, "Send JSON")
            }
            const ch = typeof m.ch === "string" ? m.ch.slice(0, 200) : ""
            if (m.t === "join" && ch) void join(c, ch, m.ref).catch(() => {})
            else if (m.t === "leave" && ch) void leave(c, ch).catch(() => {})
            else if (m.t === "ping") ws.send(JSON.stringify({ t: "pong" }))
          })
          ws.send(JSON.stringify({ t: "hello", who: { kind: who.kind, ...(who.kind !== "public" ? { id: who.person.id, name: who.person.name } : {}) } }))
        })
      })()
      return true
    }

    // ---------- ctx.live in tools ----------
    ctx.give("live", (p) => ({
      send: (channel: string, event: string, data?: unknown) => {
        if (typeof channel !== "string" || !/^[a-z][a-z0-9_-]*(\.[A-Za-z0-9_:-]{1,100})?$/.test(channel)) throw new Refusal("bad_input", `"${channel}" is not a channel of ${p.name}: name one of its channels/ files, then an id ("table.7").`)
        if (typeof event !== "string" || !/^[a-z][a-zA-Z0-9_.-]{0,60}$/.test(event)) throw new Refusal("bad_input", `"${event}" is not an event's name: a short word like "moved".`)
        return send(`${p.name}.${channel}`, event, data)
      },
    }))

    // The team's screens hear "something changed" after every change, instead of asking again and again.
    ctx.after(async (call, outcome) => {
      if (!outcome.ok || call.does === "View") return
      await send(CHANGES, "changed", { plugin: call.plugin.name }).catch(() => {})
    })

    // ---------- keeping it tidy ----------
    let beat: NodeJS.Timeout | undefined
    ctx.onStarted(async () => {
      unlisten = await storage().listen(PG_CHANNEL, (p) => void heard(p).catch(() => {}))
      beat = setInterval(() => {
        for (const c of conns.values()) {
          if (!c.alive) {
            c.ws.terminate()
            continue
          }
          c.alive = false
          c.ws.ping()
        }
        const ids = [...conns.keys()]
        void db().query("update presence set seen_at = now() where box = $1 and conn = any($2::text[])", [box, ids]).catch(() => {})
        void db().query("delete from presence where seen_at < now() - interval '90 seconds'").catch(() => {})
      }, 30_000)
      beat.unref()
    })
    stopLive = async () => {
      if (beat) clearInterval(beat)
      for (const c of conns.values()) c.ws.terminate()
      conns.clear()
      byChannel.clear()
      await db().query("delete from presence where box = $1", [box]).catch(() => {})
      await unlisten?.().catch(() => {})
      wss.close()
    }

    ctx.provide("live", { upgrade, send, open: () => conns.size } satisfies LiveApi)
  },
  async stop() {
    await stopLive?.()
    stopLive = undefined
  },
})

let stopLive: (() => Promise<void>) | undefined
