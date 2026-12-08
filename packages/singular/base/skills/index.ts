// Skills: the owner's own skills for agents, kept in the app's database and edited in the app (Settings, Skills) or by
// an agent through tools, not only in plugin folders. Each is a SKILL.md in the shared format agent apps use (a header
// with its name and when to use it, then the know-how), with any other text files beside it. The Agent connection
// serves them with the plugins' skills: search finds them, search({ read }) gives one whole, and each is an MCP
// resource (skill://<name>) and an entry of the skills extension. Every member reads them (not guests, nor users); the owner and
// admins (and their agents) add, change and remove them, since every agent follows what a skill says.
import { type Db, type Person, plugin, Refusal, type Schema } from "../../src/index.ts"
import { serverText } from "../../src/i18n.ts"
import { headerOf } from "../agent/skills.ts"

/** One of the owner's skills, whole. */
export type OwnSkill = { name: string; description: string; body: string; files: Record<string, string>; changedAt: string; changedBy: string | null; from?: string }

/** A place skills come from besides the app: a GitHub repo, a folder in it, a branch or tag, an account to read it. */
export type Source = { id: number; repo: string; folder: string; ref: string; account: string | null; syncedAt: string | null; commit: string | null; problem: string | null; skills: string[] }

/** What Skills offers the other plugins' code, as need("skills"): every skill, whole (the Agent connection serves them). */
export type SkillsApi = { all: () => Promise<OwnSkill[]> }

/** Names the connection keeps for its own skills and docs. */
export const KEPT = ["singular", "using-singular", "docs"]
export const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_TEXT = 512 * 1024
const MAX_FILES = 200
const MAX_DESCRIPTION = 1024

/** A SKILL.md's whole text: the header agent apps read, then the know-how. */
export function skillText(s: { name: string; description: string; body: string }): string {
  const line = /[:#"'\n]|^\s|\s$/.test(s.description) ? JSON.stringify(s.description.replace(/\s+/g, " ")) : s.description
  return `---\nname: ${s.name}\ndescription: ${line}\n---\n\n${s.body.replace(/^\n+/, "")}`
}

/** A SKILL.md given whole (its own header) taken apart: name, description and the rest. */
export function splitSkill(text: string): { name?: string; description?: string; body: string } {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(text)
  if (!m) return { body: text }
  const h = headerOf(text)
  return { name: h.name, description: h.description, body: text.slice(m[0].length).replace(/^\s*\n/, "") }
}

/** Why a file's path inside a skill's folder is not one, or undefined. */
export function badPath(p: string): string | undefined {
  const parts = p.split("/")
  if (!p || p.length > 300 || p.includes("\0") || p.includes("\\") || p.startsWith("/") || parts.some((x) => !x || x === "." || x === ".." || x.startsWith("."))) return serverText("server.skills.badPath", { path: p })
  if (p === "SKILL.md") return serverText("server.skills.skillMdIsTheSkill")
  return undefined
}


/** "owner/repo", or "owner/repo/folder": how a source reads. */
export const sourceName = (o: { repo: string; folder: string }) => (o.folder ? `${o.repo}/${o.folder}` : o.repo)

/** Where GitHub's API answers: a stand-in on 127.0.0.1 in tests. */
const githubApi = () => (process.env.SINGULAR_GITHUB_API || "https://api.github.com").replace(/\/+$/, "")
const MAX_SOURCE_FILES = 500
const SYNC_EVERY_MINUTES = 60

export type SeedSource = { repo: string; folder: string; ref: string; account: string | null }

/**
 * SINGULAR_SKILL_SOURCES: the sources a new Singular starts with (owner new writes it), comma-separated, each
 * owner/repo[/folder][@ref][#account], like "acme/skills#github, maker/skills". Anything else is left out, with why.
 */
export function parseSeed(text: string | undefined): { sources: SeedSource[]; problems: string[] } {
  const sources: SeedSource[] = []
  const problems: string[] = []
  for (const raw of String(text ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = /^([\w.-]+\/[\w.-]+)((?:\/[\w.-]+)*)(?:@([\w./-]+))?(?:#(github(?::[\w.-]+)?))?$/.exec(raw)
    const folder = m?.[2]?.replace(/^\/+/, "") ?? ""
    if (!m || (folder && badPath(folder))) {
      problems.push(`"${raw}" is not owner/repo[/folder][@ref][#account]`)
      continue
    }
    sources.push({ repo: m[1]!, folder, ref: m[3] ?? "", account: m[4] ?? null })
  }
  return { sources, problems }
}

type Read = { sha: string; skills: { name: string; description: string; body: string; files: Record<string, string> }[]; problems: string[] }

/**
 * A repo's skills at a branch or tag (its default one when none): every SKILL.md under the folder, with the text files
 * beside it (not those of a skill inside it). Each file is one call to GitHub's API; get answers the Response.
 */
export async function readRepo(src: { repo: string; folder: string; ref: string }, get: (url: string) => Promise<Response>, known?: string): Promise<Read | { sha: string; unchanged: true }> {
  const api = `${githubApi()}/repos/${src.repo}`
  const json = async (url: string) => {
    const r = await get(url)
    if (!r.ok) throw new Error(`${new URL(url).pathname} answered ${r.status}${r.status === 404 ? " (no such repo, branch or folder, or it is private: name a github account)" : ""}`)
    return r.json() as Promise<any>
  }
  const sha = String((await json(`${api}/commits/${encodeURIComponent(src.ref || "HEAD")}`)).sha ?? "")
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("GitHub gave no commit")
  if (known === sha) return { sha, unchanged: true }
  const tree = await json(`${api}/git/trees/${sha}?recursive=1`)
  const prefix = src.folder ? `${src.folder}/` : ""
  const blobs: { path: string; size: number }[] = (tree.tree ?? []).filter((t: any) => t.type === "blob" && String(t.path).startsWith(prefix))
  const dirs = blobs.filter((b) => b.path === `${prefix}SKILL.md` || b.path.endsWith("/SKILL.md")).map((b) => b.path.slice(0, -"/SKILL.md".length).replace(/^SKILL\.md$/, ""))
  const problems: string[] = tree.truncated ? ["GitHub cut the repo's list short: name a smaller folder."] : []
  const raw = async (p: string) => {
    const r = await get(`${api}/contents/${p.split("/").map(encodeURIComponent).join("/")}?ref=${sha}`)
    if (!r.ok) throw new Error(`${p} answered ${r.status}`)
    const t = await r.text()
    return t.includes("\0") ? undefined : t
  }
  const out: Read["skills"] = []
  let used = 0
  for (const dir of dirs.sort()) {
    const inside = dir ? `${dir}/` : ""
    const deeper = dirs.filter((d) => d !== dir && d.startsWith(inside))
    const mine = blobs.filter((b) => b.path.startsWith(inside) && b.path !== `${inside}SKILL.md` && !deeper.some((d) => b.path.startsWith(`${d}/`)))
    const text = await raw(`${inside}SKILL.md`)
    used++
    const parts = splitSkill(text ?? "")
    const name = (parts.name || dir.split("/").at(-1) || "").trim()
    if (!NAME.test(name) || KEPT.includes(name)) {
      problems.push(`${inside}SKILL.md: "${name}" is not a skill's name (lower case letters, digits and dashes).`)
      continue
    }
    if (!parts.description) {
      problems.push(`${inside}SKILL.md has no description in its header.`)
      continue
    }
    const files: Record<string, string> = {}
    for (const b of mine) {
      const rel = b.path.slice(inside.length)
      if (badPath(rel) || b.size > MAX_TEXT || Object.keys(files).length >= MAX_FILES) continue
      if (++used > MAX_SOURCE_FILES) break
      const t = await raw(b.path)
      if (t !== undefined) files[rel] = t
    }
    if (used > MAX_SOURCE_FILES) {
      problems.push(`More than ${MAX_SOURCE_FILES} files: name a smaller folder.`)
      break
    }
    out.push({ name, description: parts.description.replace(/\s+/g, " ").trim().slice(0, MAX_DESCRIPTION), body: parts.body, files })
  }
  return { sha, skills: out, problems }
}

export default plugin({
  start(ctx) {
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const mayEdit = (p: Person) => p.kind !== "user" && (p.role === "Owner" || p.role === "Admin")
    const mayRead = (p: Person) => p.kind !== "user" && p.role !== "Guest"

    const all = async (): Promise<OwnSkill[]> => {
      const rows = await db().query<{ name: string; description: string; body: string; changed_at: string; changed_by: string | null; repo: string | null; folder: string | null }>("select s.name, s.description, s.body, s.changed_at, s.changed_by, o.repo, o.folder from skills s left join sources o on o.id = s.source order by s.name")
      const files = await db().query<{ skill: string; path: string; text: string }>("select skill, path, text from skill_files order by skill, path")
      return rows.map((r) => ({
        name: r.name,
        description: r.description,
        body: r.body,
        files: Object.fromEntries(files.filter((f) => f.skill === r.name).map((f) => [f.path, f.text])),
        changedAt: new Date(r.changed_at).toISOString(),
        changedBy: r.changed_by,
        ...(r.repo ? { from: sourceName({ repo: r.repo, folder: r.folder ?? "" }) } : {}),
      }))
    }
    ctx.provide("skills", { all } satisfies SkillsApi)

    const one = async (name: string) => (await all()).find((s) => s.name === name)
    const nameOf = (v: unknown) => {
      const n = String(v ?? "").trim()
      if (!NAME.test(n)) throw new Refusal("bad_input", serverText("server.skills.badName", { name: n }))
      if (KEPT.includes(n)) throw new Refusal("bad_input", serverText("server.skills.keptName", { name: n }))
      return n
    }
    const who = (p: Person) => p.id

    /** Add a skill or change one: its words, and the files given (a file set to null goes). */
    const save = async (person: Person, i: any) => {
      if (!mayEdit(person)) throw new Refusal("not_allowed", serverText("server.skills.onlyOwnerAndAdmins"))
      const given = typeof i?.text === "string" ? splitSkill(i.text) : undefined
      const name = nameOf(i?.name ?? given?.name)
      const before = await one(i?.was ? nameOf(i.was) : name)
      if (i?.was && !before) throw new Refusal("bad_input", serverText("server.skills.noSuchSkill", { name: i.was }))
      if (before?.from) throw new Refusal("bad_input", serverText("server.skills.fromSource", { name: before.name, from: before.from }))
      if (i?.was && i.was !== name && (await one(name))) throw new Refusal("bad_input", serverText("server.skills.nameTaken", { name }))
      const description = String(i?.description ?? given?.description ?? before?.description ?? "")
        .replace(/\s+/g, " ")
        .trim()
      if (!description) throw new Refusal("bad_input", serverText("server.skills.sayWhenToUse"))
      if (description.length > MAX_DESCRIPTION) throw new Refusal("bad_input", serverText("server.skills.descriptionTooLong", { max: MAX_DESCRIPTION }))
      const body = String(i?.body ?? given?.body ?? before?.body ?? "")
      if (Buffer.byteLength(body) > MAX_TEXT) throw new Refusal("too_big", serverText("server.skills.tooBig", { what: "SKILL.md" }))
      const files: Record<string, string | null> = i?.files && typeof i.files === "object" ? i.files : {}
      for (const [p, t] of Object.entries(files)) {
        const bad = badPath(p)
        if (bad) throw new Refusal("bad_input", bad)
        if (t !== null && typeof t !== "string") throw new Refusal("bad_input", serverText("server.skills.fileIsText", { path: p }))
        if (t !== null && Buffer.byteLength(t) > MAX_TEXT) throw new Refusal("too_big", serverText("server.skills.tooBig", { what: p }))
      }
      const after = new Set([...Object.keys(before?.files ?? {}), ...Object.keys(files)].filter((p) => files[p] !== null))
      if (after.size > MAX_FILES) throw new Refusal("too_many", serverText("server.skills.tooManyFiles", { max: MAX_FILES }))
      if (!before) await db().query("insert into skills (name, description, body, changed_by) values ($1, $2, $3, $4)", [name, description, body, who(person)])
      else await db().query("update skills set name = $1, description = $2, body = $3, changed_at = now(), changed_by = $4 where name = $5", [name, description, body, who(person), before.name])
      for (const [p, t] of Object.entries(files)) {
        if (t === null) await db().query("delete from skill_files where skill = $1 and path = $2", [name, p])
        else await db().query("insert into skill_files (skill, path, text) values ($1, $2, $3) on conflict (skill, path) do update set text = excluded.text", [name, p, t])
      }
      const s = (await one(name))!
      return { name: s.name, description: s.description, files: Object.keys(s.files), added: !before, ...(before && before.name !== name ? { renamedFrom: before.name } : {}) }
    }

    const obj = (properties: Record<string, Schema>, required: string[] = Object.keys(properties)): Schema => ({ type: "object", properties, required })
    ctx.tool("list", {
      roles: ["Owner", "Admin", "Member"],
      does: "View",
      about: "The business's own skills for agents: each one's name, when to use it, its other files, and when and by whom it last changed. Read one whole with skills.get, or search({ read: name }).",
      run: async (_i, c) => {
        if (!mayRead(c.person)) throw new Refusal("not_allowed", serverText("server.skills.forTheTeam"))
        return (await all()).map((s) => ({ name: s.name, description: s.description, files: Object.keys(s.files), changedAt: s.changedAt, changedBy: s.changedBy, ...(s.from ? { from: s.from } : {}) }))
      },
    })
    ctx.tool("get", {
      roles: ["Owner", "Admin", "Member"],
      does: "View",
      about: "One of the business's own skills, whole: its SKILL.md text (header and know-how), its parts, and its other files with their text.",
      input: obj({ name: { type: "string", description: "The skill's name, like weekly-report." } }),
      run: async (i: { name: string }, c) => {
        if (!mayRead(c.person)) throw new Refusal("not_allowed", serverText("server.skills.forTheTeam"))
        const s = await one(String(i.name ?? "").trim())
        if (!s) throw new Refusal("bad_input", serverText("server.skills.noSuchSkill", { name: i.name }))
        return { ...s, text: skillText(s) }
      },
    })
    ctx.tool("save", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      about:
        "Add one of the business's own skills, or change one (the owner and admins): its name (lower case letters, digits and dashes), when to use it (description), and the know-how in Markdown (body); or a whole SKILL.md as text, header and all. files adds or replaces other text files beside it by their path in its folder (references/guide.md); a file set to null goes. To rename, give its old name as was. Every agent of the business reads it: write only what you mean them to follow.",
      input: obj(
        {
          name: { type: "string", description: "Its name: lower case letters, digits and dashes, like weekly-report." },
          description: { type: "string", description: "When an agent should use it, in a sentence or two." },
          body: { type: "string", description: "The know-how, in Markdown: what SKILL.md says under its header." },
          text: { type: "string", description: "Instead of name, description and body: a whole SKILL.md, header and all." },
          files: { type: "object", additionalProperties: true, description: 'Other files beside it, by path: { "references/guide.md": "…" }; null removes one.' },
          was: { type: "string", description: "Its old name, to rename it." },
        },
        [],
      ),
      activity: (_i: any, r: any) => (r?.added ? serverText("server.skills.addedSkill", { name: r.name }) : serverText("server.skills.changedSkill", { name: r?.name ?? "" })),
      run: (i, c) => save(c.person, i),
    })
    ctx.tool("remove", {
      roles: ["Owner", "Admin"],
      does: "Delete",
      about: "Remove one of the business's own skills, with its files (the owner and admins). Agents stop finding it at once.",
      input: obj({ name: { type: "string", description: "The skill's name." } }),
      activity: (i: any) => serverText("server.skills.removedSkill", { name: i.name }),
      run: async (i: { name: string }, c) => {
        if (!mayEdit(c.person)) throw new Refusal("not_allowed", serverText("server.skills.onlyOwnerAndAdmins"))
        const from = (await one(String(i.name ?? "").trim()))?.from
        if (from) throw new Refusal("bad_input", serverText("server.skills.fromSource", { name: i.name, from }))
        const r = await db().query("delete from skills where name = $1 returning name", [String(i.name ?? "").trim()])
        if (!r.length) throw new Refusal("bad_input", serverText("server.skills.noSuchSkill", { name: i.name }))
        return { removed: i.name }
      },
    })

    // ---------- sources: skills kept in GitHub repos ----------
    type SourceRow = { id: string | number; repo: string; folder: string; ref: string; account: string | null; synced_at: string | null; commit_sha: string | null; problem: string | null }
    const sources = async (): Promise<Source[]> => {
      const rows = await db().query<SourceRow>("select * from sources order by id")
      const names = await db().query<{ name: string; source: string | number }>("select name, source from skills where source is not null order by name")
      return rows.map((r) => ({ id: Number(r.id), repo: r.repo, folder: r.folder, ref: r.ref, account: r.account, syncedAt: r.synced_at ? new Date(r.synced_at).toISOString() : null, commit: r.commit_sha, problem: r.problem, skills: names.filter((n) => Number(n.source) === Number(r.id)).map((n) => n.name) }))
    }
    /** GitHub, through the source's account (a private repo) or none (a public one). */
    const getter = (account: string | null) => (url: string) => {
      const headers = { accept: url.includes("/contents/") ? "application/vnd.github.raw" : "application/vnd.github+json", "user-agent": "singular-skills", "x-github-api-version": "2022-11-28" }
      if (!account) return fetch(url, { headers })
      const accounts = (() => {
        try {
          return ctx.from<{ fetch: (a: string, u: string, i?: { headers?: Record<string, string> }) => Promise<Response> }>("accounts")
        } catch {
          throw new Refusal("needs_sign_in", serverText("server.skills.needsAccounts"))
        }
      })()
      return accounts.fetch(account, url, { headers })
    }
    /** Read one source and put its skills in place of the ones it gave before. A skill made in the app, or given by another source, keeps its name. */
    const syncOne = async (r: SourceRow, force = false) => {
      const id = Number(r.id)
      try {
        const got = await readRepo(r, getter(r.account), force ? undefined : (r.commit_sha ?? undefined))
        if ("unchanged" in got) {
          await db().query("update sources set synced_at = now(), problem = null where id = $1", [id])
          return { source: sourceName(r), unchanged: true }
        }
        const taken = await db().query<{ name: string; source: string | number | null }>("select name, source from skills")
        const problems = [...got.problems]
        const kept: string[] = []
        for (const k of got.skills) {
          const other = taken.find((t) => t.name === k.name && Number(t.source) !== id)
          if (other) {
            problems.push(serverText("server.skills.nameTakenBy", { name: k.name }))
            continue
          }
          if (kept.includes(k.name)) continue
          kept.push(k.name)
          await db().query(
            "insert into skills (name, description, body, source, changed_by) values ($1, $2, $3, $4, null) on conflict (name) do update set description = excluded.description, body = excluded.body, changed_at = now(), changed_by = null where skills.source = $4",
            [k.name, k.description, k.body, id],
          )
          await db().query("delete from skill_files where skill = $1", [k.name])
          for (const [p, t] of Object.entries(k.files)) await db().query("insert into skill_files (skill, path, text) values ($1, $2, $3)", [k.name, p, t])
        }
        await db().query("delete from skills where source = $1 and not (name = any($2::text[]))", [id, kept])
        await db().query("update sources set synced_at = now(), commit_sha = $2, problem = $3 where id = $1", [id, got.sha, problems.length ? problems.join(" ").slice(0, 2000) : null])
        return { source: sourceName(r), skills: kept, ...(problems.length ? { problems } : {}) }
      } catch (e: any) {
        const problem = String(e?.message ?? e).slice(0, 500)
        await db().query("update sources set synced_at = now(), problem = $2 where id = $1", [id, problem])
        return { source: sourceName(r), problem }
      }
    }
    /** Every source last read an hour ago or more, each taken by one box at a time. */
    const syncDue = async () => {
      for (const r of await db().query<SourceRow>(`update sources set synced_at = now() where synced_at is null or synced_at < now() - interval '${SYNC_EVERY_MINUTES} minutes' returning *`)) await syncOne(r)
    }
    let timer: NodeJS.Timeout | undefined
    /** Each source SINGULAR_SKILL_SOURCES names, added once ever (a removed one stays removed), read at the next sync. */
    const seed = async () => {
      const { sources: wanted, problems } = parseSeed(process.env.SINGULAR_SKILL_SOURCES)
      for (const p of problems) ctx.log(`SINGULAR_SKILL_SOURCES: ${p}`)
      for (const s of wanted) {
        const fresh = await db().query("insert into seeded_sources (repo, folder, ref) values ($1, $2, $3) on conflict do nothing returning repo", [s.repo, s.folder, s.ref])
        if (fresh.length) await db().query("insert into sources (repo, folder, ref, account) values ($1, $2, $3, $4) on conflict (repo, folder, ref) do nothing", [s.repo, s.folder, s.ref, s.account])
      }
      if (wanted.length) await syncDue()
    }
    ctx.onStarted(() => {
      if (!process.env.SINGULAR_CANDIDATE) void seed().catch((e) => ctx.log(`adding skill sources from SINGULAR_SKILL_SOURCES failed: ${e?.message ?? e}`))
      timer = setInterval(() => void syncDue().catch((e) => ctx.log(`syncing skill sources failed: ${e?.message ?? e}`)), 5 * 60_000)
      timer.unref()
    })
    stopSkills = () => timer && clearInterval(timer)

    const adminOnly = (p: Person) => {
      if (!mayEdit(p)) throw new Refusal("not_allowed", serverText("server.skills.onlyOwnerAndAdmins"))
    }
    ctx.tool("sources", {
      roles: ["Owner", "Admin", "Member"],
      does: "View",
      about: "Where the business's skills come from besides the app: each GitHub repo (a folder in it, a branch or tag, the account that reads it), when it was last read, what went wrong, and the skills it gives. Read every hour, and on demand with skills.sync.",
      run: async (_i, c) => {
        if (!mayRead(c.person)) throw new Refusal("not_allowed", serverText("server.skills.forTheTeam"))
        return sources()
      },
    })
    ctx.tool("add_source", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      about:
        "Take skills from a GitHub repo (the owner and admins): every SKILL.md folder under folder (the whole repo when none), at ref (a branch or tag; its default branch when none), read with account (\"github\", or \"github:<label>\", an account in Settings, Accounts allowed to api.github.com) for a private repo. Read now, then every hour: a skill changed in the repo reaches every agent by itself. One repo can feed every Singular it is added to.",
      input: obj(
        {
          repo: { type: "string", description: "owner/name, like acme/skills." },
          folder: { type: "string", description: "A folder in it, like skills." },
          ref: { type: "string", description: "A branch or tag." },
          account: { type: "string", description: 'For a private repo: "github" or "github:<label>".' },
        },
        ["repo"],
      ),
      activity: (i: any) => serverText("server.skills.addedSource", { name: sourceName({ repo: i.repo, folder: i.folder ?? "" }) }),
      run: async (i: any, c) => {
        adminOnly(c.person)
        const repo = String(i?.repo ?? "")
          .trim()
          .replace(/^https:\/\/github\.com\//, "")
          .replace(/\.git$/, "")
          .replace(/\/+$/, "")
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Refusal("bad_input", serverText("server.skills.badRepo", { repo }))
        const folder = String(i?.folder ?? "").trim().replace(/^\/+|\/+$/g, "")
        if (folder && badPath(folder)) throw new Refusal("bad_input", serverText("server.skills.badPath", { path: folder }))
        const ref = String(i?.ref ?? "").trim()
        if (ref && !/^[\w./-]+$/.test(ref)) throw new Refusal("bad_input", serverText("server.skills.badRef", { ref }))
        const account = i?.account ? String(i.account).trim() : null
        if (account && !/^github(:[\w.-]+)?$/.test(account)) throw new Refusal("bad_input", serverText("server.skills.badAccount", { account }))
        const row = await db().one<SourceRow>("insert into sources (repo, folder, ref, account, added_by, synced_at) values ($1, $2, $3, $4, $5, now()) on conflict (repo, folder, ref) do update set account = excluded.account returning *", [repo, folder, ref, account, c.person.id])
        return { id: Number(row!.id), ...(await syncOne(row!, true)) }
      },
    })
    ctx.tool("sync", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      about: "Read skill sources again now (the owner and admins): one by its id, or every one. Each says what it gave or what went wrong.",
      input: obj({ source: { type: "integer", description: "A source's id from skills.sources; none for every one." } }, []),
      activity: () => serverText("server.skills.synced"),
      run: async (i: any, c) => {
        adminOnly(c.person)
        const rows = await db().query<SourceRow>(i?.source ? "select * from sources where id = $1" : "select * from sources order by id", i?.source ? [Number(i.source)] : [])
        if (i?.source && !rows.length) throw new Refusal("bad_input", serverText("server.skills.noSuchSource", { id: i.source }))
        const out = []
        for (const r of rows) out.push(await syncOne(r, true))
        return out
      },
    })
    ctx.tool("remove_source", {
      roles: ["Owner", "Admin"],
      does: "Delete",
      about: "Stop taking skills from a source (the owner and admins): the skills it gave go with it.",
      input: obj({ source: { type: "integer", description: "Its id from skills.sources." } }),
      activity: (_i: any, r: any) => serverText("server.skills.removedSource", { name: r?.removed ?? "" }),
      run: async (i: any, c) => {
        adminOnly(c.person)
        const r = await db().one<SourceRow>("delete from sources where id = $1 returning *", [Number(i?.source)])
        if (!r) throw new Refusal("bad_input", serverText("server.skills.noSuchSource", { id: i?.source }))
        return { removed: sourceName(r) }
      },
    })
  },
  stop() {
    stopSkills?.()
  },
})

let stopSkills: (() => void) | undefined
