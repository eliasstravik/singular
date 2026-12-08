// Services: an outside service added at runtime, with no file in the repo. An owner or admin adds one for everyone,
// a member for themselves: from the catalog (one pick, one sign-in) or by its address (a tool server, an API's
// description, or a GraphQL API). An API signs in with a key, or with the business's own app entry at the service (its
// sign-in and token addresses given here, kept for every further account of it; the vault renews its sign-in). Its sign-ins are Accounts' records named like the service, each for everyone or one member, labelled
// when there are several ("gmail:work"); the vault holds every key. Its tools are services.<name>_<tool>: read once
// someone signs in (and kept, so they stay while the service does not answer), shown only to the people who hold one
// of its accounts, and every call goes through the vault as the person calling.
import { brand } from "../../src/brand.ts"
import { type Db, type Does, DOES, type Person, plugin, type PluginInfo, Refusal, type Schema, type ToolDef } from "../../src/index.ts"
import { hostOf, type Kind, KINDS, LINK_MINUTES } from "../../src/keys.ts"
import type { AccountsApi } from "../accounts/index.ts"
import { callApi, type Listed, readApi, ToolServer, toolsOfSpec } from "../accounts/wraps.ts"
import { vaultClient } from "../../src/vault.ts"
import { CATALOG, type CatalogEntry, entry, familyOf } from "./catalog.ts"
import { callGraphql, INTROSPECTION, toolsOfGraphql } from "./graphql.ts"

/** Where an API signs in with the business's own app entry, and the rights it asks for. */
type SignIn = { authorize: string; token: string; scope?: string }
type Row = { name: string; title: string; catalog: string; way: "server" | "api" | "graphql"; address: string; api: string | null; labels: Record<string, Does>; tools: { base: string; tools: Listed[] } | null; listed_at: string | null; problem: string | null; made_by: string; sign_in: SignIn | null }

const isAdmin = (p: Person) => p.role === "Owner" || p.role === "Admin"
/** A service's name: lower case letters and digits, as its tools' names start with it. */
const NAME = /^[a-z][a-z0-9]{0,29}$/
const nameOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .replace(/^[^a-z]+/, "")
    .slice(0, 30)

export default plugin({
  start(ctx) {
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const accounts = (): AccountsApi => {
      const a = ctx.need<AccountsApi>("accounts")
      if (!a) throw new Refusal("failed", `Services needs Accounts: add base:accounts to ${brand.config}.`)
      return a
    }
    const me = (): PluginInfo => ctx.plugins().find((p) => p.name === "services")!
    const SELECT = "select name, title, catalog, way, address, api, labels, tools, listed_at, problem, made_by, sign_in from services"
    const rows = () => db().query<Row>(`${SELECT} order by title`)
    const row = (name: string) => db().one<Row>(`${SELECT} where name = $1`, [name])

    // Who holds an account of each service: '' is everyone's, else the member's id. Read again on every change.
    let holders = new Map<string, Set<string>>()
    let names: string[] = []
    const readHolders = async () => {
      names = (await db().query<{ name: string }>("select name from services")).map((r) => r.name)
      const next = new Map<string, Set<string>>()
      for (const r of await accounts().records()) {
        if (!names.includes(r.name)) continue
        const s = next.get(r.name) ?? new Set<string>()
        s.add(r.forMember)
        next.set(r.name, s)
      }
      holders = next
    }
    /** Whether this person sees a service's tools: a member (never a guest or a user) who holds one of its accounts. */
    const sees = (name: string, p: Person) => {
      if (p.kind === "user" || p.kind === "device" || p.role === "Guest") return false
      const h = holders.get(name)
      return !!h && (h.has("") || h.has(p.id))
    }

    // ---------- the tools of a service ----------

    const made = new Map<string, Set<string>>()
    const servers = new Map<string, ToolServer>()
    const unregister = (name: string) => {
      for (const t of made.get(name) ?? []) ctx.untool(t)
      made.delete(name)
      servers.delete(name)
    }

    /** What an answer of 200 that says it failed (Slack's { ok: false }) reads as. */
    const failed = (s: Row, v: unknown) => {
      const f = entry(s.catalog)?.okField
      if (f && v && typeof v === "object" && (v as any)[f] === false) throw new Refusal("failed", `${s.title} said: ${(v as any).error ?? "it failed"}.`)
      return v
    }

    const register = (s: Row) => {
      unregister(s.name)
      const listed = s.tools?.tools ?? []
      const base = s.tools?.base ?? ""
      const own = new Set<string>()
      const cat = entry(s.catalog)
      const add = (tool: string, def: ToolDef) => {
        const full = `${s.name}_${tool}`.slice(0, 90)
        if (own.has(full)) return
        own.add(full)
        ctx.tool(full, { ...def, shown: (p) => sees(s.name, p) })
      }
      // "as": which of several accounts, by its label, when the tool's own input has no field of that name.
      const withAs = (input: Schema | undefined): { input: Schema; asField: boolean } => {
        const i = (input ?? { type: "object" }) as Schema
        if (i.properties?.as) return { input: i, asField: false }
        return { input: { ...i, type: "object", properties: { ...(i.properties ?? {}), as: { type: "string", description: `Which ${s.title} account, by its label, when there are several ("work").` } } }, asField: true }
      }
      const through = (tc: any) => (handle: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => accounts().send(handle, url, init, { plugin: me(), person: tc.person, via: tc.via, trigger: tc.trigger, ...(tc.pass ? { pass: tc.pass } : {}) })
      const pick = async (given: Record<string, unknown> | undefined, asField: boolean, tc: any) => {
        const { as: label, ...rest } = (given ?? {}) as Record<string, unknown>
        const r = await accounts().pick(s.name, tc.person, (asField ? (label as string | undefined) : undefined) ?? tc.as?.[s.name])
        return { handle: r.id, input: asField ? rest : (given ?? {}) }
      }
      for (const t of listed) {
        const { input, asField } = withAs(t.input)
        add(t.name, {
          does: (s.labels[t.name] ?? t.does) as Does,
          ...(t.guessed && !s.labels[t.name] ? { guessed: true as const } : {}),
          about: `${t.about}${t.about.includes(s.title) ? "" : ` (${s.title})`}`,
          input,
          run: async (given, tc) => {
            const { handle, input } = await pick(given, asField, tc)
            if (s.way === "server") return failed(s, await new ToolServer(s.address, through(tc)).call(handle, t.remote, input))
            if (s.way === "graphql") return callGraphql(s.address, t, input as Record<string, any>, handle, through(tc))
            return failed(s, await callApi(base, t, input as Record<string, any>, handle, through(tc)))
          },
        })
      }
      // A catalog entry's own tools, made in code: they need no listing.
      for (const [tool, x] of Object.entries(cat?.extra ?? {})) {
        const { input, asField } = withAs(x.input)
        add(tool, {
          does: x.does,
          about: `${x.about} (${s.title})`,
          input,
          run: async (given, tc) => {
            const { handle, input } = await pick(given, asField, tc)
            const m = x.make(input as Record<string, any>)
            const url = s.address.replace(/\/$/, "") + m.path
            const r = await through(tc)(handle, url, { method: m.method, headers: { accept: "application/json", ...(m.body !== undefined ? { "content-type": "application/json" } : {}) }, ...(m.body !== undefined ? { body: Buffer.from(JSON.stringify(m.body)).toString("base64") } : {}) })
            const text = await r.text()
            if (r.status >= 300) throw new Refusal("failed", `${new URL(url).host} answered ${r.status}: ${text.slice(0, 500)}`)
            try {
              return failed(s, JSON.parse(text))
            } catch (e) {
              if (e instanceof Refusal) throw e
              return text
            }
          },
        })
      }
      made.set(s.name, own)
    }

    /** The labels a catalog entry's description sets on its own calls. */
    const specLabels = (cat: CatalogEntry | undefined): Record<string, Does> => {
      const out: Record<string, Does> = {}
      for (const item of Object.values(cat?.spec?.paths ?? {})) for (const o of Object.values<any>(item)) if (o?.operationId && o["x-does"]) out[o.operationId] = o["x-does"]
      return out
    }

    /**
     * Read a service's tools with one signed-in account (everyone's first), keep them, and make them. A service that
     * does not answer keeps the tools it gave last time; what went wrong is kept to show.
     */
    const refresh = async (name: string): Promise<Row | undefined> => {
      const s = await row(name)
      if (!s) return undefined
      const cat = entry(s.catalog)
      const all = (await accounts().records()).filter((r) => r.name === name && r.state === "connected").sort((a, b) => (a.forMember === "" ? -1 : 0) - (b.forMember === "" ? -1 : 0))
      const lister = all[0]
      const send = (handle: string, url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => accounts().send(handle, url, init, { plugin: me() })
      try {
        let listed: Listed[]
        let base = ""
        if (cat?.spec) {
          listed = toolsOfSpec(cat.spec, { labels: specLabels(cat) })
          base = s.address
        } else {
          if (!lister) {
            register(s)
            return s
          }
          if (s.way === "server") {
            let server = servers.get(name)
            if (!server) servers.set(name, (server = new ToolServer(s.address, send)))
            listed = await server.list(lister.id, { labels: s.labels })
          } else if (s.way === "graphql") {
            // The API describes itself (introspection), asked with the account's key.
            const r = await send(lister.id, s.address, { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ query: INTROSPECTION, operationName: "Describe" })).toString("base64") })
            const text = await r.text()
            let j: any
            try {
              j = JSON.parse(text)
            } catch {
              throw new Error(`${new URL(s.address).host} answered ${r.status}, not in JSON`)
            }
            if (!r.ok && !j?.data) throw new Error(`${new URL(s.address).host} answered ${r.status}${j?.errors?.[0]?.message ? `: ${j.errors[0].message}` : ""}`)
            listed = toolsOfGraphql(j, s.labels)
          } else {
            const api = await readApi("", { account: name, api: s.api!, base: s.address || undefined }, async (url) => {
              const r = await send(lister.id, url, { method: "GET", headers: { accept: "application/json" } })
              if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`)
              return r.text()
            })
            listed = api.tools
            base = api.base
          }
        }
        await db().query("update services set tools = $2::jsonb, listed_at = now(), problem = null where name = $1", [name, JSON.stringify({ base, tools: listed })])
      } catch (e: any) {
        await db().query("update services set problem = $2 where name = $1", [name, String(e?.message ?? e).slice(0, 500)])
      }
      const now = (await row(name))!
      register(now)
      return now
    }

    // After an account changes: who sees what, and a service whose first account just signed in reads its tools.
    let changing = Promise.resolve()
    const onChanged = (touched?: string[]) =>
      (changing = changing.then(async () => {
        await readHolders()
        const recs = await accounts().records()
        for (const s of await rows()) {
          if (touched && !touched.includes(s.name)) continue
          const connected = recs.some((r) => r.name === s.name && r.state === "connected")
          if (connected && (!s.tools || s.problem)) await refresh(s.name)
        }
      }).catch((e: any) => ctx.log(`services could not follow an account: ${e?.message ?? e}`)))

    ctx.onLoad(async (p) => {
      if (p.name !== "services") return
      accounts().onChanged("services", onChanged)
      accounts().usesAlso("services", () => names)
      await readHolders()
      for (const s of await rows()) register(s)
      // Read the tools again in the background: a tool server may have new ones.
      void (async () => {
        for (const s of await rows()) if (!entry(s.catalog)?.spec) await refresh(s.name).catch(() => undefined)
      })()
    })

    ctx.provide("services", { familyOf: (name: string) => familyOf(name) })

    // ---------- what people see and do ----------

    const may = (p: Person) => {
      if (p.role === "Guest" || p.kind === "user") throw new Refusal("not_allowed", "Guests add no services here. Ask an admin.")
    }

    /** How a tool server signs in (its own sign-in, the business's app entry, or a key), asked of the vault: the box's only way out. */
    const probe = async (address: string): Promise<{ kind: Kind; why: string }> => {
      const v = vaultClient()
      const p = v ? await v.probe(address).catch(() => undefined) : undefined
      const kind = p?.kind ?? "key"
      const host = hostOf(address)
      return { kind, why: kind === "server" ? `${host} has its own sign-in.` : kind === "app" ? `${host} signs in with an app entry the business makes there.` : `${host} names no sign-in: it takes a key.` }
    }
    /** The hosts an API's key may go to: its description's own, and where its calls go when the description says. */
    /** An API's sign-in with the business's app entry: the addresses given, else those it was added with. */
    const signInOf = (i: any, had?: SignIn): SignIn | undefined => {
      if (i.authorize === undefined && i.token === undefined && i.scope === undefined) return had
      const at = (v: unknown, what: string) => {
        try {
          const u = new URL(String(v ?? ""))
          if (!/^https?:$/.test(u.protocol)) throw new Error()
          return u.href
        } catch {
          throw new Refusal("bad_input", `${what} is an address starting with https://.`)
        }
      }
      if (i.authorize === undefined && i.token === undefined && had) return { ...had, ...(i.scope !== undefined ? { scope: String(i.scope) } : {}) }
      const scope = i.scope !== undefined ? String(i.scope).trim() : had?.scope
      return { authorize: at(i.authorize, "authorize (where the service signs people in)"), token: at(i.token, "token (where it hands over the sign-in)"), ...(scope ? { scope } : {}) }
    }
    const apiHosts = async (u: URL): Promise<string[]> => (await vaultClient()?.probe(u.href, true).catch(() => undefined))?.hosts ?? [hostOf(u.href)]

    const view = (s: Row, recs: Awaited<ReturnType<AccountsApi["records"]>>, p: Person) => {
      const own = recs.filter((r) => r.name === s.name && (r.forMember === "" || r.forMember === p.id || isAdmin(p)))
      const cat = entry(s.catalog)
      return {
        name: s.name,
        title: s.title,
        ...(cat ? { catalog: cat.id } : {}),
        way: s.way,
        address: s.address,
        tools: (made.get(s.name)?.size ?? 0) > 0 && sees(s.name, p) ? [...made.get(s.name)!].map((t) => `services.${t}`) : [],
        ...(s.problem ? { problem: s.problem } : {}),
        accounts: own.map((r) => ({ id: r.id, label: r.label, forWhom: r.forMember === "" ? "everyone" : r.forMember === p.id ? "you" : "a member", state: r.state })),
      }
    }

    ctx.tool("list", {
      does: "View",
      about: "The services added here (each one's accounts, whether they are signed in, and its tools you can call), and the catalog of ready ones to add.",
      run: async (_i, tc) => {
        may(tc.person)
        await accounts().sync()
        await readHolders()
        const recs = await accounts().records()
        const all = await rows()
        const services = all.filter((s) => isAdmin(tc.person) || holders.get(s.name)?.has("") || holders.get(s.name)?.has(tc.person.id)).map((s) => view(s, recs, tc.person))
        const catalog = CATALOG.map((e) => ({ id: e.id, title: e.title, about: e.about, ways: e.kinds, from: e.from, added: all.some((s) => s.name === e.id) }))
        return { services, catalog, mayAddForEveryone: isAdmin(tc.person), minutes: LINK_MINUTES }
      },
    })

    ctx.tool("add", {
      does: "Edit",
      activity: (i: any, r: any) => `added the service ${r?.title ?? i.title ?? i.catalog}${i.for === "me" ? " for themselves" : ""}`,
      about:
        "Add an outside service and get its sign-in link, for the person to open in the browser (single use, 30 minutes): never ask for a key in the chat. Pick one from the catalog (catalog: gmail, calendar, drive, slack, github, linear, notion, stripe, apify, brave), or give a tool server's address (server), an API description's address (api) or a GraphQL API's address (graphql). An API signs in with a key, or with the business's own app entry there: give its sign-in and token addresses (authorize, token) and the rights to ask for (scope); the app entry's ID and secret are typed on the vault's page, or taken from another service's (appFrom). A second account of a service it has already: give it a label (work, personal). Owners and admins add for everyone; anyone adds their own with for: me. Its tools are then services.<name>_<tool>.",
      input: {
        type: "object",
        properties: {
          catalog: { type: "string", description: "A ready service, by its id: services.list names them." },
          server: { type: "string", description: "A tool server's address (https://…/mcp), for one not in the catalog." },
          api: { type: "string", description: "An API description's address (OpenAPI, JSON), for one not in the catalog." },
          graphql: { type: "string", description: "A GraphQL API's address (where its calls go: https://…/graphql). One tool per query and mutation." },
          title: { type: "string", description: "What people call it, for one not in the catalog: Bookkeeping." },
          name: { type: "string", description: "Its name in tool names (lower case letters and digits). From the title when left out." },
          label: { type: "string", description: 'Which one of several of this service: "work", "personal".' },
          for: { type: "string", enum: ["everyone", "me"], description: "Everyone at the business, or only you. Owners and admins: everyone when left out." },
          kind: { type: "string", enum: KINDS, description: "How it signs in, when not the usual: key (a pasted key), server (the service's own sign-in), app (the business's own app entry there)." },
          header: { type: "string", description: "For a key: the header it goes in, with {key} where it goes. Authorization: Bearer {key} when left out." },
          authorize: { type: "string", description: "For an API that signs in with the business's app entry: where the service signs people in (https://…/authorize). Then kind is app." },
          token: { type: "string", description: "With authorize: where the service hands over the sign-in (https://…/token)." },
          scope: { type: "string", description: "With authorize: the rights asked for, as the service writes them." },
          appFrom: { type: "string", description: "With authorize: another service here whose app entry this one signs in with too (the same sign-in and token addresses), so its ID and secret are not typed again." },
        },
      },
      run: async (i: any, tc) => {
        may(tc.person)
        const person = tc.person
        let cat: CatalogEntry | undefined
        let name: string
        let kind: Kind
        let reason = ""
        let hosts: string[] | undefined
        let signIn: SignIn | undefined
        if (i.catalog) {
          cat = entry(String(i.catalog))
          if (!cat) throw new Refusal("bad_input", `There is no "${i.catalog}" in the catalog. It has: ${CATALOG.map((e) => e.id).join(", ")}.`)
          if (i.kind && !cat.kinds.includes(i.kind)) throw new Refusal("bad_input", `${cat.title} signs in with ${cat.kinds.join(" or ")}, not ${i.kind}.`)
          name = cat.id
          kind = i.kind ?? cat.kinds[0]!
          hosts = cat.addresses
          const s = await row(name)
          if (s && s.catalog !== cat.id) throw new Refusal("bad_input", `There is a service named "${name}" here already that is not ${cat.title}: remove it first.`)
          if (!s) await db().query("insert into services (name, title, catalog, way, address, made_by) values ($1, $2, $3, $4, $5, $6)", [name, cat.title, cat.id, cat.way, cat.address, person.id])
        } else {
          const given = String(i.server ?? i.api ?? i.graphql ?? "").trim()
          if (!given || [i.server, i.api, i.graphql].filter(Boolean).length > 1) throw new Refusal("bad_input", "Say what to add: catalog (a ready one), server (a tool server's address), api (an API description's address) or graphql (a GraphQL API's address).")
          let u: URL
          try {
            u = new URL(/^https?:\/\//.test(given) ? given : `https://${given}`)
            if (!/^https?:$/.test(u.protocol)) throw new Error()
          } catch {
            throw new Refusal("bad_input", `"${given}" is not an address: it starts with https://.`)
          }
          const title = String(i.title ?? "").trim().slice(0, 80) || u.hostname.replace(/^(www|api|mcp)\./, "").split(".")[0]!.replace(/^./, (c) => c.toUpperCase())
          name = nameOf(String(i.name ?? title))
          if (!NAME.test(name)) throw new Refusal("bad_input", `"${i.name ?? title}" makes no name: give a name of lower case letters and digits.`)
          if (entry(name) && !i.name) throw new Refusal("bad_input", `${entry(name)!.title} is in the catalog: add it with catalog: "${name}", or give this one another name.`)
          const way = i.server ? "server" : i.graphql ? "graphql" : "api"
          const s = await row(name)
          if (s && (s.way !== way || (way === "api" ? s.api : s.address) !== u.href)) throw new Refusal("bad_input", `There is a service named "${name}" here already, at another address: give this one another name.`)
          // The business's own app entry, signed in at the addresses given (kept from the first account of it).
          signIn = signInOf(i, s?.sign_in ?? undefined)
          const had = (await accounts().records()).find((r) => r.name === name)?.kind as Kind | undefined
          const asked = i.authorize !== undefined || i.token !== undefined
          if (way === "server") {
            const p = i.kind || had || signIn ? undefined : await probe(u.href)
            kind = i.kind ?? (asked ? "app" : (had ?? (signIn ? "app" : p!.kind)))
            reason = p?.why ?? ""
          } else {
            // An API: a key, or that app entry.
            kind = i.kind ?? (asked ? "app" : (had ?? (signIn ? "app" : "key")))
            hosts = way === "api" ? await apiHosts(u) : [hostOf(u.href)]
          }
          if (kind !== "app") signIn = undefined
          if (!s) await db().query("insert into services (name, title, catalog, way, address, api, made_by, sign_in) values ($1, $2, '', $3, $4, $5, $6, $7::jsonb)", [name, title, way, way === "api" ? "" : u.href, way === "api" ? u.href : null, person.id, signIn ? JSON.stringify(signIn) : null])
          else if (signIn && JSON.stringify(signIn) !== JSON.stringify(s.sign_in)) {
            if (!isAdmin(person)) throw new Refusal("not_allowed", `${s.title} signs in at its addresses already: only owners and admins change them.`)
            await db().query("update services set sign_in = $2::jsonb where name = $1", [name, JSON.stringify(signIn)])
          }
        }
        // Another service's app entry, used here too: one the person may see.
        let appFrom: string[] = []
        if (i.appFrom !== undefined) {
          const from = await row(nameOf(String(i.appFrom)))
          if (!from || !(await accounts().records()).some((r) => r.name === from.name && r.kind === "app" && (r.forMember === "" || r.forMember === person.id))) throw new Refusal("bad_input", `There is no service "${i.appFrom}" here that signs in with an app entry of ${i.for === "me" ? "yours or " : ""}everyone's.`)
          appFrom = [from.name]
        }
        const svc = (await row(name))!
        const address = svc.way === "api" ? (svc.api ?? svc.address) : svc.address
        try {
          const added = await accounts().add(
            {
              title: svc.title,
              name: svc.name,
              kind,
              address,
              ...(i.label ? { label: String(i.label) } : {}),
              ...(i.for ? { for: i.for } : {}),
              ...(hosts?.length ? { addresses: hosts } : {}),
              ...(kind === "key" && (i.header ?? cat?.header) ? { header: i.header ?? cat!.header } : {}),
              ...(kind === "app" && cat?.app ? { authorize: cat.app.authorize, token: cat.app.token, scope: cat.app.scope } : {}),
              ...(kind === "app" && !cat && signIn ? { authorize: signIn.authorize, token: signIn.token, ...(signIn.scope ? { scope: signIn.scope } : {}) } : {}),
              shareWith: [...familyOf(svc.name), ...appFrom],
            },
            person,
          )
          await readHolders()
          // A catalog API's tools are written here: they are there at once, for the people who hold an account.
          if (cat?.spec) await refresh(svc.name)
          const how = kind === "key" ? `paste its key there${cat ? ` (made at ${cat.from})` : ""}` : kind === "app" ? `type the business's app entry there once${cat ? ` (made at ${cat.from})` : ""}, then sign in` : "sign in there"
          return {
            name: svc.name,
            title: svc.title,
            kind,
            ...(added.label ? { label: added.label } : {}),
            link: added.link,
            endsAt: added.endsAt,
            message: `Open this link in your browser and ${how}. It works once, for ${LINK_MINUTES} minutes.${reason ? ` ${reason}` : ""} Then its tools are services.${svc.name}_<tool>${added.label ? `, with as: "${added.label}"` : ""}.`,
          }
        } catch (e) {
          // Nobody holds an account of a service just made: it goes again.
          if (!(await accounts().records()).some((r) => r.name === svc.name)) {
            await db().query("delete from services where name = $1", [svc.name])
            unregister(svc.name)
          }
          throw e
        }
      },
    })

    ctx.tool("refresh", {
      does: "View",
      about: "Read a service's tools again (a tool server that has new ones), with one of its signed-in accounts.",
      input: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      run: async (i: any, tc) => {
        may(tc.person)
        const s0 = await row(String(i.name))
        if (!s0 || !(isAdmin(tc.person) || sees(s0.name, tc.person))) throw new Refusal("bad_input", `There is no service "${i.name}".`)
        const s = (await refresh(s0.name))!
        return { name: s.name, tools: [...(made.get(s.name) ?? [])].map((t) => `services.${t}`), ...(s.problem ? { problem: s.problem } : {}), ...(!s.tools && !s.problem ? { message: `Nobody has signed in to ${s.title} yet.` } : {}) }
      },
    })

    ctx.tool("label", {
      does: "Edit",
      activity: (i: any) => `set what ${i.name}_${i.tool} does to ${i.does}`,
      about: "Say what one of a service's tools does, where the service did not say (View, Edit, Send, Spend or Delete): a read-only agent link reaches only View. Owners and admins.",
      input: { type: "object", properties: { name: { type: "string" }, tool: { type: "string", description: "The tool's name after the service's: list_issues." }, does: { type: "string", enum: DOES as unknown as string[] } }, required: ["name", "tool", "does"] },
      run: async (i: any, tc) => {
        if (!isAdmin(tc.person)) throw new Refusal("not_allowed", "Only owners and admins say what a service's tool does.")
        const s = await row(String(i.name))
        if (!s) throw new Refusal("bad_input", `There is no service "${i.name}".`)
        const tool = String(i.tool).replace(new RegExp(`^(services\\.)?${s.name}_`), "")
        if (!s.tools?.tools.some((t) => t.name === tool)) throw new Refusal("bad_input", `${s.title} has no tool "${tool}".`)
        await db().query("update services set labels = labels || $2::jsonb where name = $1", [s.name, JSON.stringify({ [tool]: i.does })])
        register((await row(s.name))!)
        return { tool: `services.${s.name}_${tool}`, does: i.does }
      },
    })

    ctx.tool("remove", {
      does: "Delete",
      activity: (i: any, r: any) => `removed ${r?.removed ?? i.name}`,
      about: "Remove a service's account (by its label when there are several) and its key in the vault; the service and its tools go with its last account. Your own, or for owners and admins any.",
      input: { type: "object", properties: { name: { type: "string" }, label: { type: "string", description: "Which one, when there are several." }, account: { type: "string", description: "Which one, by its account's id (services.list)." }, all: { type: "boolean", description: "Every account of it you may remove, and the service itself (owners and admins)." } }, required: ["name"] },
      run: async (i: any, tc) => {
        may(tc.person)
        const s = await row(String(i.name))
        if (!s) throw new Refusal("bad_input", `There is no service "${i.name}".`)
        const recs = (await accounts().records()).filter((r) => r.name === s.name && (r.forMember === tc.person.id || isAdmin(tc.person)))
        const gone = i.all ? recs : recs.filter((r) => (i.account === undefined || r.id === String(i.account)) && (i.label === undefined || r.label === String(i.label)))
        if (i.all && !isAdmin(tc.person)) throw new Refusal("not_allowed", "Only owners and admins remove a service for everyone.")
        if (!gone.length) throw new Refusal("bad_input", `You have no ${s.title} account${i.label ? ` labelled "${i.label}"` : ""} to remove.`)
        if (!i.all && gone.length > 1) throw new Refusal("bad_input", `There are several ${s.title} accounts: say which by its label (${gone.map((r) => r.label || "no label").join(", ")}).`)
        for (const r of gone) await ctx.call("accounts.remove", { id: r.id }, tc.person, { via: "person" })
        const left = (await accounts().records()).some((r) => r.name === s.name)
        if (!left) {
          await db().query("delete from services where name = $1", [s.name])
          unregister(s.name)
        }
        await readHolders()
        const label = gone.length === 1 && gone[0]!.label ? ` (${gone[0]!.label})` : ""
        return { removed: `${s.title}${label}`, service: left ? "kept" : "removed", message: `${s.title}${label} is removed${left ? "" : ", and its tools with it"}. Take back its access at ${hostOf(s.address || s.api!)} too if it should stop working there.` }
      },
    })
  },
})
