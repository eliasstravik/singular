// Skills (base:skills): the business's own skills for agents, kept in the app. The owner and admins (and their agents)
// add, change and remove them through tools; every member's agent finds them through search, reads them whole (and
// their other files), and gets them as MCP resources and in the skills extension, beside the plugins' own. Guests,
// users and links that do not reach Skills never see them.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { basePack, enableParts } from "../src/new.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { badPath, parseSeed, skillText, splitSkill } from "../base/skills/index.ts"
import { manifest, notes, repo, rm, VIEW } from "./helpers.ts"

const MEMBER = { id: "m_kaj", name: "Kaj", role: "Member" as const }
const GUEST = { id: "m_gus", name: "Gus", role: "Guest" as const }

test("a SKILL.md made from its parts reads back the same, header and all", () => {
  const text = skillText({ name: "weekly-report", description: "When writing the weekly report: what goes in, in what order.", body: "# Weekly\n\nStart with sales.\n" })
  assert.equal(text, "---\nname: weekly-report\ndescription: \"When writing the weekly report: what goes in, in what order.\"\n---\n\n# Weekly\n\nStart with sales.\n")
  assert.deepEqual(splitSkill(text), { name: "weekly-report", description: "When writing the weekly report: what goes in, in what order.", body: "# Weekly\n\nStart with sales.\n" })
  assert.deepEqual(splitSkill("no header"), { body: "no header" })
  for (const bad of ["../x.md", "/etc/passwd", "a//b", ".hidden", "a/../b", "SKILL.md", "a\\b"]) assert.ok(badPath(bad), bad)
  assert.equal(badPath("references/guide.md"), undefined)
})

test("Skills is off in a new repo and enable skills adds it before the connection", () => {
  assert.ok(!basePack().includes("skills"))
  assert.ok(basePack(["skills"]).includes("skills"))
  const root = repo({}, { people: true })
  try {
    assert.match(enableParts(root, ["skills"]).message, /base:skills/)
    const list: string[] = JSON.parse(fs.readFileSync(path.join(root, "singular.json"), "utf8")).plugins
    assert.ok(list.indexOf("base:skills") < list.indexOf("base:agent"))
  } finally {
    rm(root)
  }
})

test("the owner's skills: kept in the app, added and changed by tools, served to agents beside the plugins' skills", async () => {
  const root = repo(
    {
      notes: notes(),
      sales: { "plugin.json": manifest("sales"), "views/list.tsx": VIEW, "skills/pricing/SKILL.md": "---\nname: pricing\ndescription: When quoting a price.\n---\n\nTiers.\n" },
    },
    { people: true, extra: ["base:skills"] },
  )
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    await loader.start()
    loader.address = "http://127.0.0.1:4998"
    const c = loader.need<any>("connection")
    let n = 0
    const rpc = async (method: string, params: unknown, person: any = DEV_OWNER, scope?: any) => (await c.rpc({ jsonrpc: "2.0", id: ++n, method, params }, person, scope ? { scope } : {})) as any
    const search = async (args: unknown, person?: any, scope?: any) => (await rpc("tools/call", { name: "search", arguments: args }, person, scope)).result
    const execute = async (code: string, person?: any) => (await rpc("tools/call", { name: "execute", arguments: { code } }, person)).result

    // An agent adds one through execute, as its person (the owner), with a file beside it.
    const added = await execute(`async () => tools.skills.save({ name: "weekly-report", description: "When writing the weekly report for the team.", body: "# Weekly report\\n\\nStart with sales. See references/order.md.\\n", files: { "references/order.md": "Sales, then support.\\n" } })`)
    assert.equal(added.isError, false, JSON.stringify(added))
    assert.deepEqual(added.structuredContent.result, { name: "weekly-report", description: "When writing the weekly report for the team.", files: ["references/order.md"], added: true })

    // Found by search, beside the plugins' skills; read whole, and its file.
    const found = (await search({ words: "weekly report" })).structuredContent.skills
    assert.deepEqual(found[0], { name: "weekly-report", about: "When writing the weekly report for the team.", files: ["references/order.md"] })
    assert.ok((await search({})).structuredContent.skills.some((k: any) => k.name === "sales/pricing"))
    const whole = (await search({ read: "weekly-report" })).structuredContent.skill
    assert.match(whole.text, /^---\nname: weekly-report\ndescription: When writing the weekly report for the team\.\n---\n\n# Weekly report/)
    assert.equal((await search({ read: "weekly-report/references/order.md" })).structuredContent.skill.text, "Sales, then support.\n")

    // MCP resources and the skills extension, the way agent apps take skills.
    const res = (await rpc("resources/list", {})).result.resources
    assert.ok(res.some((r: any) => r.uri === "skill://weekly-report" && r.description === "When writing the weekly report for the team."))
    assert.match((await rpc("resources/read", { uri: "skill://weekly-report/SKILL.md" })).result.contents[0].text, /Start with sales/)
    assert.equal((await rpc("resources/read", { uri: "skill://weekly-report/references/order.md" })).result.contents[0].text, "Sales, then support.\n")
    const listed = (await rpc("skills/list", {})).result.skills.find((k: any) => k.uri === "skill://weekly-report/SKILL.md")
    assert.deepEqual(listed.frontmatter, { name: "weekly-report", description: "When writing the weekly report for the team." })
    assert.deepEqual(listed.resources.map((r: any) => r.uri), ["skill://weekly-report/SKILL.md", "skill://weekly-report/references/order.md"])

    // Changed: a whole SKILL.md as text, a file removed, renamed.
    await loader.call("skills.save", { was: "weekly-report", text: "---\nname: weekly-summary\ndescription: When summing up the week.\n---\n\nShort.\n", files: { "references/order.md": null } }, DEV_OWNER)
    const got: any = await loader.call("skills.get", { name: "weekly-summary" }, MEMBER)
    assert.equal(got.body, "Short.\n")
    assert.deepEqual(got.files, {})
    await assert.rejects(loader.call("skills.get", { name: "weekly-report" }, DEV_OWNER), /There is no skill "weekly-report"/)

    // Rules: a name in the shared format, never one the connection keeps, a description, files inside its folder.
    await assert.rejects(loader.call("skills.save", { name: "Weekly Report", description: "x" }, DEV_OWNER), /lower case letters/)
    await assert.rejects(loader.call("skills.save", { name: "singular", description: "x" }, DEV_OWNER), /kept for Singular/)
    await assert.rejects(loader.call("skills.save", { name: "empty" }, DEV_OWNER), /Say when an agent should use it/)
    await assert.rejects(loader.call("skills.save", { name: "esc", description: "x", files: { "../../x": "y" } }, DEV_OWNER), /not a file's path/)

    // A member reads them and their agent finds them; only the owner and admins change them.
    assert.equal(((await loader.call("skills.list", {}, MEMBER)) as any[]).length, 1)
    await assert.rejects(loader.call("skills.save", { name: "mine", description: "x" }, MEMBER))
    await assert.rejects(loader.call("skills.remove", { name: "weekly-summary" }, MEMBER))
    // A guest's agent, and a link that reaches only notes, never see them.
    await assert.rejects(loader.call("skills.list", {}, GUEST))
    assert.ok(!(await search({}, GUEST)).structuredContent?.skills?.some((k: any) => k.name === "weekly-summary"))
    assert.ok(!(await search({}, DEV_OWNER, { id: "l1", plugins: ["notes"] })).structuredContent.skills.some((k: any) => k.name === "weekly-summary"))

    // Removed: agents stop finding it at once.
    await loader.call("skills.remove", { name: "weekly-summary" }, DEV_OWNER)
    assert.ok(!(await search({})).structuredContent.skills.some((k: any) => k.name === "weekly-summary"))
    assert.ok((await rpc("resources/read", { uri: "skill://weekly-summary" })).error)
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("skills sync: a pointer skill per skill the Singular serves, refreshed and pruned, never touching others' folders", async () => {
  const { main } = await import("../src/cli.ts")
  const root = repo({ sales: { "plugin.json": manifest("sales"), "views/list.tsx": VIEW, "skills/pricing/SKILL.md": "---\nname: pricing\ndescription: When quoting a price.\n---\n\nTiers.\n" } }, { people: true, extra: ["base:skills"] })
  const to = fs.mkdtempSync(path.join(root, "skills-out-"))
  const run = async (...args: string[]) => {
    let text = ""
    const code = await main([...args, "--json"], { cwd: root, write: (s) => void (text += s) })
    return { code, out: JSON.parse(text) }
  }
  try {
    await run("call", "skills.save", JSON.stringify({ name: "weekly-report", description: "When writing the weekly report.", body: "Sales first.\n", files: { "references/order.md": "x" } }))
    fs.mkdirSync(path.join(to, "acme-mine"))
    fs.writeFileSync(path.join(to, "acme-mine", "SKILL.md"), "someone's own\n")
    const first = await run("skills", "sync", "--to", to)
    assert.equal(first.code, 0, JSON.stringify(first.out))
    assert.ok(first.out.written.includes("acme-weekly-report") && first.out.written.includes("acme-sales-pricing") && first.out.written.includes("acme-using-singular"), first.out.written.join())
    const pointer = fs.readFileSync(path.join(to, "acme-weekly-report", "SKILL.md"), "utf8")
    assert.match(pointer, /^---\nname: acme-weekly-report\ndescription: "When writing the weekly report\."\n---\n/)
    assert.match(pointer, /search\(\{ read: "weekly-report" \}\)/)
    assert.match(pointer, /"weekly-report\/references\/order\.md"/)
    assert.ok(!fs.readdirSync(to).some((f) => f.includes("docs")), "docs are not skills")
    // Again: nothing changed. The skill goes: its pointer goes; a folder it did not make stays.
    assert.deepEqual((await run("skills", "sync", "--to", to)).out.written, [])
    await run("call", "skills.remove", JSON.stringify({ name: "weekly-report" }))
    const again = (await run("skills", "sync", "--to", to, "--server", "singular-acme")).out
    assert.deepEqual(again.removed, ["acme-weekly-report"])
    assert.ok(!fs.existsSync(path.join(to, "acme-weekly-report")))
    assert.equal(fs.readFileSync(path.join(to, "acme-mine", "SKILL.md"), "utf8"), "someone's own\n")
    assert.match(fs.readFileSync(path.join(to, "acme-sales-pricing", "SKILL.md"), "utf8"), /the MCP server "singular-acme"/)
    // read gives one whole.
    assert.match((await run("skills", "read", "sales/pricing")).out.text, /Tiers\./)
  } finally {
    rm(root)
  }
})

test("skills sync --at an exe.dev integration's address: no sign-in here, the stand-in proxy adds the VM's pass", async () => {
  const http = await import("node:http")
  const { serve } = await import("../src/dev.ts")
  const { main } = await import("../src/cli.ts")
  const root = repo({ notes: notes() }, { people: true, extra: ["base:skills"] })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  const server = await serve(loader, 4796)
  const home = fs.mkdtempSync(path.join(root, "config-"))
  const was = process.env.SINGULAR_CONFIG_HOME
  process.env.SINGULAR_CONFIG_HOME = home
  let key = ""
  const proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const r = await fetch(`${server.address}${req.url}`, { method: req.method, headers: { "content-type": String(req.headers["content-type"] ?? "application/json"), accept: String(req.headers.accept ?? "*/*"), ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: chunks.length ? Buffer.concat(chunks) : undefined })
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" })
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise<void>((ok) => proxy.listen(0, "127.0.0.1", ok))
  const vm = `http://127.0.0.1:${(proxy.address() as any).port}`
  const to = path.join(root, "pointers")
  const run = async (...args: string[]) => {
    let text = ""
    const code = await main([...args, "--json"], { cwd: home, write: (s) => void (text += s) })
    return { code, out: JSON.parse(text) }
  }
  try {
    await loader.call("skills.save", { name: "tone", description: "When writing to customers.", body: "Warm and short.\n" }, DEV_OWNER)
    // No pass yet: it says to sign in.
    const refused = await run("skills", "sync", "--at", vm, "--to", to)
    assert.equal(refused.code, 1)
    assert.match(refused.out.message, /wants a sign-in/)
    key = ((await loader.call("agent.make_pass", { vm: "office-vm" }, DEV_OWNER)) as any).key
    const done = await run("skills", "sync", "--at", vm, "--to", to)
    assert.equal(done.code, 0, JSON.stringify(done.out))
    assert.ok(done.out.written.includes("acme-tone"))
    const pointer = fs.readFileSync(path.join(to, "acme-tone", "SKILL.md"), "utf8")
    assert.match(pointer, new RegExp(`skills read tone --at ${vm.replace(/[.]/g, "\\.")}`), "the address that works from the VM")
    assert.equal(fs.readFileSync(path.join(to, "acme-tone", ".singular-pointer"), "utf8"), `${vm}\n`)
    assert.match((await run("skills", "read", "tone", "--at", vm)).out.text, /Warm and short/)
  } finally {
    if (was === undefined) delete process.env.SINGULAR_CONFIG_HOME
    else process.env.SINGULAR_CONFIG_HOME = was
    await new Promise<void>((ok) => proxy.close(() => ok()))
    await server.close()
    await loader.stop()
    rm(root)
  }
})

test("skill sources: a GitHub repo's skills (a stand-in GitHub), read on demand and again when it changes, beside the app's own", async () => {
  const http = await import("node:http")
  // The repo: a folder of skills at a commit; the test changes it between syncs.
  let sha = "a".repeat(40)
  let files: Record<string, string> = {
    "README.md": "not a skill",
    "skills/tone/SKILL.md": "---\nname: tone\ndescription: When writing to customers.\n---\n\nWarm and short.\n",
    "skills/tone/examples/hello.md": "Hi there!\n",
    "skills/review/SKILL.md": "---\ndescription: When reviewing a pull request.\n---\n\nRead it all first.\n",
    "skills/clash/SKILL.md": "---\nname: mine\ndescription: Takes a name the app has.\n---\n\nx\n",
    "other/elsewhere/SKILL.md": "---\nname: elsewhere\ndescription: Outside the folder.\n---\n",
  }
  const calls: string[] = []
  const gh = http.createServer((req, res) => {
    const u = new URL(req.url!, "http://x")
    calls.push(u.pathname)
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { "content-type": typeof body === "string" ? "text/plain" : "application/json" })
      res.end(typeof body === "string" ? body : JSON.stringify(body))
    }
    if (!u.pathname.startsWith("/repos/acme/skills/")) return send(404, { message: "Not Found" })
    const rest = u.pathname.slice("/repos/acme/skills/".length)
    if (rest === "commits/HEAD") return send(200, { sha })
    if (rest === `git/trees/${sha}`) return send(200, { sha, truncated: false, tree: Object.entries(files).map(([p, t]) => ({ path: p, type: "blob", size: t.length })) })
    if (rest.startsWith("contents/") && u.searchParams.get("ref") === sha) {
      const p = decodeURIComponent(rest.slice("contents/".length))
      return p in files ? send(200, files[p]!) : send(404, { message: "Not Found" })
    }
    send(404, { message: "Not Found" })
  })
  await new Promise<void>((ok) => gh.listen(0, "127.0.0.1", ok))
  const was = process.env.SINGULAR_GITHUB_API
  process.env.SINGULAR_GITHUB_API = `http://127.0.0.1:${(gh.address() as any).port}`
  const root = repo({}, { people: true, extra: ["base:skills"] })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    await loader.start()
    await loader.call("skills.save", { name: "mine", description: "Made in the app." }, DEV_OWNER)
    const added: any = await loader.call("skills.add_source", { repo: "https://github.com/acme/skills", folder: "skills" }, DEV_OWNER)
    assert.deepEqual(added.skills, ["review", "tone"])
    assert.match(added.problems.join(" "), /"mine" is a skill here already/)
    const tone: any = await loader.call("skills.get", { name: "tone" }, MEMBER)
    assert.deepEqual(tone.files, { "examples/hello.md": "Hi there!\n" })
    assert.equal(tone.from, "acme/skills/skills")
    assert.equal(((await loader.call("skills.get", { name: "mine" }, DEV_OWNER)) as any).description, "Made in the app.", "the app's own keeps its name")
    // Agents find it like any other.
    const c = loader.need<any>("connection")
    const read = (await c.rpc({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "skill://review" } }, DEV_OWNER, {})) as any
    assert.match(read.result.contents[0].text, /name: review\ndescription: When reviewing a pull request\./)
    // Changed only in its repo: refused here.
    await assert.rejects(loader.call("skills.save", { name: "tone", description: "x" }, DEV_OWNER), /comes from acme\/skills\/skills/)
    await assert.rejects(loader.call("skills.remove", { name: "tone" }, DEV_OWNER), /comes from acme\/skills\/skills/)
    // The same commit again: one call, nothing read.
    calls.length = 0
    const sources: any = await loader.call("skills.sources", {}, DEV_OWNER)
    await loader.call("skills.sync", {}, DEV_OWNER)
    assert.ok(calls.length > 1, "sync on demand reads it whole")
    // A new commit: a changed skill comes, a gone one goes.
    sha = "b".repeat(40)
    files = { "skills/tone/SKILL.md": "---\nname: tone\ndescription: When writing to customers.\n---\n\nWarm, short, no jargon.\n" }
    const again: any = await loader.call("skills.sync", { source: sources[0].id }, DEV_OWNER)
    assert.deepEqual(again[0].skills, ["tone"])
    assert.match(((await loader.call("skills.get", { name: "tone" }, DEV_OWNER)) as any).body, /no jargon/)
    await assert.rejects(loader.call("skills.get", { name: "review" }, DEV_OWNER), /no skill "review"/)
    // A members may look, not add; a private repo with no account says what is wrong.
    await assert.rejects(loader.call("skills.add_source", { repo: "acme/skills" }, MEMBER))
    const missing: any = await loader.call("skills.add_source", { repo: "acme/private" }, DEV_OWNER)
    assert.match(missing.problem, /404.*name a github account/)
    // Removed: its skills go with it.
    await loader.call("skills.remove_source", { source: sources[0].id }, DEV_OWNER)
    await assert.rejects(loader.call("skills.get", { name: "tone" }, DEV_OWNER), /no skill "tone"/)
    assert.equal(((await loader.call("skills.list", {}, DEV_OWNER)) as any[]).length, 1)
  } finally {
    if (was === undefined) delete process.env.SINGULAR_GITHUB_API
    else process.env.SINGULAR_GITHUB_API = was
    await loader.stop()
    await new Promise<void>((ok) => gh.close(() => ok()))
    rm(root)
  }
})

test("SINGULAR_SKILL_SOURCES: a new Singular starts with its sources, each added once, so a removed one stays removed", async () => {
  assert.deepEqual(parseSeed(" acme/skills , acme/own/skills@main#github, nope, a/b/../c").sources, [
    { repo: "acme/skills", folder: "", ref: "", account: null },
    { repo: "acme/own", folder: "skills", ref: "main", account: "github" },
  ])
  assert.equal(parseSeed("nope, a/b/../c").problems.length, 2)
  const http = await import("node:http")
  const sha = "c".repeat(40)
  const gh = http.createServer((req, res) => {
    const u = new URL(req.url!, "http://x")
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { "content-type": typeof body === "string" ? "text/plain" : "application/json" })
      res.end(typeof body === "string" ? body : JSON.stringify(body))
    }
    if (u.pathname === "/repos/maker/skills/commits/HEAD") return send(200, { sha })
    if (u.pathname === `/repos/maker/skills/git/trees/${sha}`) return send(200, { sha, truncated: false, tree: [{ path: "plain/SKILL.md", type: "blob", size: 10 }] })
    if (u.pathname === "/repos/maker/skills/contents/plain/SKILL.md") return send(200, "---\nname: plain\ndescription: When writing.\n---\n\nShort words.\n")
    send(404, { message: "Not Found" })
  })
  await new Promise<void>((ok) => gh.listen(0, "127.0.0.1", ok))
  const was = { api: process.env.SINGULAR_GITHUB_API, seed: process.env.SINGULAR_SKILL_SOURCES }
  process.env.SINGULAR_GITHUB_API = `http://127.0.0.1:${(gh.address() as any).port}`
  process.env.SINGULAR_SKILL_SOURCES = "maker/skills, acme/own#github"
  const root = repo({}, { people: true, extra: ["base:skills"] })
  let loader = new Loader(root, { mode: "dev", log: () => {} })
  const until = async (ok: () => Promise<boolean>) => {
    for (let i = 0; i < 100 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 50))
  }
  try {
    await loader.start()
    await until(async () => ((await loader.call("skills.sources", {}, DEV_OWNER)) as any[]).some((s) => s.skills.length))
    const sources: any[] = await loader.call("skills.sources", {}, DEV_OWNER) as any
    assert.deepEqual(sources.map((s) => [s.repo, s.account, s.skills]), [["maker/skills", null, ["plain"]], ["acme/own", "github", []]])
    assert.ok(sources[1].problem, "a private repo with no GitHub account yet says what is wrong")
    await loader.call("skills.remove_source", { source: sources[0].id }, DEV_OWNER)
    await loader.stop()
    loader = new Loader(root, { mode: "dev", log: () => {} })
    await loader.start()
    await new Promise((r) => setTimeout(r, 300))
    assert.deepEqual(((await loader.call("skills.sources", {}, DEV_OWNER)) as any[]).map((s) => s.repo), ["acme/own"], "the removed one is not added again")
  } finally {
    for (const [k, v] of [["SINGULAR_GITHUB_API", was.api], ["SINGULAR_SKILL_SOURCES", was.seed]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    await loader.stop()
    await new Promise<void>((ok) => gh.close(() => ok()))
    rm(root)
  }
})
