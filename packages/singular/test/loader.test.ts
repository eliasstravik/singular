// The loader: reads the config, loads the plugins in order, connects them, and runs tools as a person.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { readConfig } from "../src/config.ts"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { manifestProblems } from "../src/manifest.ts"
import { manifest, notes, repo, rm, VIEW, write } from "./helpers.ts"

const start = async (root: string) => {
  const l = new Loader(root, { mode: "dev", log: () => {} })
  const r = await l.start()
  return { l, r }
}

test("a plugin with a table and tools loads, gets its seed data in dev, and its tools run as the person", async () => {
  const root = repo({ notes: notes() })
  const { l, r } = await start(root)
  try {
    assert.equal(r.ok, true)
    assert.deepEqual(
      l.plugins().map((p) => [p.name, p.state, p.from]),
      [
        ["storage", "running", "base"],
        ["notes", "running", "repo"],
      ],
    )
    assert.deepEqual(
      l.tools().map((t) => [t.name, t.does]),
      [
        ["notes.add", "Edit"],
        ["notes.list", "View"],
      ],
    )
    await l.call("notes.add", { text: "Call the bank" }, DEV_OWNER)
    assert.deepEqual(await l.call("notes.list", {}, DEV_OWNER), [{ text: "Order more flour" }, { text: "Call the bank" }])
  } finally {
    await l.stop()
    rm(root)
  }
})

test("a refusal says why and what to do next", async () => {
  const root = repo({ notes: notes() })
  const { l } = await start(root)
  try {
    await assert.rejects(l.call("notes.ad", {}, DEV_OWNER), (e: any) => e.code === "no_such_tool" && e.detail.closest[0] === "notes.add" && /Did you mean notes\.add/.test(e.message))
    await assert.rejects(l.call("notes.add", { txt: "x" }, DEV_OWNER), (e: any) => e.code === "bad_input" && /input\.text is missing/.test(e.message) && /input\.txt is not something this tool takes/.test(e.message))
    await assert.rejects(l.call("notes.add", { text: 5 }, DEV_OWNER), (e: any) => e.code === "bad_input" && /must be text/.test(e.message))
    // A dry run checks the call and runs nothing.
    assert.deepEqual(await l.call("notes.add", { text: "x" }, DEV_OWNER, { dryRun: true }), { wouldRun: "notes.add", does: "Edit", as: "You", input: { text: "x" } })
    assert.equal((await l.call("notes.list", {}, DEV_OWNER) as any[]).length, 1)
  } finally {
    await l.stop()
    rm(root)
  }
})

test("one broken plugin is reported and the rest run; what a plugin names but lacks is listed, and it still loads", async () => {
  const root = repo({
    broken: { "plugin.json": manifest("broken", { colour: "red" }), "views/a.tsx": VIEW },
    badtool: { "plugin.json": manifest("badtool"), "views/a.tsx": VIEW, "tools/x.ts": "export default { about: 'x', run() {} }\n" },
    invoices: { "plugin.json": manifest("invoices", { uses: ["contacts.find", "notes.list"] }), "views/a.tsx": VIEW },
    notes: notes(),
  })
  const { l } = await start(root)
  try {
    const by = Object.fromEntries(l.plugins().map((p) => [p.name, p]))
    assert.equal(by.broken!.state, "failed")
    assert.match(by.broken!.problem!, /"colour" is not a field of plugin\.json/)
    assert.equal(by.badtool!.state, "failed")
    assert.match(by.badtool!.problem!, /must say what it does: View, Edit, Send, Spend, Delete/)
    assert.equal(by.invoices!.state, "running")
    assert.deepEqual(by.invoices!.missing, ["contacts.find"])
    assert.equal(by.notes!.state, "running")
  } finally {
    await l.stop()
    rm(root)
  }
})

test("the manifest: plain data, names the frame keeps are refused", async () => {
  for (const name of ["plugins", "settings", "sign-in", "join", "agent", "p"]) {
    assert.match(manifestProblems({ name, title: "X", about: "x" }).join(" "), /an address the frame keeps for itself/, name)
  }
  assert.match(manifestProblems({ name: "Notes", title: "X", about: "x" }).join(" "), /lower case/)
  assert.match(manifestProblems({ name: "notes", about: "x" }).join(" "), /"title" is missing/)
  assert.match(manifestProblems({ name: "notes", title: "N", about: "x", uses: ["notes"] }).join(" "), /plugin\.tool/)
  assert.match(manifestProblems({ name: "notes", title: "N", about: "x", main: "../x.ts" }).join(" "), /inside the plugin's folder/)
  assert.deepEqual(manifestProblems({ name: "notes", title: "Notes", about: "x", reaches: ["api.example.com"], uses: ["contacts.find"], accounts: [], places: { public: { tools: ["book"], front: true }, app: { view: "list" } } }), [])
  // Public pages live under places.public now; the old top-level field is refused with the fields there are.
  assert.match(manifestProblems({ name: "notes", title: "N", about: "x", public: [] }).join(" "), /"public" is not a field/)
  // plugin.json is a published JSON Schema (plugin.schema.json, in the package), checked with Ajv; editors use it.
  const { Ajv } = await import("ajv")
  const { PLUGIN_SCHEMA } = await import("../src/manifest.ts")
  assert.ok(new Ajv({ strict: false }).validateSchema(PLUGIN_SCHEMA), "the schema is a valid JSON Schema")
  assert.ok(JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).files.includes("plugin.schema.json"), "it ships")
  assert.deepEqual(manifestProblems({ $schema: "../../node_modules/@eliasstravik/singular/plugin.schema.json", name: "notes", title: "N", about: "x" }), [])
  assert.match(manifestProblems({ name: "notes", title: "N", about: "x", places: { sidebar: { foo: 1 } } }).join(" "), /places\.sidebar\.foo" is not a field \(it has: view, count\)/)
  for (const dir of fs.readdirSync(new URL("../base/", import.meta.url))) {
    const f = new URL(`../base/${dir}/plugin.json`, import.meta.url)
    if (fs.existsSync(f)) assert.deepEqual(manifestProblems(JSON.parse(fs.readFileSync(f, "utf8")), { base: true }), [], dir)
  }
  assert.match(manifestProblems({ name: "notes", title: "N", about: "x", places: { public: { tools: "book" } } }).join(" "), /places\.public\.tools/)
})

test("the config: a bad one stops before anything runs, with what to fix", async () => {
  const root = repo({})
  try {
    fs.writeFileSync(path.join(root, "singular.json"), JSON.stringify({ plugins: ["base:storage", "base:nothing"] }))
    let { l, r } = await start(root)
    assert.equal(r.ok, false)
    assert.match(r.fatal!, /"name" is missing/)
    await l.stop()
    fs.writeFileSync(path.join(root, "singular.json"), JSON.stringify({ name: "Acme", plugins: ["base:storage", "base:nothing"] }))
    ;({ l, r } = await start(root))
    assert.match(l.plugin("nothing")!.problem!, /The base pack has no "nothing". It has: base:accounts, base:activity, base:agent, base:clients, base:hosting, base:live, base:mail, base:members, base:plugins, base:services, base:skills, base:storage, base:triggers/)
    await l.stop()
  } finally {
    rm(root)
  }
})

test("a reload picks up a saved tool and the helper file it imports, and only that plugin reloads", async () => {
  const root = repo({
    notes: {
      ...notes(),
      "lib.ts": "export const word = 'one'\n",
      "tools/word.ts": `import { tool } from "@eliasstravik/singular"\nimport { word } from "../lib.ts"\nexport default tool({ does: "View", about: "A word.", run: () => word })\n`,
    },
  })
  const { l } = await start(root)
  try {
    assert.equal(await l.call("notes.word", {}, DEV_OWNER), "one")
    write(root, "plugins/notes", { "lib.ts": "export const word = 'two'\n", "migrations/002-tags.sql": "create table tags (name text primary key);\n" })
    const p = await l.reload("notes")
    assert.equal(p!.state, "running")
    assert.equal(await l.call("notes.word", {}, DEV_OWNER), "two")
    // The seed ran once, not again on reload; the new migration ran.
    assert.equal((await l.call("notes.list", {}, DEV_OWNER) as any[]).length, 1)
    assert.equal(l.pluginFor(path.join("plugins", "notes", "lib.ts")), "notes")
    assert.equal(l.pluginFor("singular.json"), undefined)
  } finally {
    await l.stop()
    rm(root)
  }
})

test("a reload never leaves a gap: calls made while a plugin's files load again still find its tools", async () => {
  const root = repo({ notes: notes() })
  const { l } = await start(root)
  try {
    write(root, "plugins/notes", { "lib.ts": "export const x = 1\n" })
    const reloading = l.reload("notes")
    const during: unknown[] = []
    let done = false
    void reloading.finally(() => (done = true))
    while (!done) {
      during.push(await l.call("notes.list", {}, DEV_OWNER).then(() => "ok", (e) => e.code))
      await new Promise((r) => setImmediate(r))
    }
    assert.equal((await reloading)!.state, "running")
    assert.ok(during.length > 0)
    assert.deepEqual(during.filter((x) => x !== "ok"), [], "no call saw the plugin missing")
  } finally {
    await l.stop()
    rm(root)
  }
})

test("a tool's input: none is {} for an object, and a type may be a list like [\"number\", \"null\"]", async () => {
  const root = repo({
    crm: {
      "plugin.json": manifest("crm"),
      "views/a.tsx": VIEW,
      "tools/active.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Active ones.", input: { type: "object", properties: {} }, run: (i) => ({ got: i }) })
`,
      "tools/needs.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Needs a name.", input: { type: "object", properties: { name: { type: "string" } }, required: ["name"] }, run: (i) => i })
`,
      "tools/link.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Set or clear a company.", input: { type: "object", properties: { company_id: { type: ["number", "null"] } }, required: ["company_id"] }, run: (i) => i })
`,
    },
  })
  const l = new Loader(root, { mode: "dev", log: () => {} })
  await l.start()
  try {
    assert.equal(l.plugin("crm")!.state, "running", l.plugin("crm")!.problem)
    assert.deepEqual(await l.call("crm.active", undefined, DEV_OWNER), { got: {} })
    await assert.rejects(l.call("crm.needs", undefined, DEV_OWNER), /input\.name is missing/)
    assert.deepEqual(await l.call("crm.link", { company_id: 7 }, DEV_OWNER), { company_id: 7 })
    assert.deepEqual(await l.call("crm.link", { company_id: null }, DEV_OWNER), { company_id: null })
    await assert.rejects(l.call("crm.link", { company_id: "7" }, DEV_OWNER), /input\.company_id must be a number or null/)
  } finally {
    await l.stop()
    rm(root)
  }
  const { schemaProblems } = await import("../src/schema.ts")
  assert.deepEqual(schemaProblems({ type: "object", properties: { a: { type: ["number", "null"] } } }), [])
  assert.match(schemaProblems({ type: "object", properties: { a: { type: ["number", "nothing"] } } }).join(), /"nothing" is not one of/)
})

test("an older config's base:approvals (or base:inbox) is passed over: Approvals left the base pack", () => {
  const root = repo({}, { people: true })
  try {
    const file = path.join(root, "singular.json")
    const c = JSON.parse(fs.readFileSync(file, "utf8"))
    fs.writeFileSync(file, JSON.stringify({ ...c, plugins: [...c.plugins, "base:approvals", "base:inbox"] }))
    const plugins = readConfig(root).plugins
    assert.ok(!plugins.includes("base:approvals"))
    assert.ok(!plugins.includes("base:inbox"))
    assert.deepEqual(plugins, c.plugins)
  } finally {
    rm(root)
  }
})

test("input checking is JSON Schema (Ajv), said in plain words: oneOf, pattern and format too", async () => {
  const { inputProblems, schemaProblems } = await import("../src/schema.ts")
  const order = {
    type: "object",
    properties: {
      code: { type: "string", pattern: "^[A-Z]{3}-\\d+$" },
      when: { type: "string", format: "date" },
      email: { type: "string", format: "email" },
      to: { oneOf: [{ type: "string", format: "email" }, { type: "object", properties: { member: { type: "string" } }, required: ["member"] }] },
      qty: { type: "integer", minimum: 1, maximum: 99 },
      note: { type: ["string", "null"], maxLength: 10 },
    },
    required: ["code"],
  } as const
  assert.deepEqual(inputProblems(order as any, { code: "ABC-12", when: "2026-12-02", email: "kaj@acme.example", to: { member: "m_1" }, qty: 3, note: null }), [])
  assert.deepEqual(inputProblems(order as any, { code: "ABC-12", to: "kaj@acme.example" }), [], "the first form of the oneOf")
  assert.deepEqual(inputProblems(order as any, { code: "abc", when: "tomorrow", email: "kaj", to: 5, qty: 0, note: "far too long a note", extra: true }), [
    "input.extra is not something this tool takes (it takes: code, when, email, to, qty, note).",
    "input.code is not in the right form (it must match ^[A-Z]{3}-\\d+$).",
    "input.when must be a date, like 2026-12-02.",
    "input.email must be an email address.",
    "input.to must be one of its forms: an email address; or an object with member.",
    "input.qty must be at least 1.",
    "input.note must be at most 10 characters.",
  ])
  assert.deepEqual(inputProblems(order as any, { to: { member: 1 } }), ["input.code is missing.", "input.to must be one of its forms: an email address; or an object with member."])
  assert.deepEqual(inputProblems({ type: "object", properties: { items: { type: "array", items: { type: "integer" } } } }, { items: [1, 2.5] }), ["input.items[1] must be a whole number."])
  assert.deepEqual(inputProblems(undefined, { a: 1 }), ["This tool takes no input."])
  // A schema JSON Schema would not take is a check problem.
  assert.match(schemaProblems({ type: "object", properties: { code: { type: "string", pattern: "([" } } }).join(" "), /regular expression/i)
})

test("an address on this machine or a private network is told apart from one outside (local-network)", async () => {
  const { isLocal } = await import("../src/keys.ts")
  for (const a of ["http://127.0.0.1:5432/", "http://localhost/", "http://vault:4300/", "http://10.1.2.3/", "http://172.20.0.1/", "http://192.168.1.1/", "http://169.254.169.254/latest", "http://[::1]/", "http://[fd00::1]/", "http://[::ffff:10.0.0.1]/", "http://printer.local/", "http://db.internal/", "http://100.100.1.1/"])
    assert.equal(await isLocal(new URL(a)), true, a)
  for (const a of ["https://api.example.com/", "https://8.8.8.8/", "https://[2001:4860:4860::8888]/"]) assert.equal(await isLocal(new URL(a)), false, a)
})
