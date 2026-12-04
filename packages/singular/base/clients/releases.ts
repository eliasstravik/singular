// Builds handed over to the business's Singular. Signed-in team members can download them from /get/<name>.
import { serverText } from "../../src/i18n.ts"
import type http from "node:http"
import type { ClientFile } from "../../src/clients.ts"
import { type Db, type Person, type PluginCtx, Refusal } from "../../src/index.ts"
import { type PagesApi, sendState } from "../../src/page.ts"
import type { PeopleApi } from "../members/index.ts"

type Release = { id: string; client: string; version: string; platform: string; file: string; name: string; size: string; signature: string | null; notes: string | null; made_by: string; made_at: Date }

/** 1.2.10 is newer than 1.2.9: numbers compared part by part. */
export function newer(a: string, b: string): boolean {
  const pa = a.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0)
  const pb = b.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  return false
}

const PLATFORM = /^[a-z0-9][a-z0-9_-]{0,40}$/
const VERSION = /^\d+\.\d+\.\d+([.+-][0-9A-Za-z.-]+)?$/

export function releasesPart(
  ctx: PluginCtx,
  o: { db: () => Db; byName: (n: string) => ClientFile | undefined; approved: (c: ClientFile) => Promise<boolean>; mayManage: (p: Person) => void; files: () => { clients: ClientFile[] }; title: () => string; pages: () => PagesApi | undefined },
) {
  const filesOf = (person: Person) => (ctx.toolCtx("clients", person) as any).files as import("../../src/types.ts").Files
  const admin = (p: Person) => p.role === "Owner" || p.role === "Admin"

  ctx.tool("release", {
    does: "Edit",
    about: "Hand over a build of a client (CI can use a key limited to this): its version, platform, file name and size. Answers where to PUT the file, then call release_done.",
    input: {
      type: "object",
      properties: {
        client: { type: "string" },
        version: { type: "string", description: "1.4.2" },
        platform: { type: "string" },
        name: { type: "string", description: "The file's name, like Staff Desk_1.4.2_amd64.AppImage." },
        size: { type: "integer" },
        notes: { type: "string" },
      },
      required: ["client", "version", "platform", "name", "size"],
    },
    activity: (i: any) => `handed over ${i.client} ${i.version} for ${i.platform}`,
    run: async (i: any, c) => {
      o.mayManage(c.person)
      if (!admin(c.person)) throw new Refusal("not_allowed", "The owner or an admin (or CI with their key) hands over builds.")
      const x = o.byName(String(i.client))
      if (!x) throw new Refusal("bad_input", `There is no client "${i.client}".`)
      if (!VERSION.test(String(i.version))) throw new Refusal("bad_input", `"${i.version}" is not a version like 1.4.2.`)
      if (!PLATFORM.test(String(i.platform))) throw new Refusal("bad_input", `"${i.platform}" is not a platform like linux-x86_64 or android.`)
      const size = Number(i.size)
      if (!(size > 0 && size <= 2 * 1024 ** 3)) throw new Refusal("bad_input", "A build is from 1 byte to 2 GB.")
      const up = await c.files.uploadLink({ name: String(i.name).slice(0, 200), type: "application/octet-stream", maxBytes: size, seconds: 3600 })
      await o
        .db()
        .query(
          "insert into releases (id, client, version, platform, file, name, size, notes, made_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (client, version, platform) do update set file = excluded.file, name = excluded.name, size = excluded.size, notes = excluded.notes, made_at = now()",
          ["r_" + up.handle.slice(2, 20), x.name, String(i.version), String(i.platform), up.handle, String(i.name).slice(0, 200), size, i.notes ? String(i.notes).slice(0, 4000) : null, c.person.id],
        )
      return { handle: up.handle, upload: { url: up.url, method: up.method, headers: up.headers }, next: `PUT the file there, then clients.release_done({ handle: "${up.handle}" }).` }
    },
  })
  ctx.tool("release_done", {
    does: "Edit",
    about: "The build's file is sent (to release's upload address): keep it, checking its size. Then it shows in Settings, Clients and on /get/<client>.",
    input: { type: "object", properties: { handle: { type: "string" } }, required: ["handle"] },
    activity: false,
    run: async (i: any, c) => {
      o.mayManage(c.person)
      if (!admin(c.person)) throw new Refusal("not_allowed", "The owner or an admin hands over builds.")
      const r = await o.db().one<Release>("select * from releases where file = $1", [String(i.handle)])
      if (!r) throw new Refusal("bad_input", "There is no build waiting for that file.")
      const f = await c.files.done(r.file)
      return { client: r.client, version: r.version, platform: r.platform, size: f.size, download: `${ctx.address()}/get/${r.client}` }
    },
  })
  ctx.tool("releases", {
    does: "View",
    about: "The builds handed over for a client (or every client), newest first: version, platform, size, and the download page.",
    input: { type: "object", properties: { client: { type: "string" } } },
    run: async (i: any, c) => {
      o.mayManage(c.person)
      const rows = await o.db().query<Release>("select * from releases where ($1::text is null or client = $1) order by made_at desc limit 200", [i?.client ? String(i.client) : null])
      const out = []
      for (const r of rows) if (await filesOf(c.person).info(r.file)) out.push({ client: r.client, version: r.version, platform: r.platform, name: r.name, size: Number(r.size), signed: !!r.signature, at: new Date(r.made_at).toISOString(), download: `${ctx.address()}/get/${r.client}` })
      return out
    },
  })

  const mayGet = async (req: http.IncomingMessage): Promise<Person | undefined> => {
    const people = ctx.need<PeopleApi>("people")
    const member = await people?.who(req)
    if (!member || member.id === "outside" || (member.kind ?? "member") !== "member") return undefined
    return (await people?.admins())?.find((person) => person.role === "Owner")
  }
  const latest = async (client: string) => {
    const rows = await o.db().query<Release>("select * from releases where client = $1 order by made_at desc", [client])
    const by = new Map<string, Release>()
    for (const r of rows) if (!by.has(r.platform) || newer(r.version, by.get(r.platform)!.version)) by.set(r.platform, r)
    return by
  }
  ctx.route("/get", async (req, res, url) => {
    const m = /^\/get\/([a-z][a-z0-9-]{0,39})(?:\/(.*))?$/.exec(url.pathname)
    // A download button on the page posts its small form: GET and POST both download.
    if (!m || (req.method !== "GET" && req.method !== "POST")) return false
    const c = o.byName(m[1]!)
    if (!c || !(await o.approved(c))) return false
    const as = await mayGet(req)
    if (!as) {
      res.writeHead(303, { location: `/sign-in?next=${encodeURIComponent(url.pathname)}` })
      res.end()
      return true
    }
    const files = filesOf(as)
    const rest = m[2] ?? ""
    const dl = /^([a-z0-9][a-z0-9_-]{0,40})(?:\/([0-9A-Za-z.+%-]+))?$/.exec(rest)
    if (dl) {
      const by = await latest(c.name)
      const r = dl[2] ? (await o.db().one<Release>("select * from releases where client = $1 and platform = $2 and version = $3", [c.name, dl[1], decodeURIComponent(dl[2])])) : by.get(dl[1]!)
      const got = r ? await files.read(r.file) : undefined
      if (!r || !got) return false
      res.writeHead(200, { "content-type": "application/octet-stream", "content-length": got.data.length, "content-disposition": `attachment; filename="${r.name.replace(/["\\\r\n]/g, "_")}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" })
      res.end(got.data)
      return true
    }
    if (rest) return false
    const by = await latest(c.name)
    const rows = []
    for (const r of [...by.values()].sort((a, b) => a.platform.localeCompare(b.platform))) if (await files.info(r.file)) rows.push({ title: `${r.platform}: ${r.version}`, sub: `${r.name}, ${(Number(r.size) / 1024 / 1024).toFixed(1)} MB`, button: { action: `/get/${c.name}/${r.platform}`, label: serverText("server.releases.download") } })
    return sendState(res, { mark: o.title(), title: serverText("server.releases.get", { title: c.title }), lead: rows.length ? serverText("server.releases.newest") : serverText("server.releases.noBuild"), sections: [{ title: serverText("server.releases.builds"), rows, empty: serverText("server.releases.empty") }] }, 200, o.pages())
  })
}
