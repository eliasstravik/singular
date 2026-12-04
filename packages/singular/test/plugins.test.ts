// Plugins: adding one made outside from its repo (pinned in the lock file, checked first, a Member's Add asking an
// admin), packs, Browse from the topic tag, switching off and removing, and building through the connection.
import { sandbox } from "../src/isolate.ts"
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { test } from "node:test"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { serve } from "../src/dev.ts"
import { checkRepo } from "../src/inspect.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { Browser, codeHost, gitInit, manifest, notes, repo, rm, VIEW } from "./helpers.ts"

const PW = "correct horse battery"

const expenses = (more: Record<string, string> = {}) => ({
  "plugin.json": manifest("expenses", { about: "Receipts in, approvals, a monthly export." }),
  "views/list.tsx": VIEW,
  "migrations/001.sql": "create table receipts (id bigint generated always as identity primary key, amount int not null);\n",
  "tools/add.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Add a receipt.", input: { type: "object", properties: { amount: { type: "integer" } }, required: ["amount"] },
  run: (i: { amount: number }, ctx) => ctx.db.one("insert into receipts (amount) values ($1) returning *", [i.amount]) })
`,
  "tools/total.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "The total.", run: async (_i, ctx) => (await ctx.db.one("select coalesce(sum(amount), 0)::int as n from receipts")).n })
`,
  ...more,
})

async function development(port: number) {
  const root = repo({}, { people: true })
  const git = gitInit(root)
  git("config", "user.name", "Singular")
  git("config", "user.email", "singular@localhost")
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins))
  const server = await serve(loader, port)
  const people = loader.need<any>("people")
  const b = new Browser(server.address)
  const invite = async (email: string, role: string, name: string) => {
    const { result } = await b.call("members.invite", { email, role })
    const m = new Browser(server.address)
    assert.equal((await m.go(result.link, { name, password: PW })).status, 303)
    return m
  }
  return {
    root,
    git,
    loader,
    people,
    owner: b,
    invite,
    address: server.address,
    close: async () => {
      await server.close()
      await loader.stop()
      rm(root)
    },
  }
}

test("add a plugin from its repo: pinned in the lock file, committed, private to whoever added it", async () => {
  const host = codeHost()
  process.env.SINGULAR_CODE_HOST = host.url
  const sha = host.repo("lindqvist/expenses", expenses(), "v1")
  const s = await development(4810)
  try {
    const look = await s.owner.call("plugins.look", { repo: "github.com/lindqvist/expenses@v1" })
    assert.ok(look.ok, look.message)
    assert.equal(look.result.commit, sha)
    assert.deepEqual(look.result.plugins, [{ name: "expenses", title: "Expenses", about: "Receipts in, approvals, a monthly export.", parts: "A screen, 2 tools, a table", reaches: "Nothing outside" }])
    assert.equal(fs.existsSync(path.join(s.root, "plugins/expenses")), false, "look adds nothing")

    const r = await s.owner.call("plugins.add", { repo: "lindqvist/expenses@v1" })
    assert.ok(r.ok, JSON.stringify(r))
    assert.deepEqual(r.result.added, [{ name: "expenses", title: "Expenses", state: "running" }])
    assert.equal(r.result.pinned, sha)
    // In the repo: the folder, its line in the config, its lock entry, one commit under the person's name.
    assert.ok(fs.existsSync(path.join(s.root, "plugins/expenses/tools/add.ts")))
    assert.ok(JSON.parse(fs.readFileSync(path.join(s.root, "singular.json"), "utf8")).plugins.includes("./plugins/expenses"))
    const lock = JSON.parse(fs.readFileSync(path.join(s.root, "singular.lock"), "utf8"))
    assert.equal(lock.plugins.expenses.repo, "lindqvist/expenses")
    assert.equal(lock.plugins.expenses.ref, "v1")
    assert.equal(lock.plugins.expenses.commit, sha)
    assert.match(lock.plugins.expenses.hash, /^sha256-[0-9a-f]{64}$/)
    assert.equal(lock.base, undefined, "the base's version lives in package.json only")
    assert.equal(s.git("log", "-1", "--format=%an <%ae>|%s").trim(), `Singular <singular@localhost>|Add Expenses from github.com/lindqvist/expenses at ${sha.slice(0, 7)}`)
    assert.equal(s.git("status", "--porcelain").trim(), "", "everything it changed is committed")
    // Loaded without a restart, private to whoever added it.
    assert.equal((await s.owner.call("expenses.add", { amount: 12 })).ok, true)
    assert.equal((await s.owner.call("expenses.total")).result, 12)
    const kaj = await s.invite("kaj@acme.example", "Member", "Kaj Berg")
    assert.equal((await kaj.call("expenses.total")).error, "not_shared")
    const rows = (await s.owner.call("plugins.list")).result
    assert.equal(rows.rows[0].line, "Receipts in, approvals, a monthly export. Added by you from github.com/lindqvist/expenses. Only you.")
    assert.equal(rows.rows[0].from, "github.com/lindqvist/expenses")
    // Details say where it came from.
    const d = (await s.owner.call("ui.details", { plugin: "expenses" })).result
    assert.deepEqual(
      d.rows.find((x: string[]) => x[0] === "From"),
      ["From", `github.com/lindqvist/expenses, pinned to ${sha.slice(0, 7)}`],
    )

    // Its files changed by hand: check says so.
    fs.appendFileSync(path.join(s.root, "plugins/expenses/views/list.tsx"), "// changed\n")
    const c = await checkRepo(s.root, ["expenses"])
    assert.equal(c.ok, false)
    assert.match(c.plugins[0]!.problems.join(" "), /changed since it was added from github\.com\/lindqvist\/expenses/)
    s.git("checkout", "--", "plugins/expenses")

    // A name that is here already, a repo that is not there, a guest.
    host.repo("other/expenses", expenses())
    assert.match((await s.owner.call("plugins.add", { repo: "other/expenses" })).message ?? "", /has a plugin named "expenses" already/)
    assert.equal((await s.owner.call("plugins.add", { repo: "nobody/nothing" })).error, "failed")
    assert.equal((await s.owner.call("plugins.add", { repo: "not a repo" })).error, "bad_input")
    const petra = await s.invite("petra@acme.example", "Guest", "Petra Holm")
    assert.equal((await petra.call("plugins.add", { repo: "lindqvist/expenses" })).error, "not_allowed")
    assert.equal((await petra.call("plugins.browse")).error, "not_allowed")
  } finally {
    await s.close()
    rm(host.dir)
  }
})

test("a plugin that fails its checks is not added; a pack adds its plugins together", async () => {
  const host = codeHost()
  process.env.SINGULAR_CODE_HOST = host.url
  host.repo("bad/broken", expenses({ "checks/total.test.ts": `import { test } from "node:test"\ntest("fails", () => { throw new Error("the total is wrong") })\n` }))
  host.repo("stravik/gtm", {
    "pack.json": JSON.stringify({ title: "Go-to-market pack", about: "Leads and outreach.", plugins: ["leads", "outreach"] }),
    "leads/plugin.json": manifest("leads"),
    "leads/views/list.tsx": VIEW,
    "outreach/plugin.json": manifest("outreach", { reaches: ["Your email account"] }),
    "outreach/views/list.tsx": VIEW,
  })
  const s = await development(4812)
  try {
    const before = s.git("rev-parse", "HEAD")
    const bad = await s.owner.call("plugins.add", { repo: "bad/broken" })
    assert.equal(bad.error, "failed_check")
    assert.match(JSON.stringify((bad as any).detail), sandbox().ok ? /the total is wrong/ : /Plugin checks need the Linux sandbox/)
    assert.equal(fs.existsSync(path.join(s.root, "plugins/expenses")), false)
    assert.equal(s.git("rev-parse", "HEAD"), before)
    assert.ok(!s.loader.plugin("expenses"))

    const look = (await s.owner.call("plugins.look", { repo: "stravik/gtm" })).result
    assert.equal(look.pack.title, "Go-to-market pack")
    assert.deepEqual(
      look.plugins.map((p: any) => [p.name, p.reaches]),
      [
        ["leads", "Nothing outside"],
        ["outreach", "Your email account"],
      ],
    )
    const r = (await s.owner.call("plugins.add", { repo: "stravik/gtm" })).result
    assert.deepEqual(
      r.added.map((p: any) => p.name),
      ["leads", "outreach"],
    )
    const lock = JSON.parse(fs.readFileSync(path.join(s.root, "singular.lock"), "utf8"))
    assert.deepEqual([lock.plugins.leads.folder, lock.plugins.outreach.folder, lock.plugins.leads.pack], ["leads", "outreach", "stravik/gtm"])
    // Each can be switched off on its own.
    await s.owner.call("plugins.switch", { plugin: "leads", on: false })
    const f = (await s.owner.call("ui.frame")).result
    assert.deepEqual(
      f.sidebar.map((x: any) => x.name),
      ["outreach"],
    )
  } finally {
    await s.close()
    rm(host.dir)
  }
})

test("a connector cannot install a portable plugin", async () => {
  const host = codeHost()
  process.env.SINGULAR_CODE_HOST = host.url
  const files: Record<string, string> = { "plugin.json": manifest("notes", { runtime: "portable-v1" }) }
  for (let i = 0; i < 12; i++) {
    const name = "read_" + String(i).padStart(2, "0")
    files["portable/" + name + ".json"] = JSON.stringify({ does: "View", about: "Read a note.", grants: ["records.team"] })
    files["portable/" + name + ".js"] = '(_input, call) => call("records.team")'
  }
  host.repo("fixture/notes", files)
  const s = await development(0)
  try {
    const [owner] = await s.people.admins()
    const result = await s.loader.need<any>("connection").rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code: 'tools.plugins.add({repo:"fixture/notes"})' } } }, owner)
    assert.equal(result.result.structuredContent.error, "not_allowed")
    assert.equal(s.loader.plugin("notes"), undefined)
  } finally { await s.close(); rm(host.dir) }
})

test("a Member's Add asks an admin first; then the member is its maker", async () => {
  const host = codeHost()
  process.env.SINGULAR_CODE_HOST = host.url
  const sha = host.repo("lindqvist/expenses", expenses())
  const s = await development(4814)
  try {
    const kaj = await s.invite("kaj@acme.example", "Member", "Kaj Berg")
    const asked = (await kaj.call("plugins.add", { repo: "lindqvist/expenses" })).result
    assert.equal(asked.waitingForApproval, true)
    assert.ok(!fs.existsSync(path.join(s.root, "plugins/expenses")))
    const waiting = (await s.owner.call("approvals.list")).result
    assert.equal(waiting.waiting[0].title, "Add Expenses from outside?")
    assert.equal(waiting.waiting[0].input.repo, `lindqvist/expenses@${sha}`, "pinned to the commit Kaj saw")
    assert.equal((await kaj.answer(asked.id, true)).error, "not_allowed", "the asker does not answer it")
    const a = await s.owner.answer(asked.id, true)
    assert.equal(a.result.state, "done", JSON.stringify(a))
    assert.equal((await kaj.call("expenses.total")).result, 0)
    assert.equal(s.git("log", "-1", "--format=%an").trim(), "Kaj Berg")
    const row = (await kaj.call("plugins.list")).result.rows[0]
    assert.equal(row.line, "Receipts in, approvals, a monthly export. Added by you from github.com/lindqvist/expenses. Only you.")
    assert.equal(row.maySwitch, true)
    // The owner sees it as a row not shared with them, with a switch and Remove.
    const o = (await s.owner.call("plugins.list")).result.rows[0]
    assert.equal(o.shared, false)
    assert.equal(o.line, "Not shared with you. Made by Kaj Berg. Reaches nothing outside. Ask Kaj Berg to open it.")
    assert.equal(o.mayRemove, true)
  } finally {
    await s.close()
    rm(host.dir)
  }
})

test("switch off and remove: the data stays unless asked; the code leaves the repo as a new version", async () => {
  const s = await development(4816)
  try {
    s.git("config", "user.name", "Test")
    fs.mkdirSync(path.join(s.root, "plugins/notes"), { recursive: true })
    for (const [f, t] of Object.entries(notes())) {
      fs.mkdirSync(path.dirname(path.join(s.root, "plugins/notes", f)), { recursive: true })
      fs.writeFileSync(path.join(s.root, "plugins/notes", f), t)
    }
    const c = JSON.parse(fs.readFileSync(path.join(s.root, "singular.json"), "utf8"))
    c.plugins.push("./plugins/notes")
    fs.writeFileSync(path.join(s.root, "singular.json"), JSON.stringify(c))
    s.git("add", "-A")
    s.git("commit", "-qm", "Notes")
    const r = await s.loader.sync()
    assert.deepEqual(r.added, ["notes"])
    const initialNotes = (await s.owner.call("notes.list")).result
    await s.owner.call("notes.add", { text: "First purchase" })

    const kaj = await s.invite("kaj@acme.example", "Member", "Kaj Berg")
    await s.owner.call("members.share_add", { plugin: "notes", member: "kaj@acme.example" })
    assert.equal((await kaj.call("plugins.switch", { plugin: "notes", on: false })).error, "not_allowed")
    assert.equal((await kaj.call("plugins.list")).result.rows[0].line, "The notes plugin. Made by You. Invited: You and you.")
    await s.owner.call("plugins.switch", { plugin: "notes", on: false })
    assert.equal((await kaj.call("notes.list")).error, "not_running")
    assert.deepEqual((await kaj.call("ui.frame")).result.sidebar, [])
    assert.equal((await s.owner.call("ui.plugin", { plugin: "notes" })).result.off, true)
    await s.owner.call("plugins.switch", { plugin: "notes", on: true })
    assert.deepEqual((await kaj.call("notes.list")).result, [...initialNotes, { text: "First purchase" }])

    // Removed, data kept: the code leaves the repo; adding it back finds the data.
    const rem = await s.owner.call("plugins.remove", { plugin: "notes" })
    assert.ok(rem.ok, JSON.stringify(rem))
    assert.ok(!fs.existsSync(path.join(s.root, "plugins/notes")))
    assert.ok(!JSON.parse(fs.readFileSync(path.join(s.root, "singular.json"), "utf8")).plugins.includes("./plugins/notes"))
    assert.equal(s.git("log", "-1", "--format=%s").trim(), "Remove Notes")
    assert.ok(!s.loader.plugin("notes"))
    s.git("revert", "--no-edit", "HEAD")
    await s.loader.sync()
    assert.deepEqual((await s.owner.call("notes.list")).result, [...initialNotes, { text: "First purchase" }])
    // Removed with its data: gone for good.
    await s.owner.call("plugins.remove", { plugin: "notes", data: true })
    s.git("revert", "--no-edit", "HEAD")
    await s.loader.sync()
    assert.deepEqual((await s.owner.call("notes.list")).result, initialNotes)
    assert.equal((await s.owner.call("plugins.remove", { plugin: "members" })).error, "bad_input")
  } finally {
    await s.close()
  }
})

test("Browse: public repos with the topic tag, the last list when the code host cannot be reached", async () => {
  let up = true
  const server = http.createServer((req, res) => {
    if (!up) {
      res.writeHead(503)
      return res.end()
    }
    assert.match(String(req.url), /q=topic:singular-plugin/)
    res.writeHead(200, { "content-type": "application/json" })
    res.end(JSON.stringify({ items: [{ full_name: "lindqvist/expenses", name: "expenses", description: "Receipts in.", owner: { login: "lindqvist" }, stargazers_count: 3 }] }))
  })
  await new Promise<void>((r) => server.listen(4818, "127.0.0.1", () => r()))
  process.env.SINGULAR_BROWSE_URL = "http://127.0.0.1:4818/search/repositories?q=topic:singular-plugin"
  const root = repo({}, { people: true })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    up = false
    await loader.start()
    const off: any = await loader.call("plugins.browse", {}, DEV_OWNER)
    assert.equal(off.offline, true)
    up = true
    const b: any = await loader.call("plugins.browse", { refresh: true }, DEV_OWNER)
    assert.deepEqual(b.list, [{ repo: "lindqvist/expenses", name: "Expenses", about: "Receipts in.", by: "lindqvist", stars: 3 }])
    up = false
    const stale: any = await loader.call("plugins.browse", { refresh: true }, DEV_OWNER)
    assert.equal(stale.stale, true)
    assert.equal(stale.list.length, 1)
    assert.match(stale.message, /can't be reached right now/)
  } finally {
    delete process.env.SINGULAR_BROWSE_URL
    await loader.stop()
    server.close()
    rm(root)
  }
})

test("the deployed app and its owner connector cannot change plugin code", async () => {
  const root = repo({ notes: notes() }, { people: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  try {
    await loader.start()
    const connection = loader.need<any>("connection")
    const rpc = async (name: string, args: unknown) =>
      (await connection.rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, DEV_OWNER)).result
    const names = (await rpc("search", {})).structuredContent.tools.map((t: any) => t.name)
    for (const action of ["read_file", "write_file", "save", "switch", "add", "remove", "roll_back"]) {
      const tool = `plugins.${action}`
      assert.ok(!names.includes(tool))
      await assert.rejects(loader.call(tool, {}, DEV_OWNER), { code: "no_such_tool" })
      assert.ok((await rpc("execute", { code: `call("${tool}", {})` })).isError)
    }
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("roll a plugin back in one call: its saves listed, an agent's roll back waits for a yes, then it is a new save with the old code, data kept", async () => {
  const root = repo({}, { people: true })
  gitInit(root)
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    await loader.start()
    loader.address = "http://127.0.0.1:4999"
    const as = (tool: string, input: unknown) => loader.call(tool, input, DEV_OWNER) as Promise<any>
    const tool = (says: string) => `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "Say it.", run: () => "${says}" })\n`
    await as("plugins.write_file", { plugin: "hello", path: "plugin.json", text: manifest("hello") })
    await as("plugins.write_file", { plugin: "hello", path: "views/list.tsx", text: VIEW })
    await as("plugins.write_file", { plugin: "hello", path: "tools/say.ts", text: tool("one") })
    assert.equal((await as("plugins.save", { plugin: "hello", message: "First" })).state, "running")
    await as("plugins.write_file", { plugin: "hello", path: "tools/say.ts", text: tool("two") })
    await as("plugins.write_file", { plugin: "hello", path: "tools/extra.ts", text: tool("extra") })
    assert.equal((await as("plugins.save", { plugin: "hello", message: "Second" })).state, "running")
    assert.equal(await as("hello.say", {}), "two")
    const v = await as("plugins.versions", { plugin: "hello" })
    assert.deepEqual(v.versions.map((x: any) => [x.message, !!x.now]), [["Second", true], ["First", false]])
    // An agent's roll back waits for its person's yes, with the files on the card.
    const c = loader.need("connection")
    const r = (await c.rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code: `tools.plugins.roll_back({ plugin: "hello", to: "${v.versions[1].short}" })` } } }, DEV_OWNER, {})).result
    assert.equal(r.structuredContent.error, "not_allowed")
    const done = await as("plugins.roll_back", { plugin: "hello", to: v.versions[1].short })
    assert.equal(done.rolledBackTo, v.versions[1].commit)
    assert.equal(await as("hello.say", {}), "one")
    assert.ok(!fs.existsSync(path.join(root, "plugins/hello/tools/extra.ts")))
    const after = await as("plugins.versions", { plugin: "hello" })
    assert.match(after.versions[0].message, /^Roll back to [0-9a-f]{7}: First$/)
    assert.equal(after.versions.length, 3, "a new save; nothing rewritten")
    await assert.rejects(as("plugins.roll_back", { plugin: "hello", to: "zzzzzzz" }), /has no save/)
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("roll back across a save that added a skill: the empty folder goes and it saves; a failed check through an agent shows its lines in approval(id)", async () => {
  const root = repo({}, { people: true })
  gitInit(root)
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    await loader.start()
    loader.address = "http://127.0.0.1:4999"
    const as = (tool: string, input: unknown) => loader.call(tool, input, DEV_OWNER) as Promise<any>
    await as("plugins.write_file", { plugin: "hello", path: "plugin.json", text: manifest("hello") })
    await as("plugins.write_file", { plugin: "hello", path: "views/list.tsx", text: VIEW })
    await as("plugins.write_file", { plugin: "hello", path: "migrations/001-hello.sql", text: "create table hello (id bigint generated always as identity primary key);\n" })
    assert.equal((await as("plugins.save", { plugin: "hello", message: "First" })).state, "running")
    await as("plugins.write_file", { plugin: "hello", path: "skills/greeting/SKILL.md", text: "---\nname: greeting\ndescription: When greeting someone.\n---\nSay hi.\n" })
    assert.equal((await as("plugins.save", { plugin: "hello", message: "Skill" })).state, "running")
    const v = await as("plugins.versions", { plugin: "hello" })
    const back = await as("plugins.roll_back", { plugin: "hello", to: v.versions[1].short })
    assert.equal(back.saved, true, JSON.stringify(back))
    assert.equal(back.state, "running")
    assert.ok(!fs.existsSync(path.join(root, "plugins/hello/skills")), "the emptied folder is gone")

    // A tool that fails after the yes with lines of detail: approval(id) gives them to the agent.
    await as("plugins.write_file", { plugin: "hello", path: "tools/wipe.ts", text: `import { tool, Refusal } from "@eliasstravik/singular"\nexport default tool({ does: "Delete", about: "Wipe.", run: () => { throw new Refusal("failed_check", "Not done.", { lines: ["first line", "second line"] }) } })\n` })
    assert.equal((await as("plugins.save", { plugin: "hello", message: "Wipe" })).state, "running")
    const c = loader.need<any>("connection")
    const run = async (code: string) => (await c.rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code } } }, DEV_OWNER, {})).result.structuredContent
    const asked = await run(`tools.hello.wipe({})`)
    assert.equal(asked.result.waitingForApproval, true, JSON.stringify(asked))
    const done = await loader.need<any>("approvals").answer(asked.result.id, DEV_OWNER, true, "approvals")
    assert.equal(done.state, "failed")
    const seen = await run(`approval("${asked.result.id}")`)
    assert.deepEqual(seen.result.outcome.detail.lines, ["first line", "second line"], JSON.stringify(seen))
  } finally {
    await loader.stop()
    rm(root)
  }
})

test("groups: share a plugin with Sales; its members get it, others don't; an agent's group change waits for a yes; only admins make groups", async () => {
  const s = await development(4830)
  try {
    for (const [p, t] of [["plugin.json", manifest("deals")], ["views/list.tsx", VIEW], ["tools/list.ts", `import { tool } from "@eliasstravik/singular"\nexport default tool({ does: "View", about: "Deals.", run: () => ["Acme"] })\n`]])
      assert.ok((await s.owner.call("plugins.write_file", { plugin: "deals", path: p, text: t })).ok)
    assert.equal((await s.owner.call("plugins.save", { plugin: "deals" })).result.state, "running")
    const kaj = await s.invite("kaj@acme.example", "Member", "Kaj Berg")
    const lena = await s.invite("lena@acme.example", "Member", "Lena Ek")
    assert.equal((await kaj.call("deals.list")).error, "not_shared")

    // The owner's agent makes the group: it waits for the owner's yes.
    const ownerId = (await s.owner.call("members.me")).result.id
    const rpc = s.loader.need<any>("connection")
    const made = (await rpc.rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "execute", arguments: { code: `tools.members.group_make({ name: "Sales", members: ["kaj@acme.example"] })` } } }, await s.people.person(ownerId))).result
    assert.equal(made.isError, false, made.content[0].text)
    assert.equal(made.structuredContent.result.waitingForApproval, true)
    const yes = (await s.owner.answer(made.structuredContent.result.id, true)).result
    assert.equal(yes.state, "done", JSON.stringify(yes.outcome))
    assert.equal(yes.outcome.result.name, "Sales")

    assert.ok((await s.owner.call("members.share_group", { plugin: "deals", group: "Sales" })).ok)
    assert.deepEqual((await kaj.call("deals.list")).result, ["Acme"], "a member of Sales has it")
    assert.equal((await lena.call("deals.list")).error, "not_shared", "someone outside Sales does not")
    assert.ok((await s.owner.call("members.group_add", { group: "Sales", member: "lena@acme.example" })).ok)
    assert.ok((await lena.call("deals.list")).ok)
    assert.ok((await s.owner.call("members.group_remove", { group: "sales", member: "kaj@acme.example" })).ok)
    assert.equal((await kaj.call("deals.list")).error, "not_shared")
    const groups = (await s.owner.call("members.groups")).result.groups
    assert.deepEqual(groups.map((g: any) => [g.name, g.members.map((m: any) => m.name), g.plugins]), [["Sales", ["Lena Ek"], ["deals"]]])
    assert.deepEqual((await s.owner.call("members.share", { plugin: "deals" })).result.groups.map((g: any) => [g.name, g.members]), [["Sales", 1]])
    // Only owners and admins make groups.
    assert.equal((await kaj.call("members.group_make", { name: "Mine" })).error, "not_allowed")
    assert.ok((await s.owner.call("members.group_delete", { group: "Sales" })).ok)
    assert.equal((await lena.call("deals.list")).error, "not_shared", "a deleted group shares nothing")
  } finally {
    await s.close()
  }
})
