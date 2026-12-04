import { serverText } from "../../src/i18n.ts"
// Clients: everything that uses this Singular from outside. Each is one file, clients/<name>/client.json (a desktop
// app, a phone app, a station, a connector, an agent plugin, a widget, another system), that reaches the real one only
// as a merged pull request, and then waits for the owner's yes on Approvals (again on any change to who signs in, what
// it reaches, its powers or where its sign-in comes back to). Every client is the same four things: who (a member, a
// user, a device, or nobody), reach (a ceiling over that person's own rights), sign-in (the system's browser, a code
// shown on the device, or a key: all from the sign-in engine Members runs) and how its calls travel (the HTTP door here,
// or the agent connection for a connector; news over Live). A station is a device: its own actor, with a name and a
// place, paired on /pair by the owner or an admin.
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import type http from "node:http"
import path from "node:path"
import { brand } from "../../src/brand.ts"
import { clientDirs, type ClientFile, guardHash, powerWords, reachWords, readClients, signsInBy } from "../../src/clients.ts"
import { readConfig } from "../../src/config.ts"
import { type Db, type Person, plugin, type PluginInfo, Refusal } from "../../src/index.ts"
import { readManifest } from "../../src/manifest.ts"
import { baseOf, ipOf, type PageState, type PagesApi, readBody, redirect, sameOrigin, sendJson, sendState } from "../../src/page.ts"
import type { ClientsApi, ConnectionApi, } from "../agent/index.ts"
import type { Scope } from "../agent/scope.ts"
import type { ActivityApi } from "../activity/index.ts"
import type { ApprovalsApi } from "../approvals/index.ts"
import type { LiveApi } from "../live/index.ts"
import type { AgentSignInApi, PeopleApi } from "../members/index.ts"
import { clientTypes } from "../../src/client-types.ts"
import { httpDoor } from "./api.ts"
import { releasesPart } from "./releases.ts"

/** A device's own channel on Live, with its id after: the orders plugins send it. */
const ORDERS = "clients.device"
/** How long an order may wait for its device, at most. */
const MOST_MS = 10 * 60_000
/** Wrong codes one address may type on /pair in ten minutes. */
const PAIR_TRIES = 10

type Row = { name: string; kind: string; title: string; hash: string; approved_hash: string | null; approved_by: string | null; approved_at: Date | null; asking: string | null; asked_hash: string | null }
type DeviceRow = { id: string; client: string; name: string; place: string | null; paired_by: string; made_at: Date; seen_at: Date | null; push: any }

const KIND_WORDS: Record<string, string> = { desktop: "desktop app", phone: "phone app", station: "station", connector: "connector", system: "system", tv: "TV app", extension: "browser extension", other: "client" }
export const kindWord = (k: string) => KIND_WORDS[k] ?? "client"

/** "10 seconds", "2 minutes", or milliseconds. */
export function within(x: unknown, fallback = 30_000): number {
  if (x === undefined) return fallback
  if (typeof x === "number" && x > 0) return Math.min(x, MOST_MS)
  const m = /^(\d+)\s*(ms|milliseconds?|s|seconds?|m|minutes?)$/i.exec(String(x).trim())
  if (!m) throw new Refusal("bad_input", serverText("server.clients.withinIsATimeLikeSeconds", { x }))
  const n = Number(m[1])
  const unit = m[2]!.toLowerCase()
  return Math.min(unit.startsWith("ms") || unit.startsWith("milli") ? n : unit.startsWith("s") ? n * 1000 : n * 60_000, MOST_MS)
}

let timer: ReturnType<typeof setInterval> | undefined

/**
 * The singular command from another computer (singular login <address>, then call --at): part of the base, like the
 * web app, so no file and no owner's yes. Each person says yes to it on /pair with a code; it acts as them, as an
 * agent does (a send, spend or delete waits for their yes, admin tools never), and ends with key revoke or logout.
 */
export const COMMAND_LINE: ClientFile = { name: "command-line", title: serverText("server.clients.theCommand", { command: brand.command }), kind: "other", for: "members" }

export default plugin({
  start(ctx) {
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const people = () => ctx.need<PeopleApi>("people")
    const signIns = () => ctx.need<AgentSignInApi>("agent-sign-in")
    const approvals = () => ctx.need<ApprovalsApi>("approvals")
    const live = () => ctx.need<LiveApi>("live")
    const pages = () => ctx.need<PagesApi>("pages")
    const title = () => {
      try {
        return readConfig(ctx.root).name
      } catch {
        return brand.name
      }
    }
    const admin = (p: Person) => p.role === "Owner" || p.role === "Admin"

    // ---------- the files ----------
    let read: { sig: string; clients: ClientFile[]; problems: { name: string; problem: string }[] } | undefined
    const signature = () =>
      clientDirs(ctx.root)
        .map((n) => {
          try {
            return `${n}:${fs.statSync(path.join(ctx.root, "clients", n, "client.json")).mtimeMs}`
          } catch {
            return n
          }
        })
        .join("|")
    /** The clients in the repo, read again only when a file changed. */
    const files = () => {
      const sig = signature()
      if (read?.sig !== sig) read = { sig, ...readClients(ctx.root) }
      return read
    }
    const byName = (name: string) => (name === COMMAND_LINE.name ? COMMAND_LINE : files().clients.find((c) => c.name === name))

    // ---------- the owner's yes, and the sign-in engine kept in step ----------
    let synced: string | undefined
    let syncing: Promise<void> | undefined
    /** Bring the database and the engine in step with the files: new or changed clients wait for the owner's yes. */
    const sync = () =>
      (syncing ??= (async () => {
        const f = files()
        if (synced === f.sig) return
        const s = signIns()
        if (s) await s.clients.register({ name: COMMAND_LINE.name, title: COMMAND_LINE.title, returns: [], browser: false, code: true, dpop: false })
        const rows = new Map((await db().query<Row>("select * from clients")).map((r) => [r.name, r]))
        let allAsked = true
        for (const c of f.clients) {
          const hash = guardHash(c)
          const had = rows.get(c.name)
          await db().query("insert into clients (name, kind, title, hash) values ($1, $2, $3, $4) on conflict (name) do update set kind = excluded.kind, title = excluded.title, hash = excluded.hash, seen_at = now()", [c.name, c.kind, c.title, hash])
          const by = signsInBy(c)
          if (s && (by === "browser" || by === "code"))
            await s.clients.register({ name: c.name, title: c.title, returns: c.returns ?? [], browser: by === "browser", code: by === "code" || c.kind === "tv", dpop: c.for === "device" })
          if (had?.approved_hash !== hash && had?.asked_hash !== hash && !(await ask(c, hash, had))) allAsked = false
        }
        // A client whose folder went: nobody signs in through it any more, and its devices go.
        for (const [name, r] of rows) {
          if (f.clients.some((c) => c.name === name) || f.problems.some((p) => p.name === name)) continue
          if (r.asking) await approvals()?.withdraw(r.asking).catch(() => {})
          await s?.clients.unregister(name)
          await s?.clients.endReference(`client:${name}`)
          await s?.clients.endReference(`connector:${name}`)
          for (const d of await db().query<{ id: string }>("delete from devices where client = $1 returning id", [name])) await s?.clients.endReference(`device:${d.id}`)
          await db().query("delete from clients where name = $1", [name])
        }
        // The first start can see client files before anyone has set up the owner.
        if (allAsked) synced = f.sig
      })().finally(() => (syncing = undefined)))
    const owner = async () => (await people()?.admins())?.find((a) => a.role === "Owner")
    const ask = async (c: ClientFile, hash: string, had?: Row) => {
      const ap = approvals()
      if (!ap) return true
      const who = await owner()
      if (!who) return false
      if (had?.asking) await ap.withdraw(had.asking).catch(() => {})
      const by = signsInBy(c)
      const lines = [
        `${c.title} (clients/${c.name}/, a ${kindWord(c.kind)})${c.about ? `: ${c.about}` : ""}.`,
        `${c.for === "device" ? "Devices on site sign in through it with a code an owner or admin types on /pair, and act as themselves" : "Your team signs in through it"}${by === "browser" ? ", in the system’s own browser" : by === "code" ? ", with a code shown on the device" : by === "key" ? ", with a key" : ""}.`,
        `It reaches ${reachWords(c)}: a ceiling over each person's own rights, never more. Never members, accounts or the system.`,
        ...((c.offers ?? []).length ? [`Plugins may use its device powers (each still asks you): ${c.offers!.map(powerWords).join("; ")}.`] : []),
        ...((c.returns ?? []).length ? [`Its sign-in comes back only to ${c.returns!.join(", ")}.`] : []),
        ...((c.unattended ?? []).length ? [`It runs ${c.unattended!.join(", ")} without asking each time.`] : []),
        ...((c.origins ?? []).length ? [`Pages on ${c.origins!.join(", ")} may use it.`] : []),
        ...(had?.approved_hash ? ["It changed since your yes: until you say yes again, nobody signs in through it."] : []),
      ]
      const id = await ap.ask({
        tool: "clients.permit",
        input: { name: c.name, hash },
        person: who,
        answeredBy: "self",
        via: "person",
        kind: "Client",
        title: serverText("server.clients.letTheConnect", { value: kindWord(c.kind), title: c.title }),
        about: lines.join(" "),
      })
      await db().query("update clients set asking = $2, asked_hash = $3 where name = $1", [c.name, id, hash])
      return true
    }
    /** Is this client let in, as its file says now? */
    const approved = async (c: ClientFile) => {
      if (c === COMMAND_LINE) return true
      await sync()
      const r = await db().one<Row>("select * from clients where name = $1", [c.name])
      return !!r && r.approved_hash === guardHash(c)
    }
    if (!process.env.SINGULAR_CANDIDATE) ctx.onStarted(() => void sync().catch((e) => ctx.log(`clients: ${e?.message ?? e}`)))
    // In dev a client folder may come or change while it runs: looked at every few seconds (a few stats).
    if (timer) clearInterval(timer)
    timer = ctx.mode === "dev" ? setInterval(() => void sync().catch(() => {}), 2000) : undefined
    timer?.unref()

    const scopeOf = (c: ClientFile): Scope => ({
      id: `client:${c.name}`,
      name: c.title,
      ...(c.reach?.plugins ? { plugins: c.reach.plugins } : {}),
      ...(c.reach?.tools ? { tools: c.reach.tools } : {}),
      ...(c.reach?.readOnly ? { readOnly: true } : {}),
      ...(c.words ? { words: c.words } : {}),
    })
    const deviceOf = (d: DeviceRow) => ({ id: d.id, name: d.name, client: d.client, place: d.place })
    const asDevice = (d: DeviceRow): Person => ({ id: d.id, name: d.name, role: "Guest", kind: "device" })
    let seen = new Map<string, number>()

    // ---------- who a client's token is for (the agent connection asks) ----------
    const resolve: ClientsApi["resolve"] = async (g, req, at) => {
      const ref = g.link ?? ""
      if (ref.startsWith("device:")) {
        const d = await db().one<DeviceRow>("select * from devices where id = $1", [ref.slice(7)])
        const c = d ? byName(d.client) : undefined
        if (!d || !c || g.client !== c.name || !(await approved(c))) return undefined
        // A station's token is tied to its own key: the request carries a proof made with it, for this very request.
        if (c.for === "device") {
          const why = await signIns()?.clients.checkDpop(req, at ?? `${baseOf(req, ctx.address(), ctx.mode)}${new URL(req.url ?? "/", "http://x").pathname}`, g.confirmation)
          if (why) return undefined
        }
        if ((seen.get(d.id) ?? 0) < Date.now() - 60_000) {
          seen.set(d.id, Date.now())
          if (seen.size > 10_000) seen = new Map()
          await db().query("update devices set seen_at = now() where id = $1", [d.id])
        }
        return { person: asDevice(d), scope: scopeOf(c), via: "person", client: c.name, device: deviceOf(d) }
      }
      const asPerson = ref.startsWith("connector:")
      if (!asPerson && !ref.startsWith("client:")) return undefined
      const c = byName(ref.slice(ref.indexOf(":") + 1))
      if (!c || !(await approved(c))) return undefined
      if (asPerson && c.kind !== "connector") return undefined
      // A connector is any agent app through its address; a system, a key; an app, its own client id only.
      if (c.kind === "system" ? !g.key : c.kind !== "connector" && g.client !== c.name) return undefined
      const person = await people()?.person(g.member)
      if (!person) return undefined
      if (c === COMMAND_LINE) return { person, scope: { id: `client:${c.name}`, name: c.title }, via: "agent", client: c.name }
      return { person, scope: asPerson ? { id: `client:${c.name}`, asPerson: true, name: c.title, words: c.words } : scopeOf(c), via: c.kind === "connector" || c.kind === "system" ? "agent" : "person", client: c.name }
    }
    ctx.provide("clients", {
      resolve,
      connector: async (name) => {
        const c = byName(name)
        if (!c || c.kind !== "connector" || !(await approved(c))) return undefined
        return { name: c.name, title: c.title, ...(c.words ? { words: c.words } : {}), ...(c.skills ? { skills: c.skills } : {}), scope: scopeOf(c) }
      },
      known: async (id) => {
        const c = byName(id)
        if (!c || !["browser", "code"].includes(signsInBy(c))) return undefined
        return { name: c.name, title: c.title, kind: kindWord(c.kind), reaches: reachWords(c, "you"), approved: await approved(c) }
      },
    } satisfies ClientsApi)
    // A station's row rule reads its place.
    ctx.provide("devices", { placeOf: async (id: string) => (await db().one<{ place: string | null }>("select place from devices where id = $1", [id]))?.place ?? null })

    // ---------- device powers: a plugin's order to a device ----------
    const permitted = async (plugin: string, power: string) => !!(await ctx.need<{ granted: (p: string, x: string) => Promise<boolean> }>("permissions")?.granted(plugin, `device:${power}`))
    const findDevice = async (named: string) => {
      const rows = await db().query<DeviceRow>("select * from devices where id = $1 or name = $1 or client = $1 order by made_at", [named])
      const exact = rows.filter((r) => r.id === named || r.name === named)
      return exact.length === 1 ? exact[0] : rows.length === 1 ? rows[0] : undefined
    }
    const online = async (id: string) => !!(await db().one("select 1 from devices where id = $1 and seen_at > now() - interval '2 minutes'", [id]))
    ctx.give("devices", (p: PluginInfo) => ({
      send: async (named: string, power: string, input?: unknown, opts?: { within?: string | number }) => {
        if (typeof named !== "string" || typeof power !== "string") throw new Refusal("bad_input", serverText("server.clients.ctxDevicesSendDevicePowerInput"))
        if (!(await permitted(p.name, power))) throw new Refusal("not_allowed", serverText("server.clients.mayNotUseOnADevice", { title: p.title, power, power1: power }))
        const d = await findDevice(named)
        if (!d) throw new Refusal("bad_input", serverText("server.clients.thereIsNoDeviceAStation", { named }))
        const c = byName(d.client)
        if (!c || !(await approved(c))) throw new Refusal("not_running", serverText("server.clients.sClientIsNotLetIn", { name: d.name }))
        if (!(c.offers ?? []).includes(power)) throw new Refusal("not_allowed", serverText("server.clients.doesNotOfferItOffersIts", { title: c.title, power, value: (c.offers ?? []).join(", ") || "nothing" }))
        const ms = within(opts?.within)
        const id = "o_" + randomBytes(12).toString("base64url")
        await db().query("insert into orders (id, device, plugin, power, input, ends_at) values ($1, $2, $3, $4, $5::jsonb, now() + ($6::int * interval '1 millisecond'))", [id, d.id, p.name, power, JSON.stringify(input ?? null), ms])
        await live()?.send(`${ORDERS}.${d.id}`, "order", { id, power, input: input ?? null }).catch(() => {})
        const until = Date.now() + ms
        while (Date.now() < until) {
          const o = await db().one<{ state: string; answer: any }>("select state, answer from orders where id = $1", [id])
          if (o && o.state !== "waiting") {
            if (o.state === "done") return o.answer?.result ?? null
            throw new Refusal("failed", serverText("server.clients.couldNot", { name: d.name, power, value: String(o.answer?.error ?? "it said no").slice(0, 300) }))
          }
          await new Promise((r) => setTimeout(r, 150))
        }
        await db().query("update orders set state = 'late' where id = $1 and state = 'waiting'", [id])
        throw new Refusal("failed", serverText("server.clients.didNotAnswerWithinSecondsSo", { name: d.name, value: Math.round(ms / 1000), power }))
      },
      list: async () => {
        const out = []
        for (const d of await db().query<DeviceRow>("select * from devices order by name")) {
          const c = byName(d.client)
          if (!c?.offers?.length) continue
          out.push({ ...deviceOf(d), online: await online(d.id) })
        }
        return out
      },
    }))

    const mustDevice = (c: { person: Person }) => {
      if (c.person.kind !== "device") throw new Refusal("not_allowed", serverText("server.clients.thisIsForADeviceA"))
    }
    ctx.tool("answer", {
      does: "Edit",
      about: "A device's answer to an order a plugin sent it (ctx.devices.send): ok with what it did, or why not. Only that device answers, and only in time.",
      input: { type: "object", properties: { order: { type: "string" }, ok: { type: "boolean" }, result: {}, error: { type: "string", maxLength: 500 } }, required: ["order", "ok"] },
      activity: false,
      run: async (i: any, c) => {
        mustDevice(c)
        const r = await db().query("update orders set state = $3, answer = $4::jsonb where id = $1 and device = $2 and state = 'waiting' and ends_at > now() returning id", [String(i.order), c.person.id, i.ok ? "done" : "failed", JSON.stringify(i.ok ? { result: i.result ?? null } : { error: String(i.error ?? "no") })])
        if (!r.length) throw new Refusal("bad_input", serverText("server.clients.thatOrderIsNotWaitingFor"))
        return { answered: String(i.order) }
      },
    })
    ctx.tool("orders", {
      does: "View",
      about: "The orders waiting for this device: what a station reads when it comes back after a cut connection.",
      run: async (_i, c) => {
        mustDevice(c)
        return db().query("select id, power, input from orders where device = $1 and state = 'waiting' and ends_at > now() order by made_at", [c.person.id])
      },
    })

    // ---------- what an agent or the owner sees and does ----------
    const view = async (c: ClientFile) => {
      const r = await db().one<Row>("select * from clients where name = $1", [c.name])
      const state = r?.approved_hash === guardHash(c) ? "let in" : r?.approved_hash ? "changed: waits for the owner's yes again" : "waits for the owner's yes"
      return { name: c.name, title: c.title, kind: c.kind, for: c.for, signsInBy: signsInBy(c), reaches: reachWords(c), offers: c.offers ?? [], state, ...(r?.asking && state !== "let in" ? { approval: r.asking } : {}), folder: `clients/${c.name}/` }
    }
    const mayManage = (p: Person) => {
      if ((p.kind ?? "member") !== "member" || p.role === "Guest") throw new Refusal("not_allowed", serverText("server.clients.clientsAreTheTeamS"))
    }
    ctx.tool("list", {
      does: "View",
      about: "Every client in clients/ (desktop and phone apps, stations, connectors and systems): who signs in, what it reaches, its device powers and whether the owner let it in. Files that do not read say why.",
      run: async (_i, c) => {
        mayManage(c.person)
        await sync()
        const f = files()
        const out = []
        for (const x of f.clients) out.push(await view(x))
        return { clients: out, problems: f.problems }
      },
    })
    ctx.tool("get", {
      does: "View",
      about: "One client: its file's facts, whether it is let in, and each device or person signed in through it (name, last seen).",
      input: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      run: async (i: any, c) => {
        mayManage(c.person)
        const x = byName(String(i.name))
        if (!x) throw new Refusal("bad_input", serverText("server.clients.thereIsNoClientInClients", { name: i.name }))
        return { ...(await view(x)), devices: await devicesOf(x, c.person) }
      },
    })
    const devicesOf = async (x: ClientFile, p: Person) => {
      const out: { id: string; name: string; kind: "device" | "person"; place?: string | null; lastSeen: string | null; madeBy?: string }[] = []
      for (const d of await db().query<DeviceRow>("select * from devices where client = $1 order by name", [x.name]))
        out.push({ id: d.id, name: d.name, kind: "device", place: d.place, lastSeen: d.seen_at ? new Date(d.seen_at).toISOString() : null, madeBy: (await people()?.person(d.paired_by))?.name ?? "someone who left" })
      for (const s of (await signIns()?.connections(admin(p) ? undefined : p.id)) ?? [])
        if (s.link === `client:${x.name}` || s.link === `connector:${x.name}`) out.push({ id: s.id, name: `${(await people()?.person(s.member))?.name ?? "Someone"}'s ${kindWord(x.kind)}`, kind: "person", lastSeen: new Date(s.last).toISOString() })
      return out
    }
    ctx.tool("devices", {
      does: "View",
      about: "Every station and app signed in through a client, with its client, place and last seen.",
      run: async (_i, c) => {
        mayManage(c.person)
        const out = []
        for (const x of files().clients) for (const d of await devicesOf(x, c.person)) out.push({ client: x.name, ...d })
        return out
      },
    })
    ctx.tool("rename_device", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      about: "Give a station a new name or place.",
      input: { type: "object", properties: { device: { type: "string" }, name: { type: "string" }, place: { type: "string" } }, required: ["device"] },
      activity: (i: any) => serverText("server.clients.renamedADeviceTo", { device: i.name ?? i.device }),
      run: async (i: any, c) => {
        if (!admin(c.person)) throw new Refusal("not_allowed", serverText("server.clients.theOwnerOrAnAdminNames"))
        const d = await db().one<DeviceRow>("select * from devices where id = $1", [String(i.device)])
        if (!d) throw new Refusal("bad_input", serverText("server.clients.thereIsNoDevice", { device: i.device }))
        const name = i.name === undefined ? d.name : String(i.name).trim().slice(0, 60)
        if (!name) throw new Refusal("bad_input", serverText("server.clients.aDeviceHasAName"))
        const place = i.place === undefined ? d.place : await placeId(String(i.place))
        await db().query("update devices set name = $2, place = $3 where id = $1", [d.id, name, place])
        return { device: d.id, name, place }
      },
    })
    ctx.tool("revoke", {
      does: "Delete",
      about: "End one device's or one person's sign-in through a client at once (device: its id from get or devices), or every sign-in through a client (client: its name).",
      input: { type: "object", properties: { device: { type: "string" }, client: { type: "string" } } },
      activity: (i: any) => (i.client ? serverText("server.clients.endedEverySignInThrough", { client: i.client }) : serverText("server.clients.endedADeviceSSignIn")),
      run: async (i: any, c) => {
        mayManage(c.person)
        const s = signIns()
        if (i.client) {
          if (!admin(c.person)) throw new Refusal("not_allowed", serverText("server.clients.theOwnerOrAnAdminEnds"))
          await s?.clients.endReference(`client:${i.client}`)
          await s?.clients.endReference(`connector:${i.client}`)
          for (const d of await db().query<{ id: string }>("delete from devices where client = $1 returning id", [String(i.client)])) await s?.clients.endReference(`device:${d.id}`)
          return { ended: String(i.client) }
        }
        const id = String(i.device ?? "")
        const d = await db().one<DeviceRow>("select * from devices where id = $1", [id])
        if (d) {
          if (!admin(c.person) && d.paired_by !== c.person.id) throw new Refusal("not_allowed", serverText("server.clients.theOwnerAnAdminOrWhoever"))
          await db().query("delete from devices where id = $1", [id])
          await s?.clients.endReference(`device:${id}`)
          return { ended: id }
        }
        if (await s?.end({ connection: id, ...(admin(c.person) ? {} : { member: c.person.id }) })) return { ended: id }
        throw new Refusal("bad_input", serverText("server.clients.thereIsNoDeviceOrSign", { id }))
      },
    })
    ctx.tool("permit", {
      does: "Edit",
      about: "The owner's yes to a client: who signs in through it, what it reaches, its powers and where its sign-in comes back to. Given on the Approvals page, not by a tool.",
      input: { type: "object", properties: { name: { type: "string" }, hash: { type: "string" } }, required: ["name", "hash"] },
      activity: (i: any) => serverText("server.clients.letTheClientConnect", { name: byName(i.name)?.title ?? i.name }),
      run: async (i: any, c) => {
        if (!c.approved) throw new Refusal("not_allowed", serverText("server.clients.aClientIsLetInBy"))
        if (c.person.role !== "Owner") throw new Refusal("not_allowed", serverText("server.clients.onlyTheOwnerLetsAClient"))
        const x = byName(String(i.name))
        if (!x) throw new Refusal("bad_input", serverText("server.clients.thereIsNoClientAnyMore", { name: i.name }))
        if (guardHash(x) !== i.hash) throw new Refusal("declined", serverText("server.clients.changedAgainSinceThisWasAsked", { title: x.title }))
        await db().query("update clients set approved_hash = $2, approved_by = $3, approved_at = now(), asking = null where name = $1", [x.name, i.hash, c.person.id])
        return { client: x.name, message: serverText("server.clients.mayConnectNow", { title: x.title }) }
      },
    })
    ctx.tool("make_key", {
      does: "Edit",
      about: "A key for a system client (another program, a script, CI): it acts as you, within what the client reaches. Shown once, kept only as a hash, ends after days (90 unless set, at most 365).",
      input: { type: "object", properties: { client: { type: "string" }, name: { type: "string" }, days: { type: "integer" } }, required: ["client", "name"] },
      asks: true,
      activity: (i: any) => serverText("server.clients.madeTheKeyFor", { name: i.name, client: i.client }),
      run: async (i: any, c) => {
        mayManage(c.person)
        const x = byName(String(i.client))
        if (!x || x.kind !== "system") throw new Refusal("bad_input", serverText("server.clients.aKeyIsForASystem", { client: i.client }))
        if (!(await approved(x))) throw new Refusal("not_allowed", serverText("server.clients.waitsForTheOwnerSYes", { title: x.title }))
        const days = i.days === undefined ? 90 : Number(i.days)
        if (!(days >= 1 && days <= 365)) throw new Refusal("bad_input", serverText("server.clients.aKeyLastsToDays"))
        const name = String(i.name ?? "").trim().slice(0, 60)
        if (!name) throw new Refusal("bad_input", serverText("server.clients.nameTheKeyAfterWhatUses"))
        const k = await signIns()!.makeKey(c.person.id, `client:${x.name}`, name, days)
        return { id: k.id, key: k.key, endsAt: k.endsAt, address: `${ctx.address()}/api/v1`, note: "Shown once: keep it in the program's own secret settings. Send it as Authorization: Bearer <key>." }
      },
    })

    // ---------- pairing: a code shown on a device, typed by a signed-in person ----------
    const placeId = async (named: string) => {
      if (!named.trim()) return null
      const all = (await ctx.need<{ all: () => Promise<{ id: string; name: string }[]> }>("places")?.all()) ?? []
      const p = all.find((x) => x.id === named || x.name.toLowerCase() === named.trim().toLowerCase())
      if (!p) throw new Refusal("bad_input", serverText("server.clients.thereIsNoPlace", { named, value: all.length ? ` (there are: ${all.map((x) => x.name).join(", ")})` : ": mark a group as a place in Settings, Groups first" }))
      return p.id
    }
    const tooMany = async (req: http.IncomingMessage) => {
      const r = await db().one<{ n: number }>("select count(*)::int as n from pair_tries where ip = $1 and at > now() - interval '10 minutes'", [ipOf(req)])
      return (r?.n ?? 0) >= PAIR_TRIES
    }
    const wrong = async (req: http.IncomingMessage) => {
      await db().query("insert into pair_tries (ip) values ($1)", [ipOf(req)])
      await db().query("delete from pair_tries where at < now() - interval '1 hour'")
    }
    ctx.route("/pair", async (req, res, url) => {
      if (url.pathname !== "/pair") return false
      const show = (state: PageState, status = 200) => sendState(res, { mark: title(), ...state }, status, pages())
      const s = signIns()
      if (!s) return show({ title: serverText("server.clients.nothingPairsHere"), lead: serverText("server.clients.membersIsNotOn") }, 404)
      if (req.method !== "GET" && req.method !== "POST") return false
      const f = req.method === "POST" ? (sameOrigin(req) ? await readBody(req) : undefined) : { code: url.searchParams.get("code") ?? url.searchParams.get("user_code") ?? "" }
      if (!f) return show({ title: serverText("server.clients.thatDidNotComeFromThis"), lead: serverText("server.clients.openPairAgainAndTypeThe") }, 403)
      // A signed-in person only: in the real one through the sign-in, and back here after.
      const person = await people()?.who(req)
      if (!person || person.id === "outside" || person.kind === "user") return redirect(res, `/sign-in?next=${encodeURIComponent(`/pair${f.code ? `?code=${encodeURIComponent(String(f.code))}` : ""}`)}`)
      const code = String(f.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "")
      const ask = (error?: string, status = 200) =>
        show({ title: serverText("server.clients.connectADevice"), lead: serverText("server.clients.typeTheCodeTheDeviceShows"), ...(error ? { error } : {}), form: { action: "/pair", fields: [{ name: "code", label: serverText("server.clients.code"), value: String(f.code ?? ""), autofocus: true, required: true, autocomplete: "off" }], buttons: [{ label: serverText("server.clients.next") }] } }, status)
      if (!code) return ask()
      if (await tooMany(req)) return ask("Too many wrong codes from here. Wait ten minutes, then try again.", 429)
      const pending = await s.clients.pairLookup(code)
      const c = pending ? byName(pending.client) : undefined
      if (!pending || !c) {
        await wrong(req)
        return ask("That code is not known, or its ten minutes are over. Check the device and try again.", 400)
      }
      if (!(await approved(c))) return show({ title: serverText("server.clients.isWaitingForTheOwnerS", { title: c.title }), lead: serverText("server.clients.theOwnerLetsEachClientIn") }, 403)
      const station = c.for === "device"
      if (station && !admin(person)) return show({ title: serverText("server.clients.askTheOwnerOrAnAdmin"), lead: serverText("server.clients.isAStationItActsOn", { title: c.title }) }, 403)
      const places = station ? ((await ctx.need<{ all: () => Promise<{ id: string; name: string }[]> }>("places")?.all()) ?? []) : []
      const confirm = (error?: string) =>
        show({
          title: station ? serverText("server.clients.pairThe", { value: kindWord(c.kind), title: c.title }) : serverText("server.clients.letSignInAsYou", { title: c.title }),
          lead: station
            ? serverText("server.clients.itWillActAsItselfNot", { value: reachWords(c), value1: places.length ? ", and its place" : "" })
            : serverText("server.clients.itWillActAsAndReach", { name: person.name, value: reachWords(c) }),
          ...(error ? { error } : {}),
          form: {
            action: "/pair",
            hidden: { code, step: "answer" },
            fields: station ? [{ name: "name", label: serverText("server.clients.itsName"), value: String(f.name ?? ""), required: true }, ...(places.length ? [{ name: "place", label: serverText("server.clients.itsPlace", { value: places.map((p) => p.name).join(", ") }), value: String(f.place ?? "") }] : [])] : [],
            buttons: [{ label: serverText("server.clients.cancel"), name: "answer", value: "no", outline: true }, { label: station ? serverText("server.clients.pairIt") : serverText("server.clients.allow"), name: "answer", value: "yes" }],
          },
        })
      if (req.method === "GET" || f.step !== "answer") return confirm()
      if (f.answer !== "yes") {
        await s.clients.pairAnswer(req, code, false)
        return show({ title: serverText("server.clients.notConnected"), lead: serverText("server.clients.theDeviceWasToldNo") })
      }
      let reference = `client:${c.name}`
      let named = ""
      if (station) {
        named = String(f.name ?? "").trim().slice(0, 60)
        if (!named) return confirm("Give it a name.")
        if (await db().one("select 1 from devices where lower(name) = lower($1)", [named])) return confirm(`There is a device called "${named}" already: pick another name.`)
        let place: string | null = null
        try {
          place = await placeId(String(f.place ?? ""))
        } catch (e: any) {
          return confirm(e.message)
        }
        const id = "d_" + randomBytes(9).toString("base64url")
        await db().query("insert into devices (id, client, name, place, paired_by) values ($1, $2, $3, $4, $5)", [id, c.name, named, place, person.id])
        reference = `device:${id}`
      }
      const r = await s.clients.pairAnswer(req, code, true, reference)
      if (!r.ok) {
        if (station) await db().query("delete from devices where id = $1", [reference.slice(7)])
        return ask(String(r.body?.error_description ?? r.body?.message ?? "That did not work. Try again."), 400)
      }
      await ctx
        .need<ActivityApi>("activity")
        ?.write({ title: station ? serverText("server.clients.pairedTheStation", { named }) : serverText("server.clients.signedIn", { title: c.title }), detail: `${c.title} (clients/${c.name})`, plugin: "clients", member: person.id, does: "Edit" })
        .catch(() => {})
      return show({ title: station ? serverText("server.clients.isPaired", { named }) : serverText("server.clients.isSignedIn", { title: c.title }), lead: serverText("server.clients.theDeviceCarriesOnByItself") })
    })

    // ---------- phones' app links: the two files that prove an https address is the app's own ----------
    ctx.route("/.well-known", async (req, res, url) => {
      if (req.method !== "GET") return false
      const phones = files().clients.filter((c) => c.kind === "phone" && c.id)
      if (url.pathname === "/.well-known/apple-app-site-association") {
        const ids = phones.filter((c) => c.appleTeam).map((c) => `${c.appleTeam}.${c.id}`)
        if (!ids.length) return false
        return sendJson(res, 200, { applinks: { details: [{ appIDs: ids, components: [{ "/": "/app/back*" }] }] }, webcredentials: { apps: ids } })
      }
      if (url.pathname === "/.well-known/assetlinks.json") {
        const apps = phones.filter((c) => c.androidFingerprints?.length)
        if (!apps.length) return false
        return sendJson(res, 200, apps.map((c) => ({ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: c.id, sha256_cert_fingerprints: c.androidFingerprints } })))
      }
      return false
    })
    // Where a phone's sign-in comes back to on an https link the app owns: the app takes it; a browser without the
    // app lands here.
    ctx.route("/app/back", async (_req, res, url) => {
      if (!url.pathname.startsWith("/app/back")) return false
      return sendState(res, { mark: title(), title: serverText("server.clients.openTheApp"), lead: serverText("server.clients.thisPageFinishesSigningInInside") }, 200, pages())
    })

    // ---------- the HTTP door and builds ----------
    const conn = () => ctx.need<ConnectionApi>("connection")
    httpDoor(ctx, { byName, all: () => files().clients, conn, approvals, title })
    releasesPart(ctx, { db, byName, approved, mayManage, files, title, pages })

    // ---------- the check ----------
    ctx.onCheck((p) => {
      if (p.name !== "clients") return []
      const out: string[] = []
      const f = files()
      for (const x of f.problems) out.push(x.problem)
      const tools = new Set(ctx.tools().map((t) => t.name))
      const plugins = new Set(ctx.plugins().map((x) => x.name))
      const asked = new Set<string>()
      for (const q of ctx.plugins()) {
        try {
          for (const perm of (readManifest(q.dir, { base: q.from === "base" }) as any).permissions ?? []) if (String(perm).startsWith("device:")) asked.add(String(perm).slice(7))
        } catch {}
      }
      for (const c of f.clients) {
        for (const pl of c.reach?.plugins ?? []) if (!plugins.has(pl)) out.push(`clients/${c.name}/client.json reaches the plugin "${pl}", which is not here.`)
        for (const t of [...(c.reach?.tools ?? []), ...(c.unattended ?? [])]) if (!tools.has(t)) out.push(`clients/${c.name}/client.json names the tool ${t}, which is not here.`)
        for (const w of c.offers ?? []) if (!asked.has(w)) out.push(`note: clients/${c.name}/client.json offers "${w}", which no plugin asks for yet ("permissions": ["device:${w}"]).`)
        if (c.kind === "station" && !fs.existsSync(path.join(ctx.root, "clients", c.name, "orders"))) out.push(`note: clients/${c.name}/ has no orders/ folder: a station answers each power it offers with a file there.`)
        const types = path.join(ctx.root, "clients", c.name, "singular.d.ts")
        if (fs.existsSync(types) && fs.readFileSync(types, "utf8") !== typesFor(c)) out.push(`clients/${c.name}/singular.d.ts is out of date: run ${brand.command} client types.`)
      }
      return out
    })
    const typesFor = (c: ClientFile) => clientTypes(c, ctx.tools(), ctx.plugins())
  },
  stop() {
    if (timer) clearInterval(timer)
    timer = undefined
  },
})
