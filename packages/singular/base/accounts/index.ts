// Accounts: stored sign-ins to outside services, behind the vault. Singular keeps only the record (a name, a kind, who
// it is for, where it may be used, its state) and the record's id, which is the handle the vault knows it by. Plugins
// use an account through ctx.accounts.fetch(name, url): the vault adds the key on the way out, only toward the
// account's addresses, and only for a plugin whose plugin.json names the account. A person adds one through a sign-in
// link, opened in the browser: the link's page is the vault's own, so the key never passes through Singular.
// Any tool server or described API becomes a plugin's tools through one small file in its wraps/ folder.
import { randomBytes } from "node:crypto"
import http from "node:http"
import { brand } from "../../src/brand.ts"
import { readConfig } from "../../src/config.ts"
import { type Db, type Does, type Pass, type Person, plugin, type PluginInfo, Refusal, type Schema, type ToolDef, type Via } from "../../src/index.ts"
import type { ConnectionApi } from "../agent/index.ts"
import { hostOf, KINDS, type Kind, LINK_MINUTES } from "../../src/keys.ts"
import type { LimitsApi } from "../../src/limits.ts"
import { type KeyDef, type Manifest, readManifest } from "../../src/manifest.ts"
import { type VaultClient, vaultClient } from "../../src/vault.ts"
import { callApi, hashOf, type Listed, readApi, readWrap, ToolServer, wrapFiles } from "./wraps.ts"

type People = {
  person: (id: string) => Promise<Person | undefined>
  admins: () => Promise<Person[]>
  onRemoved: (fn: (id: string) => Promise<void> | void) => void
}

type Row = {
  id: string
  name: string
  title: string
  kind: Kind
  for_member: string
  service: string
  allow: string[]
  state: "waiting" | "connected" | "again"
  why: string | null
  made_by: string
  /** Which one of several of one kind: "work", "personal". '' when it is the only one. */
  label: string
}

/** What a plugin's code gets as ctx.accounts. */
export type AccountsCtx = {
  /**
   * One request with an account's key, sent by the vault: the person's own account of that name, else everyone's.
   * Several of one kind: name one by its label, "google:work", or { as: "work" }; else the agent link's choice.
   */
  fetch: (account: string, url: string, init?: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; as?: string }) => Promise<Response>
  /** Whether that account is there and signed in, for this person. */
  ready: (account: string) => Promise<boolean>
}

/** What Accounts offers the other plugins' code and the machine, as need("accounts"). */
export type AccountsApi = {
  missing: (names: string[]) => string[]
  /** Every account, for singular audit: its service, the hosts its key may go to (those outside the service's own), who uses it. Never a key. */
  audit: () => Promise<{ id: string; name: string; label?: string; title: string; kind: string; forMember: string | null; state: string; service: string; hosts: string[]; outside: string[]; usedBy: string[] }[]>
  /** singular revoke: wipe every stored sign-in, and say where each key is changed at its service. */
  revoke: () => Promise<{ title: string; where: string; forWhom: string }[]>
  /** Read the vault's states now. */
  sync: () => Promise<void>
  /** Add an account record and make its sign-in link, as the add tool does (the person's rights checked there). */
  add: (input: AddInput, person: Person) => Promise<{ id: string; name: string; title: string; label?: string; link: string; endsAt: string; message: string }>
  /** Every record, for another base plugin (Services): never a key. */
  records: () => Promise<{ id: string; name: string; title: string; kind: string; forMember: string; label: string; state: string; service: string }[]>
  /** The record a person's call uses (their own of that name, else everyone's; by label when several): refused with the way to sign in when it is missing or not signed in. */
  pick: (name: string, person: Person | undefined, label?: string, call?: { as?: Record<string, string>; lock?: Record<string, string> }) => Promise<{ id: string; title: string }>
  /** One request with a record's key, through the vault, written down as one use of that plugin. */
  send: (handle: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, by: { plugin: PluginInfo; person?: Person; via?: Via; trigger?: string; pass?: Pass }) => Promise<Response>
  /** Run when the records change (added, removed, signed in, signed out): the account names it touched, or all. One per plugin. */
  onChanged: (plugin: string, fn: (names?: string[]) => Promise<void> | void) => void
  /** Another base plugin uses these accounts too (Services, by the services added at runtime): it shows in "used by". */
  usesAlso: (plugin: string, names: () => string[]) => void
}

/** What adding an account takes: the add tool's input. */
export type AddInput = {
  title: string
  label?: string
  name?: string
  kind: Kind
  address: string
  for?: "everyone" | "me"
  addresses?: string[]
  header?: string
  scope?: string
  authorize?: string
  token?: string
  /** Other account names whose app entry this one may use (several APIs of one provider that sign in at the same place share one app entry). */
  shareWith?: string[]
}

/** A service's own switches, by the name plugins call it. */
type Service = { name: string; own_only: boolean; off: boolean }

const isAdmin = (p: Person) => p.role === "Owner" || p.role === "Admin"
const words = (l: string[]) => (l.length <= 1 ? (l[0] ?? "") : `${l.slice(0, -1).join(", ")} and ${l.at(-1)}`)

export default plugin({
  start(ctx) {
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const people = () => ctx.need<People>("people")
    const vault = (): VaultClient => {
      const v = vaultClient()
      if (!v) throw new Refusal("failed", `There is no vault here: ${brand.command} dev and the real one start one beside ${brand.name}.`)
      return v
    }
    const business = () => {
      try {
        return readConfig(ctx.root).name
      } catch {
        return brand.name
      }
    }
    const manifestOf = (p: PluginInfo): Manifest | undefined => {
      try {
        return readManifest(p.dir, { base: p.from === "base" })
      } catch {
        return undefined
      }
    }
    /** Other base plugins' accounts that no plugin.json names (Services: the services added at runtime). */
    const also = new Map<string, () => string[]>()
    /** The plugins whose plugin.json names an account, by title. */
    const usedBy = (name: string) => ctx.plugins().filter((p) => manifestOf(p)?.accounts?.includes(name) || also.get(p.name)?.().includes(name))
    const nameOf = async (id: string) => (id ? ((await people()?.person(id))?.name ?? "someone who has left") : "")

    // The names that have at least one record, kept here for the loader's sync question "what is missing".
    let known = new Set<string>()
    const changes = new Map<string, (names?: string[]) => Promise<void> | void>()
    const remember = async (names?: string[]) => {
      known = new Set((await db().query<{ name: string }>("select distinct name from accounts")).map((r) => r.name))
      for (const fn of changes.values()) await Promise.resolve(fn(names)).catch((e: any) => ctx.log(`after an account changed: ${e?.message ?? e}`))
    }

    const rows = () => db().query<Row>("select id, name, title, kind, for_member, service, allow, state, why, made_by, label from accounts order by title, for_member, label")
    const row = (id: unknown) => db().one<Row>("select id, name, title, kind, for_member, service, allow, state, why, made_by, label from accounts where id = $1", [String(id ?? "")])

    /**
     * The record a person's call uses: their own account of that name, else everyone's. Several of one kind: the one
     * with the label asked for; with none asked for, the call says which there are.
     */
    const recordFor = async (name: string, person?: Person, label?: string): Promise<Row | undefined> => {
      const find = async () => {
        const own = person ? await db().query<Row>("select * from accounts where name = $1 and for_member = $2 order by label", [name, person.id]) : []
        // Own logins only: a member's call never falls back to the shared one.
        if ((await serviceOf(name))?.own_only && !own.length)
          throw new Refusal("needs_sign_in", person ? `${name} takes only each member's own login here, and you have none yet: add yours in Settings, Accounts (for: me).` : `${name} takes only a member's own login, and this call is not a member's.`, { account: name, ownOnly: true, link: `${ctx.address()}${settingsLink()}` })
        const all = (await serviceOf(name))?.own_only ? [] : await db().query<Row>("select * from accounts where name = $1 and for_member = '' order by label", [name])
        if (label !== undefined && label !== "") {
          const hit = own.find((r) => r.label === label) ?? all.find((r) => r.label === label)
          if (!hit) throw new Refusal("bad_input", `There is no ${name} account labelled "${label}". There are: ${labels([...own, ...all])}.`, { account: name, labels: [...own, ...all].map((r) => r.label) })
          return hit
        }
        const pool = own.length ? own : all
        if (pool.length > 1) throw new Refusal("bad_input", `There are several ${name} accounts: ${labels(pool)}. Say which one by its label (as: "${pool[0]!.label || pool[1]!.label}").`, { account: name, labels: pool.map((r) => r.label) })
        return pool[0]
      }
      const r = await find()
      if (!r || r.state === "connected") return r
      // Signed in a moment ago on the vault's page: ask the vault before saying no.
      await sync()
      return find()
    }

    /**
     * The record a call uses: a pass's locked login when it has one for this account (asking for another is refused),
     * else the one asked for by label, else the pass's default (runs as), else the person's own, then everyone's.
     */
    const chosen = async (name: string, person: Person | undefined, asked: string | undefined, call?: { as?: Record<string, string>; lock?: Record<string, string> }): Promise<Row | undefined> => {
      const lock = call?.lock?.[name]
      if (lock === undefined) return recordFor(name, person, asked ?? call?.as?.[name])
      const find = () => db().one<Row>("select * from accounts where id = $1 and name = $2 and (for_member = '' or for_member = $3)", [lock, name, person?.id ?? ""])
      let r = await find()
      if (!r) throw new Refusal("not_allowed", `This pass uses only one ${name} login, and it is gone. The person picks another for the pass in Settings, You.`, { account: name, locked: true })
      if (asked !== undefined && asked !== r.label) throw new Refusal("not_allowed", `This pass uses only the ${r.title} login${r.label ? ` "${r.label}"` : ""}: it may not pick "${asked}".`, { account: name, locked: true, ...(r.label ? { label: r.label } : {}) })
      if (!r.for_member && (await serviceOf(name))?.own_only) throw new Refusal("not_allowed", `${name} takes only each member's own login here, and this pass is locked to everyone's.`, { account: name, locked: true })
      if (r.state !== "connected") {
        await sync()
        r = (await find()) ?? r
      }
      return r
    }

    const settingsLink = (id?: string) => `/settings/accounts${id ? `?again=${encodeURIComponent(id)}` : ""}`

    // ---------- the switches: own logins only, a service cut off, a member cut off ----------

    const serviceOf = (name: string) => db().one<Service>("select name, own_only, off from services where name = $1", [name])
    const isCut = async (member: string | undefined) => !!member && !!(await db().one("select 1 from cut_members where member = $1", [member]))
    /** Why this login may not be used for this person now, or undefined when it may. */
    const stopped = async (r: Row, person?: Person): Promise<string | undefined> => {
      if ((await serviceOf(r.name))?.off) return `${r.title} is cut off: an owner or admin turned ${r.name} off in Settings, Accounts.`
      if (person && (await isCut(person.id))) return `${person.name === "You" ? "Your" : `${person.name}'s`} logins are cut off: an owner or admin turns them on again in Settings, Members.`
      if (r.for_member && r.for_member !== person?.id && (await isCut(r.for_member))) return `${r.title} is cut off with its member's logins.`
      return undefined
    }
    /** The call behind each plugin's ctx.accounts, so its wraps/ tools know the agent pass a call came through. */
    const callOf = new WeakMap<object, { pass?: Pass }>()

    // ---------- the vault's states ----------


    let syncing: Promise<void> | undefined
    const sync = () =>
      (syncing ??= (async () => {
        try {
          const v = vaultClient()
          if (!v) return
          const kept = new Map((await v.keys()).map((k) => [k.handle, k]))
          for (const r of await rows()) {
            const k = kept.get(r.id)
            const state = !k ? "again" : k.state
            if (state === r.state) continue
            await db().query("update accounts set state = $2, why = $3, connected_at = case when $2 = 'connected' then now() else connected_at end, expires_at = $4 where id = $1", [r.id, state, k?.why ?? (k ? null : "The vault no longer holds it."), k?.expiresAt ?? null])
            if (state === "again" && r.state === "connected") await askAgain(r)
            if (state === "connected") await connected(r)
            else await remember([r.name])
          }
        } catch (e: any) {
          ctx.log(`could not read the vault: ${e?.message ?? e}`)
        } finally {
          syncing = undefined
        }
      })())

    // An account that needs sign-in again: a line in Activity, and Settings, Accounts says so.
    const askAgain = async (r: Row) => {
      const used = usedBy(r.name).map((p) => p.title)
      await ctx
        .need<{ write: (l: { title: string; detail: string; plugin?: string; ok?: boolean }) => Promise<void> }>("activity")
        ?.write({ title: `${r.title} needs sign-in again`, detail: ["Accounts", used.length ? `used by ${words(used)}: their calls that need it stop until then` : "no plugin uses it yet"].join(" · "), plugin: "accounts", ok: false })
        .catch(() => {})
    }

    const connected = async (r: Row) => {
      await remember([r.name])
      // Plugins that use it load again: their wraps/ tools can be read now, and nothing is missing.
      for (const p of usedBy(r.name)) if (p.from !== "base") await ctx.reload(p.name)
    }

    const timer = setInterval(() => void sync(), 30_000)
    timer.unref()

    // ---------- using an account ----------

    const use = async (p: PluginInfo, person: Person | undefined, via: Via | undefined, trigger: string | undefined, asked: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; as?: string } = {}, runsAs?: Record<string, string>, pass?: Pass, lock?: Record<string, string>) => {
      // "google:work": the account named google, labelled work.
      const [name, fromName] = String(asked).split(":") as [string, string | undefined]
      if (!manifestOf(p)?.accounts?.includes(name)) {
        // Another plugin's account: refused, and written down.
        await ctx
          .need<{ write: (l: { title: string; detail: string; plugin?: string; ok?: boolean }) => Promise<void> }>("activity")
          ?.write({ title: `${p.title} was refused: using the account "${name}"`, detail: [p.title, "Refused", "it does not name that account in its plugin.json"].join(" · "), plugin: p.name, ok: false })
          .catch(() => {})
        throw new Refusal("not_allowed", `${p.title} does not name the account "${name}" in its plugin.json. Add it: "accounts": ["${name}"].`)
      }
      // Someone outside, on a public page: only an account the manifest names for its public pages.
      if (via === "public" && !((manifestOf(p)?.places?.public as any)?.accounts ?? []).includes(name)) throw new Refusal("not_allowed", `${p.title}'s public pages may not use ${name}: name it in places.public.accounts.`)
      const r = await chosen(name, person, init.as ?? fromName, { as: runsAs, lock })
      if (!r) throw new Refusal("needs_sign_in", `There is no ${name} account here yet. Add it in Settings, Accounts.`, { account: name, link: `${ctx.address()}${settingsLink()}` })
      if (r.state !== "connected") throw new Refusal("needs_sign_in", `${r.title} needs sign-in again. Sign in in Settings, Accounts.`, { account: name, link: `${ctx.address()}${settingsLink(r.id)}` })
      // A limit named like the account (plugin.json's "limits"): wait for a turn, shared by every job and box.
      await ctx.need<LimitsApi>("limits")?.wait(p, name, { ifNamed: true })
      const body = init.body === undefined ? undefined : Buffer.from(init.body as any).toString("base64")
      return sendAs(p, r.id, url, { method: init.method, headers: init.headers, body }, person, via, trigger, pass)
    }

    ctx.give("accounts", (p, call): AccountsCtx => {
      const given: AccountsCtx = {
        fetch: (name, url, init) => use(p, call?.person, call?.via, call?.trigger, name, url, init, call?.as, call?.pass, call?.lock),
        ready: async (asked) => {
          const [name, label] = String(asked).split(":") as [string, string | undefined]
          try {
            const r = await chosen(name, call?.person, label, call)
            return r?.state === "connected" && !(await stopped(r, call?.person))
          } catch {
            return false
          }
        },
      }
      callOf.set(given, { ...(call?.pass ? { pass: call.pass } : {}) })
      return given
    })

    // ---------- wraps/: an outside service as tools ----------

    const servers = new Map<string, ToolServer>()
    ctx.provide("wraps", {
      async tools(p: PluginInfo) {
        const tools = new Map<string, ToolDef>()
        const missing: string[] = []
        const m = manifestOf(p)
        for (const file of wrapFiles(p.dir)) {
          const { wrap, problems } = readWrap(p.dir, file, m?.accounts ?? [])
          if (!wrap) throw new Error(problems.join(" "))
          const hash = hashOf(p.dir, file, wrap)
          const send = (handle: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => sendAs(p, handle, url, init)
          const server = wrap.server ? (servers.get(`${p.name}/${file}/${wrap.server}`) ?? new ToolServer(wrap.server, send)) : undefined
          if (server) servers.set(`${p.name}/${file}/${wrap.server}`, server)
          let listed: Listed[] | undefined
          let base = ""
          // Read the tools with any signed-in record of the account: everyone's first.
          const lister = await db().one<Row>("select * from accounts where name = $1 and state = 'connected' order by (for_member = '') desc, made_at limit 1", [wrap.account])
          try {
            if (wrap.server) {
              if (!lister) throw new Error(`sign in to the account "${wrap.account}"`)
              listed = await server!.list(lister.id, wrap)
            } else {
              const api = await readApi(p.dir, wrap, async (url) => {
                if (!lister) throw new Error(`sign in to the account "${wrap.account}"`)
                const r = await sendAs(p, lister.id, url, { method: "GET", headers: { accept: "application/json" } })
                if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`)
                return r.text()
              })
              listed = api.tools
              base = api.base
            }
            await db().query("insert into wrapped (plugin, file, hash, tools) values ($1, $2, $3, $4::jsonb) on conflict (plugin, file) do update set hash = $3, tools = $4::jsonb, at = now()", [p.name, file, hash, JSON.stringify({ base, tools: listed })])
          } catch (e: any) {
            const kept = await db().one<{ tools: any }>("select tools from wrapped where plugin = $1 and file = $2 and hash = $3", [p.name, file, hash])
            if (kept) {
              listed = kept.tools.tools
              base = kept.tools.base
            } else {
              const where = wrap.server ? new URL(wrap.server).host : wrap.api!
              missing.push(`the tools from ${where} (${e?.message ?? e})`)
              continue
            }
          }
          for (const t of listed!) {
            if (tools.has(t.name)) throw new Error(`wraps/${file} makes a tool "${t.name}" that another wraps file makes too. Give one a "prefix".`)
            // Which of several accounts of its kind: "as", a label, when its own input has no field of that name.
            const own = (t.input ?? { type: "object" }) as Schema
            const asField = own.properties?.as ? undefined : "as"
            const input: Schema = asField ? { ...own, type: "object", properties: { ...(own.properties ?? {}), as: { type: "string", description: `Which ${wrap.account} account, by its label, when there are several.` } } } : own
            const def: ToolDef = {
              does: t.does as Does,
              ...(t.guessed ? { guessed: true as const } : {}),
              about: t.about,
              input,
              run: async (given, tc) => {
                const { as: label, ...rest } = (given ?? {}) as Record<string, unknown>
                const input = asField ? rest : given
                if (tc.via === "public" && !((m?.places?.public as any)?.accounts ?? []).includes(wrap.account)) throw new Refusal("not_allowed", `${p.title}'s public pages may not use ${wrap.account}: name it in places.public.accounts.`)
                const r = await chosen(wrap.account, tc.person, asField ? (label as string | undefined) : undefined, tc as any)
                if (!r) throw new Refusal("needs_sign_in", `There is no ${wrap.account} account here yet. Add it in Settings, Accounts.`, { account: wrap.account, link: `${ctx.address()}${settingsLink()}` })
                if (r.state !== "connected") throw new Refusal("needs_sign_in", `${r.title} needs sign-in again. Sign in in Settings, Accounts.`, { account: wrap.account, link: `${ctx.address()}${settingsLink(r.id)}` })
                await ctx.need<LimitsApi>("limits")?.wait(p, wrap.account, { ifNamed: true })
                const pass = (tc as any).accounts ? callOf.get((tc as any).accounts)?.pass : undefined
                const as = (handle: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => sendAs(p, handle, url, init, tc.person, tc.via, tc.trigger, pass)
                if (wrap.server) return new ToolServer(wrap.server, as).call(r.id, t.remote, input)
                return callApi(base, t, input ?? {}, r.id, as)
              },
            }
            tools.set(t.name, def)
          }
        }
        return { tools, missing }
      },
    })

    /**
     * The other app accounts of one name (five Google accounts, each labelled) whose app entry this one may use: the
     * business's own, and the person's own when it is theirs. The vault takes one that signs in at the same place, so
     * the app entry is typed once and every other account's link is only the service's sign-in.
     */
    const sharesAppWith = async (kind: string, name: string, forMember: string, id: string, family: string[] = []): Promise<string[] | undefined> => {
      if (kind !== "app") return undefined
      const rs = await db().query<{ id: string }>("select id from accounts where (name = $1 or name = any($4::text[])) and kind = 'app' and id <> $2 and (for_member = '' or for_member = $3) order by (name = $1) desc, for_member desc, label", [name, id, forMember, family])
      return rs.map((r) => r.id)
    }
    /** The other names whose app entry this name's accounts share: what Services says (services that sign in at the same place). */
    const familyOf = async (name: string): Promise<string[]> => (await ctx.need<{ familyOf: (name: string) => Promise<string[]> }>("services")?.familyOf(name)) ?? []

    /** A request with one record's key (a handle), through the vault, written down as one use. */
    const sendAs = async (p: PluginInfo, handle: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, person?: Person, via?: Via, trigger?: string, pass?: Pass) => {
      const r = await row(handle)
      if (!r) throw new Refusal("needs_sign_in", "That account is not here any more.")
      const trig = trigger ? (ctx.need<{ title: (id: string) => string | undefined }>("triggers")?.title(trigger) ?? trigger) : undefined
      const who = trig ? `${trig}, ${person?.name === "You" ? "your" : `${person?.name ?? "its maker"}'s`} trigger,` : person ? `${person.name}${via === "agent" ? "'s agent" : ""}` : p.title
      // Whose login it is, which one of its kind, and the agent pass the call came through: on every line.
      const whose = !r.for_member ? "the shared login" : r.for_member === person?.id ? `${person.name === "You" ? "your" : `${person.name}'s`} own login` : `${await nameOf(r.for_member)}'s login`
      const passName = via === "agent" && pass ? await pass.name() : undefined
      const used = `${r.title}${r.label && !r.title.toLowerCase().includes(r.label) ? ` · ${r.label}` : ""}`
      // The call history names the login beside the call that used it (or tried to).
      pass?.used?.(used)
      const line = (l: { title: string; detail: string[]; ok: boolean }) =>
        ctx
          .need<{ write: (l: { title: string; detail: string; plugin?: string; member?: string; ok?: boolean }) => Promise<void> }>("activity")
          ?.write({ title: l.title, detail: [p.title, "Account", whose, ...(r.label ? [`label ${r.label}`] : []), ...(passName ? [`through ${passName}`] : []), ...l.detail].join(" · "), plugin: p.name, ...(person ? { member: person.id } : {}), ok: l.ok })
          .catch(() => {})
      // Cut off (the service, the member, or the member whose login it is): refused, and written down.
      const no = await stopped(r, person)
      if (no) {
        await line({ title: `${who.replace(/,$/, "")} was refused ${used}`, detail: ["cut off"], ok: false })
        throw new Refusal("not_allowed", no, { account: r.name, cutOff: true })
      }
      const a = await vault().use({ handle, plugin: p.name, who: who.replace(/,$/, ""), method: init.method, url, headers: init.headers, body: init.body })
      let address = url
      try {
        const u = new URL(url)
        address = `${u.host}${u.pathname}`
      } catch {}
      await db().query("insert into uses (account, member, via, plugin, address, result, for_member, label, pass, pass_name) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)", [handle, person?.id ?? null, via ?? null, p.name, address.slice(0, 500), a.ok ? String(a.status) : a.error, r.for_member, r.label, pass?.id ?? null, passName ?? null])
      // Every use is one Activity line: who (or whose agent, or which trigger), whose login and which label, the
      // agent pass, plugin, address, time, result.
      await line({ title: `${who} used ${used}`, detail: [address.slice(0, 200), a.ok ? `answered ${a.status}` : a.message], ok: a.ok && a.status < 400 })
      if (!a.ok) {
        if (a.error === "needs_sign_in") {
          void sync()
          throw new Refusal("needs_sign_in", a.message, { account: r.name, link: `${ctx.address()}${settingsLink(r.id)}` })
        }
        throw new Refusal(a.error === "bad_input" ? "bad_input" : a.error === "not_allowed" ? "not_allowed" : "failed", a.message)
      }
      if (a.state !== "connected") void sync()
      const empty = [101, 103, 204, 205, 304].includes(a.status)
      return new Response(empty ? null : Buffer.from(a.body, "base64"), { status: a.status < 200 ? 200 : a.status, headers: a.headers })
    }

    ctx.onCheck((p) => {
      const out: string[] = []
      const m = manifestOf(p)
      for (const f of wrapFiles(p.dir)) out.push(...readWrap(p.dir, f, m?.accounts ?? []).problems)
      for (const a of m?.accounts ?? []) if (!/^[a-z][a-z0-9-]{0,39}$/.test(a)) out.push(`plugin.json: the account "${a}" is not a name: lower case letters, digits and dashes.`)
      for (const k of Object.keys(m?.keys ?? {})) if (!m?.accounts?.includes(k)) out.push(`plugin.json: "keys" says how to add "${k}", which is not in "accounts". Add it there too.`)
      return out
    })

    // ---------- what people see and do ----------

    const view = async (r: Row, me: Person) => {
      const used = usedBy(r.name).map((p) => p.title)
      const mine = r.for_member === me.id
      const forWhom = !r.for_member ? "For everyone" : mine ? "Only you" : `Only ${(await nameOf(r.for_member)).split(" ")[0]}`
      const line = [forWhom, used.length ? `used by ${words(used)}` : "no plugin uses it yet", ...(r.for_member && !mine ? ["you see that it exists, never what is in it"] : [])].join(" · ")
      return {
        id: r.id,
        name: r.name,
        ...(r.label ? { label: r.label } : {}),
        title: r.title,
        kind: r.kind,
        line,
        state: r.state,
        ...(r.why && r.state === "again" ? { why: r.why } : {}),
        // Signing in again: the person it is for; for everyone's, the owner and admins.
        maySignIn: r.for_member ? mine : isAdmin(me),
        mayRemove: mine || isAdmin(me),
      }
    }

    const may = (me: Person) => {
      if (me.role === "Guest") throw new Refusal("not_allowed", `Guests have no accounts here. Ask an admin.`)
    }

    const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({ type: "object", properties, required })

    ctx.tool("list", {
      does: "View",
      about: "The accounts you may see: each one's name, who it is for, which plugins use it, and whether it is signed in. Never a key.",
      run: async (_i, tc) => {
        may(tc.person)
        await sync()
        const all = await rows()
        const seen = isAdmin(tc.person) ? all : all.filter((r) => r.for_member === tc.person.id)
        // Pasted keys the plugins here name in plugin.json's keys: each one's Add key page (/settings/accounts/key).
        const keys = new Map<string, { name: string; title: string; usedBy: string[] }>()
        for (const p of ctx.plugins()) {
          const m = manifestOf(p)
          for (const [name, d] of Object.entries(m?.keys ?? {})) {
            if (!m?.accounts?.includes(name)) continue
            const k = keys.get(name) ?? { name, title: d.title.slice(0, 80), usedBy: [] }
            k.usedBy.push(m.title ?? p.name)
            keys.set(name, k)
          }
        }
        const shared = (name: string) => all.find((r) => r.name === name && !r.for_member && !r.label)
        const accounts = await Promise.all(seen.map(async (r) => ({ ...(await view(r, tc.person)), ...(keys.has(r.name) && !r.for_member && !r.label && r.kind === "key" ? { key: r.name } : {}) })))
        const missing = [...keys.values()].filter((k) => !shared(k.name))
        return { accounts, missing, mayAddForEveryone: isAdmin(tc.person), minutes: LINK_MINUTES }
      },
    })

    /** Add an account record and make its sign-in link: the add tool, and Services adding a service. */
    const addAccount = async (i: AddInput, person: Person) => {
    may(person)
    const forMe = i.for === "me" || (!i.for && !isAdmin(person))
    if (!forMe && !isAdmin(person)) throw new Refusal("not_allowed", "Only owners and admins add an account for everyone. Add your own with for: me.")
    const title = String(i.title).trim().slice(0, 80)
    const name = String(i.name ?? title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^[^a-z]+|-+$/g, "")
      .slice(0, 40)
    if (!title || !name) throw new Refusal("bad_input", "Give the account a title, like Bookkeeping.")
    let service: URL
    try {
      service = new URL(String(i.address))
      if (!/^https?:$/.test(service.protocol)) throw new Error()
    } catch {
      throw new Refusal("bad_input", `"${i.address}" is not a service's address: it starts with https://.`)
    }
    const forMember = forMe ? person.id : ""
    const label = String(i.label ?? "")
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30)
    if (await db().one("select 1 from accounts where name = $1 and for_member = $2 and label = $3", [name, forMember, label])) throw new Refusal("bad_input", `There is a ${name} account${label ? ` labelled "${label}"` : ""} ${forMe ? "of yours" : "for everyone"} already. Sign in to it again, remove it first, or give this one a label (like "work").`)
    const allow = Array.isArray(i.addresses) && i.addresses.length ? i.addresses.map((a: unknown) => String(a).toLowerCase().trim()).filter(Boolean) : [hostOf(service.href)]
    for (const a of allow) if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(a)) throw new Refusal("bad_input", `"${a}" is not an address a key may go to: a host, or host:port.`)
    const id = "acct_" + randomBytes(12).toString("base64url")
    const link = await vault().link({ handle: id, kind: i.kind, title, service: service.href, allow, header: i.header, scope: i.scope, authorize: i.authorize, token: i.token, clients: await sharesAppWith(i.kind, name, forMember, id, [...(i.shareWith ?? []), ...(await familyOf(name))]), mark: business(), address: ctx.address() })
    await db().query("insert into accounts (id, name, title, kind, for_member, service, allow, made_by, label) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)", [id, name, title, i.kind, forMember, service.href, JSON.stringify(allow), person.id, label])
    await remember([name])
    return { id, name, title, ...(label ? { label } : {}), link: link.link, endsAt: link.endsAt, message: `Open this link in your browser to sign in to ${title}. It works once, for ${LINK_MINUTES} minutes. Plugins name it as "${name}"${label ? `; a call picks this one as "${label}"` : ""}.` }
    }

    ctx.tool("add", {
      does: "Edit",
      activity: (i: any, r: any) => `added the account ${r?.title ?? i.title}${i.for === "me" ? " for themselves" : ""}`,
      about:
        "Add an account and get its sign-in link, for the person to open in the browser (single use, 30 minutes): never ask for a key in the chat. kind: key (a pasted key), server (a tool server's own sign-in), app (the business's own app entry at a service). name is what plugins call it in plugin.json. Only owners and admins add one for everyone.",
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: "What people call it: Bookkeeping." },
          label: { type: "string", description: 'For several accounts of one kind (five Google accounts): this one\'s label, like "work". A call picks one by it.' },
          name: { type: "string", description: "What plugins call it in plugin.json: bookkeeping. From the title when left out." },
          kind: { type: "string", enum: KINDS },
          address: { type: "string", description: "The service's address: its API, or its tool server's address." },
          for: { type: "string", enum: ["everyone", "me"], description: "Everyone at the business, or only you. Owners and admins: everyone when left out." },
          addresses: { type: "array", items: { type: "string" }, description: "The hosts the key may be used toward (host or host:port). The service's own host when left out." },
          header: { type: "string", description: "For a pasted key: the header it goes in, with {key} where it goes. Authorization: Bearer {key} when left out." },
          scope: { type: "string", description: "For a sign-in at the service: the rights asked for." },
          authorize: { type: "string", description: "For an app entry: where the service signs people in, when it does not say so itself." },
          token: { type: "string", description: "For an app entry: where it hands over the sign-in, when it does not say so itself." },
        },
        required: ["title", "kind", "address"],
      },
      run: (i: any, tc) => addAccount(i, tc.person),
    })

    /** The plugin that says how a pasted-key account is added (its plugin.json's keys), and how. */
    const keyDef = (name: string): { p: PluginInfo; d: KeyDef } | undefined => {
      for (const p of ctx.plugins()) {
        const m = manifestOf(p)
        const d = m?.keys?.[name]
        if (d && m?.accounts?.includes(name)) return { p, d }
      }
      return undefined
    }

    // A plugin's screen takes a key in place (the kit's AddKey): an owner or admin gets a one-time form address, and
    // the screen posts the key there, straight to the vault. Where the key may go is what the plugin's plugin.json
    // says, never the caller. Only owners and admins add one: a member asks one of them.
    ctx.tool("key", {
      does: "Edit",
      activity: (_i: any, r: any) => `started adding the ${r?.title ?? "an account's"} key`,
      about: "Start adding the key of an account a plugin names with its plugin.json's keys, for everyone: an owner or admin gets a one-time form address (30 minutes) that their own screen posts the key to, straight to the vault; a member asks an owner or admin to. Never put a key in the chat: the screen's Add key takes it.",
      input: obj({ name: { type: "string", description: "The account's name, as the plugin's plugin.json names it: blitz." } }),
      run: async (i: any, tc) => {
        may(tc.person)
        const name = String(i?.name ?? "")
        const got = keyDef(name)
        if (!got) throw new Refusal("bad_input", `No plugin here says how to add the account "${name}": its plugin.json's "keys".`)
        const { d } = got
        const title = d.title.slice(0, 80)
        const service = new URL(d.address)
        const allow = d.addresses?.length ? d.addresses.map((a) => a.toLowerCase()) : [hostOf(service.href)]
        const admin = isAdmin(tc.person)
        if (!admin) throw new Refusal("not_allowed", `An owner or admin adds the ${title} key: ask one of them.`)
        let r = await db().one<Row>("select * from accounts where name = $1 and for_member = '' and label = ''", [name])
        if (!r) {
          const id = "acct_" + randomBytes(12).toString("base64url")
          await db().query("insert into accounts (id, name, title, kind, for_member, service, allow, made_by, label) values ($1, $2, $3, 'key', '', $4, $5::jsonb, $6, '')", [id, name, title, service.href, JSON.stringify(allow), tc.person.id])
          await remember()
          r = (await row(id))!
        } else if (r.kind !== "key") throw new Refusal("bad_input", `The account "${name}" here is a ${r.kind}, not a pasted key: sign in to it in Settings, Accounts.`)
        // Through an agent (a chat app's view is one) a missing key is added, never a working one replaced.
        if (r.state === "connected" && tc.via !== "person") throw new Refusal("not_allowed", `${title} has a key already. Replace it in ${business()}'s own web app.`)
        const link = await vault().link({ handle: r.id, kind: "key", title, service: service.href, allow, header: d.header, mark: business(), address: ctx.address() })
        if (r.title !== title || r.service !== service.href || JSON.stringify(r.allow) !== JSON.stringify(allow)) await db().query("update accounts set title = $2, service = $3, allow = $4::jsonb where id = $1", [r.id, title, service.href, JSON.stringify(allow)])
        return { id: r.id, title, form: link.link, endsAt: link.endsAt, host: hostOf(service.href), hosts: allow, ...(d.from ? { from: d.from } : {}), replaces: r.state === "connected" }
      },
    })

    ctx.tool("again", {
      does: "Edit",
      activity: () => "made a new sign-in link for an account",
      about: "A new sign-in link for an account that needs sign-in again (or was never signed in): single use, 30 minutes, opened in the browser.",
      input: obj({ id: { type: "string" } }),
      run: async (i: any, tc) => {
        may(tc.person)
        const r = await row(i.id)
        if (!r || (r.for_member && r.for_member !== tc.person.id && !isAdmin(tc.person))) throw new Refusal("bad_input", "There is no such account.")
        if (r.for_member ? r.for_member !== tc.person.id : !isAdmin(tc.person)) throw new Refusal("not_allowed", r.for_member ? `Only ${await nameOf(r.for_member)} signs in to their own account.` : "Only owners and admins sign in to an account for everyone.")
        const link = await vault().link({ handle: r.id, kind: r.kind, title: r.title, service: r.service, allow: r.allow, clients: await sharesAppWith(r.kind, r.name, r.for_member, r.id, await familyOf(r.name)), mark: business(), address: ctx.address() })
        return { id: r.id, link: link.link, endsAt: link.endsAt, message: `Open this link in your browser to sign in to ${r.title} again. It works once, for ${LINK_MINUTES} minutes.` }
      },
    })

    ctx.tool("check", {
      does: "View",
      about: "Who an account is signed in as at its service (its email, name or login), when a plugin's wraps file names a check address for it. Never the key.",
      input: obj({ id: { type: "string", description: "The account's id, from list." } }),
      run: async (i: any, tc) => {
        may(tc.person)
        const r = await row(i.id)
        if (!r || (r.for_member && r.for_member !== tc.person.id && !isAdmin(tc.person))) throw new Refusal("bad_input", "There is no such account.")
        if (r.state !== "connected") return { id: r.id, title: r.title, state: r.state, signedInAs: null, message: `${r.title} is not signed in.` }
        // The check address a plugin's wraps file names for this account.
        let check: { url: string; p: PluginInfo } | undefined
        for (const p of usedBy(r.name)) {
          for (const f of wrapFiles(p.dir)) {
            const w = readWrap(p.dir, f, manifestOf(p)?.accounts ?? []).wrap
            if (w?.account === r.name && w.check) check = { url: w.check, p }
          }
        }
        if (!check) return { id: r.id, title: r.title, state: r.state, signedInAs: null, message: `No plugin names a check address for ${r.title} (a wraps file's "check"), so who it is signed in as is not known here.` }
        const a = await sendAs(check.p, r.id, check.url, { method: "GET", headers: { accept: "application/json" } }, tc.person, tc.via)
        const j: any = await a.json().catch(() => ({}))
        const pick = (o: any): string | undefined => {
          if (!o || typeof o !== "object") return undefined
          for (const k of ["email", "user", "login", "name", "username", "preferred_username"]) if (typeof o[k] === "string" && o[k]) return o[k]
          for (const v of Object.values(o)) {
            const got = typeof v === "object" ? pick(v) : undefined
            if (got) return got
          }
          return undefined
        }
        const who = a.ok ? pick(j) : undefined
        return { id: r.id, title: r.title, state: r.state, signedInAs: who ?? null, message: who ? `${r.title} is signed in as ${who}.` : `${new URL(check.url).host} answered ${a.status} without saying who.` }
      },
    })

    ctx.tool("remove", {
      does: "Delete",
      activity: (_i: any, r: any) => `removed the account ${r?.removed ?? "an account"}`,
      about: "Remove an account: the vault forgets its key, and plugins that use it stop being able to.",
      input: obj({ id: { type: "string" } }),
      run: async (i: any, tc) => {
        may(tc.person)
        const r = await row(i.id)
        if (!r || (r.for_member && r.for_member !== tc.person.id && !isAdmin(tc.person))) throw new Refusal("bad_input", "There is no such account.")
        if (!r.for_member && !isAdmin(tc.person)) throw new Refusal("not_allowed", "Only owners and admins remove an account for everyone.")
        await vault().remove(r.id)
        await db().query("delete from accounts where id = $1", [r.id])
        await remember([r.name])
        return { removed: r.title, message: `${r.title} is removed. Change its key at ${new URL(r.service).host} too if it should stop working there.` }
      },
    })

    // ---------- the switches, and each member's own logins ----------

    const connection = () => ctx.need<ConnectionApi>("connection")
    const admins = (me: Person) => {
      if (!isAdmin(me)) throw new Refusal("not_allowed", "Only owners and admins change this.")
    }

    ctx.tool("controls", {
      does: "View",
      about: "Each service's switches (own logins only; cut off) and the members whose logins are cut off: owners and admins.",
      run: async (_i, tc) => {
        admins(tc.person)
        const all = await rows()
        const set = new Map((await db().query<Service>("select name, own_only, off from services")).map((x) => [x.name, x]))
        const names = [...new Set([...all.map((r) => r.name), ...set.keys()])].sort()
        const services = names.map((name) => {
          const of = all.filter((r) => r.name === name)
          return { name, title: of.find((r) => !r.for_member)?.title ?? of[0]?.title ?? name, shared: of.filter((r) => !r.for_member).length, own: of.filter((r) => r.for_member).length, ownOnly: !!set.get(name)?.own_only, off: !!set.get(name)?.off }
        })
        const cut = await Promise.all((await db().query<{ member: string; by: string; at: string }>("select member, by, at from cut_members order by at")).map(async (c) => ({ member: c.member, name: await nameOf(c.member), by: await nameOf(c.by), at: new Date(c.at).toISOString() })))
        return { services, cut }
      },
    })

    ctx.tool("set_service", {
      does: "Edit",
      about: "A service's switches, by the name plugins call it (owners and admins): ownOnly, a member's call uses only their own login, never the shared one; off, cut it off: no login of it is used, for anyone, until it is turned on again.",
      input: obj({ name: { type: "string" }, ownOnly: { type: "boolean" }, off: { type: "boolean" } }, ["name"]),
      activity: (i: any) => [i.off === true ? `cut off ${i.name}` : i.off === false ? `turned ${i.name} on again` : "", i.ownOnly === true ? `set ${i.name} to own logins only` : i.ownOnly === false ? `let ${i.name} use the shared login again` : ""].filter(Boolean).join(" and ") || `looked at ${i.name}'s switches`,
      run: async (i: any, tc) => {
        admins(tc.person)
        const name = String(i?.name ?? "")
        if (!(await db().one("select 1 from accounts where name = $1", [name])) && !(await serviceOf(name))) throw new Refusal("bad_input", `There is no account called "${name}" here.`)
        const was = (await serviceOf(name)) ?? { name, own_only: false, off: false }
        const ownOnly = typeof i.ownOnly === "boolean" ? i.ownOnly : was.own_only
        const off = typeof i.off === "boolean" ? i.off : was.off
        await db().query("insert into services (name, own_only, off, changed_by, changed_at) values ($1, $2, $3, $4, now()) on conflict (name) do update set own_only = $2, off = $3, changed_by = $4, changed_at = now()", [name, ownOnly, off, tc.person.id])
        return { name, ownOnly, off, message: off ? `${name} is cut off: no login of it is used until it is turned on again.` : ownOnly ? `${name} takes only each member's own login.` : `${name} is on.` }
      },
    })

    ctx.tool("cut", {
      does: "Edit",
      about: "Cut off a member's logins and agent passes at once (off: true): none of their calls uses a login, no login of theirs is used, and every agent link, app sign-in and key of theirs ends. off: false turns their logins on again (owners and admins); passes are made anew. A member may cut themselves off.",
      input: obj({ member: { type: "string", description: "The member's id." }, off: { type: "boolean" } }),
      activity: (i: any, r: any) => (i.off ? `cut off ${r?.name ?? "a member"}'s logins and agent passes` : `turned ${r?.name ?? "a member"}'s logins on again`),
      run: async (i: any, tc) => {
        may(tc.person)
        const member = String(i?.member ?? "")
        const self = member === tc.person.id
        const them = await people()?.person(member)
        if (!them) throw new Refusal("bad_input", "There is no such member.")
        if (!isAdmin(tc.person) && !(self && i.off === true)) throw new Refusal("not_allowed", self ? "An owner or admin turns your logins on again." : "Only owners and admins cut off a member.")
        if (them.role === "Owner" && !self) throw new Refusal("not_allowed", "Nobody cuts off the owner but the owner.")
        if (them.role === "Admin" && !self && tc.person.role !== "Owner") throw new Refusal("not_allowed", "Only the owner cuts off an admin.")
        if (i.off === true) {
          await db().query("insert into cut_members (member, by) values ($1, $2) on conflict (member) do nothing", [member, tc.person.id])
          const ended = (await connection()?.cutOff(member)) ?? { links: 0 }
          return { name: them.name, off: true, linksEnded: ended.links, message: `${them.name}'s logins are cut off, and every agent link, app sign-in and key of theirs has ended.` }
        }
        await db().query("delete from cut_members where member = $1", [member])
        return { name: them.name, off: false, message: `${them.name}'s logins work again. Their agents sign in anew: the old links and keys stay ended.` }
      },
    })

    ctx.tool("mine", {
      does: "View",
      about: "Your own logins: each one's state, and which agents and passes used it (with when), or are set to use it. Remove one with remove.",
      run: async (_i, tc) => {
        may(tc.person)
        await sync()
        const own = await db().query<Row>("select id, name, title, kind, for_member, service, allow, state, why, made_by, label from accounts where for_member = $1 order by title, label", [tc.person.id])
        const passes = (await connection()?.passes(tc.person.id)) ?? []
        const logins = []
        for (const r of own) {
          const used = await db().query<{ pass: string | null; name: string | null; via: string | null; at: string; count: string | number }>(
            "select pass, coalesce(pass_name, '') as name, via, max(at) as at, count(*) as count from uses where account = $1 group by pass, coalesce(pass_name, ''), via order by max(at) desc limit 20",
            [r.id],
          )
          const svc = await serviceOf(r.name)
          logins.push({
            id: r.id,
            name: r.name,
            title: r.title,
            ...(r.label ? { label: r.label } : {}),
            state: r.state,
            ...(svc?.off ? { off: true } : {}),
            usedBy: used.map((u) => ({ pass: u.name || (u.via === "agent" ? "An agent" : u.via === "person" || !u.via ? "You, in the web app" : u.via), at: new Date(u.at).toISOString(), times: Number(u.count) })),
            setFor: passes.filter((l) => r.label && l.runsAs[r.name] === r.label).map((l) => l.name),
          })
        }
        return { logins, cut: await isCut(tc.person.id), passes: passes.map((l) => l.name) }
      },
    })

    // A member who leaves takes their own accounts with them.
    people()?.onRemoved(async (id) => {
      for (const r of await db().query<Row>("select * from accounts where for_member = $1", [id])) {
        await vaultClient()
          ?.remove(r.id)
          .catch(() => undefined)
        await db().query("delete from accounts where id = $1", [r.id])
      }
      await db().query("delete from cut_members where member = $1", [id])
      await remember()
    })

    ctx.provide("accounts", {
      audit: async () =>
        (await rows()).map((r) => {
          const service = hostOf(r.service)
          return { id: r.id, name: r.name, ...(r.label ? { label: r.label } : {}), title: r.title, kind: r.kind, forMember: r.for_member || null, state: r.state, service, hosts: r.allow, outside: r.allow.filter((h) => h !== service), usedBy: usedBy(r.name).map((p) => p.name) }
        }),
      missing: (names) => names.filter((n) => !known.has(n)).map((n) => `the account "${n}"`),
      revoke: async () => {
        // The states as the vault has them now (one signed in a moment ago is told about too).
        await sync()
        const wiped = await vault().revoke()
        const all = await rows()
        await db().query("update accounts set state = 'again', why = 'Wiped by revoke.'")
        const out: { title: string; where: string; forWhom: string }[] = []
        for (const r of all) {
          if (r.state === "connected") await askAgain(r)
          out.push({ title: r.title, where: r.kind === "key" ? `change its key at ${new URL(r.service).host}` : `take back the access given to ${business()} at ${new URL(r.service).host}`, forWhom: r.for_member ? await nameOf(r.for_member) : "everyone" })
        }
        // A handle the vault held that Singular has no record of still gets its line.
        for (const w of wiped) if (!all.some((r) => r.id === w.handle)) out.push({ title: w.title, where: `change its key at ${new URL(w.service).host}`, forWhom: "unknown" })
        return out
      },
      sync,
      add: (i, person) => addAccount(i, person),
      records: async () => (await rows()).map((r) => ({ id: r.id, name: r.name, title: r.title, kind: r.kind, forMember: r.for_member, label: r.label, state: r.state, service: r.service })),
      pick: async (name, person, label, call) => {
        const r = await chosen(name, person, label, call)
        if (!r) throw new Refusal("needs_sign_in", `There is no ${name} account here yet. Add it in Settings, Services.`, { account: name, link: `${ctx.address()}/settings/services` })
        if (r.state !== "connected") throw new Refusal("needs_sign_in", `${r.title} needs sign-in again. Sign in in Settings, Accounts.`, { account: name, link: `${ctx.address()}${settingsLink(r.id)}` })
        return { id: r.id, title: r.title }
      },
      send: (handle, url, init, by) => sendAs(by.plugin, handle, url, init, by.person, by.via, by.trigger, by.pass),
      onChanged: (plugin, fn) => void changes.set(plugin, fn),
      usesAlso: (plugin, names) => void also.set(plugin, names),
    } satisfies AccountsApi)

    ctx.onLoad(async (p) => {
      if (p.name === "accounts") await remember()
    })

    // The sign-in link's pages are the vault's: here (dev, and a Singular without the web proxy in front) they are
    // passed through untouched. The real one's web proxy sends /_vault/ straight to the vault.
    ctx.route("/_vault/", async (req, res, url) => {
      const v = process.env.SINGULAR_VAULT
      if (!v) return false
      // Only the path and query go on, always to the vault.
      const target = new URL(`${url.pathname}${url.search}`, v)
      const headers = { ...req.headers }
      delete headers.cookie
      delete headers.authorization
      headers.host = target.host
      await new Promise<void>((resolve) => {
        const up = http.request(target, { method: req.method, headers }, (r) => {
          res.writeHead(r.statusCode ?? 502, r.headers)
          r.pipe(res).on("finish", resolve)
        })
        up.on("error", () => {
          if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" })
          res.end("The vault did not answer.")
          resolve()
        })
        req.pipe(up)
      })
      return true
    })
  },
})

const labels = (rs: { label: string }[]) => rs.map((r) => (r.label ? `"${r.label}"` : "one with no label")).join(", ")
