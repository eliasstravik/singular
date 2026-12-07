// The screens: the frame as each role sees it, a plugin's screens built and served, Approvals, the business's name and
// logo, the sign-in pages drawn with the kit, and the chat's screens and approval card. Real mode.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { serve } from "../src/dev.ts"
import { checkRepo } from "../src/inspect.ts"
import { Loader } from "../src/loader.ts"
import { manifestProblems } from "../src/manifest.ts"
import type { Person } from "../src/types.ts"
import { Browser, manifest, notesWithDelete, repo, rm } from "./helpers.ts"

const PW = "correct horse battery"
const VIEW = `import { Badge, Table, TableBody, TableCell, TableRow, useTool } from "@eliasstravik/singular/kit"
import { useState } from "react"
export default function List() {
  const notes = useTool<{ text: string }[]>("notes.list")
  const [n] = useState(0)
  return <Table><TableBody>{(notes.data ?? []).map((x) => <TableRow key={x.text}><TableCell className="text-destructive">{x.text}</TableCell></TableRow>)}</TableBody></Table>
}
`

function plugin() {
  return {
    ...notesWithDelete(),
    "plugin.json": manifest("notes", { places: { sidebar: { count: "count" }, chat: { list: "list" } } }),
    "views/list.tsx": VIEW,
    "tools/count.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "How many notes.", run: async (_i, ctx) => ({ count: (await ctx.db.query("select id from notes")).length }) })
`,
  }
}

async function real(port: number) {
  const root = repo({ notes: plugin() }, { people: true })
  const loader = new Loader(root, { mode: "real", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins))
  const server = await serve(loader, port)
  const people = loader.need<any>("people")
  const close = async () => {
    await server.close()
    await loader.stop()
    rm(root)
  }
  const http = (p: string) => fetch(server.address + p)
  return { root, loader, people, address: server.address, close, http }
}

async function owner(s: Awaited<ReturnType<typeof real>>) {
  const b = new Browser(s.address)
  const { link } = await s.people.ownerLink()
  await b.go(link, { email: "elias@acme.example", password: PW })
  const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await b.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
  assert.equal((await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })).location, "/")
  return b
}

async function invite(s: { address: string }, by: Browser, email: string, role: string, name: string) {
  const { result } = await by.call("members.invite", { email, role })
  const b = new Browser(s.address)
  assert.equal((await b.go(result.link, { name, password: PW })).status, 303)
  return b
}

test("the frame as each role sees it, and a plugin's screens built and served", async () => {
  const s = await real(4760)
  try {
    const anon = new Browser(s.address)
    assert.equal((await anon.go("/notes")).location, "/sign-in?next=%2Fnotes")
    // The sign-in page is drawn by the app from plain data, with the plain page for a browser without script.
    const signIn = await anon.go("/sign-in")
    assert.match(signIn.text, /id="singular-boot">\{"surface":"page","page":\{[^<]*"title":"Sign in to Acme"/)
    assert.match(signIn.text, /<noscript><main>[\s\S]*<form method="post" action="\/sign-in">/)
    assert.match(String(signIn.headers.get("content-security-policy")), /script-src 'self'/)

    const b = await owner(s)
    await b.call("notes.add", { text: "Order more flour" })
    const page = await b.go("/notes")
    assert.equal(page.status, 200)
    assert.match(page.text, /<script type="module" crossorigin src="\/_ui\/assets\/index-[\w-]+\.js">/)
    const f = (await b.call("ui.frame")).result
    assert.equal(f.business, "Acme")
    assert.equal(f.me.role, "Owner")
    assert.equal(f.me.email, "elias@acme.example")
    assert.deepEqual(f.sidebar, [{ name: "notes", title: "Notes", view: "list", count: 1 }])
    assert.deepEqual(f.settings.map((x: any) => x.id), ["you", "members", "system"])
    assert.equal(f.approvals, 0)
    assert.deepEqual(f.brand, { name: "Acme" })
    assert.deepEqual(f.prefs.sidebar, { hidden: [], groups: {}, made: [] })

    // A screen is its view file bundled for the browser, with React and the kit left to the frame.
    const js = await b.go("/_ui/screen/notes/list.js")
    assert.match(js.text, /__singular\.define\("notes\/list", __singularScreen\.default\)/)
    assert.match(js.text, /__singular\.modules\["@eliasstravik\/singular\/kit"\]/)
    assert.doesNotMatch(js.text, /function useState/, "React is the frame's own")
    const css = await b.go("/_ui/screens.css")
    assert.match(css.text, /@layer screens[\s\S]*\.text-destructive/)
    const asset = await b.go(`/_ui/assets/${/index-[\w-]+\.js/.exec(page.text)![0]}`)
    assert.equal(asset.status, 200)
    assert.match(String(asset.headers.get("cache-control")), /immutable/)

    // A member sees what is shared with them, a read-only Members list, and no System.
    const kaj = await invite(s, b, "kaj@acme.example", "Member", "Kaj Berg")
    const kf = (await kaj.call("ui.frame")).result
    assert.deepEqual(kf.sidebar, [])
    assert.deepEqual(kf.settings.map((x: any) => x.id), ["you", "members"])
    assert.equal(kf.ask, "elias")
    assert.match((await kaj.go("/_ui/screen/notes/list.js")).text, /__singular\.fail\("notes\/list", "Notes is not shared with you/)
    assert.equal((await kaj.call("ui.plugin", { plugin: "notes" })).message, "You can't open this. Ask elias.")
    assert.equal((await kaj.call("ui.system")).error, "not_allowed")
    // A guest: only You.
    const petra = await invite(s, b, "petra@acme.example", "Guest", "Petra Holm")
    assert.deepEqual((await petra.call("ui.frame")).result.settings.map((x: any) => x.id), ["you"])

    // Shared with everyone at the business: Kaj sees it, with Share to look at but not change.
    await b.call("members.share_general", { plugin: "notes", general: "business" })
    assert.deepEqual((await kaj.call("ui.frame")).result.sidebar.map((x: any) => x.name), ["notes"])
    const info = (await kaj.call("ui.plugin", { plugin: "notes" })).result
    assert.deepEqual([info.mayShare, info.mayChange, info.maker.name], [true, false, "elias"])
    const d = (await b.call("ui.details", { plugin: "notes" })).result
    assert.deepEqual(Object.fromEntries(d.rows.slice(0, 4)), { "Made by": "You", "Shared with": "Anyone at Acme", From: "Built here, in Acme's repo", Parts: "A page, 4 tools, 1 table change" })

    // Your own choices.
    assert.equal((await b.call("ui.set_pref", { key: "theme", value: "dark" })).result.theme, "dark")
    assert.equal((await b.call("ui.set_pref", { key: "theme", value: "purple" })).error, "bad_input")
    assert.equal((await kaj.call("ui.prefs")).result.theme, "system")

    // The calls come only from this Singular's own pages.
    const foreign = await fetch(`${s.address}/_ui/call`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example", "x-singular": "1", cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join("; ") }, body: JSON.stringify({ tool: "ui.frame" }) })
    assert.equal(foreign.status, 403)
  } finally {
    await s.close()
  }
})

test("Approvals: what waits for a yes, answered in the browser, with the count in the frame and a history", async () => {
  const s = await real(4762)
  try {
    const b = await owner(s)
    const kaj = await invite(s, b, "kaj@acme.example", "Member", "Kaj Berg")

    // The Inbox, its notifications and change requests are gone.
    for (const t of ["inbox.list", "inbox.notifications", "inbox.ask_change", "approvals.ask_change", "approvals.notifications"]) assert.equal((await b.call(t)).error, "no_such_tool", t)
    const old = await fetch(`${s.address}/_inbox/answer`, { method: "POST", headers: { "content-type": "application/json", origin: s.address, "x-singular": "1", cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join("; ") }, body: JSON.stringify({ id: "x", yes: true }) })
    assert.equal(old.status, 404)

    // A member who made a plugin asks to share it wider: an admin answers, on the Approvals page.
    const kajP: Person = (await s.people.person("kaj@acme.example"))!
    await s.people.setMaker("notes", kajP.id)
    await b.call("members.share_general", { plugin: "notes", general: "invited" })
    const wait = (await kaj.call("members.share_general", { plugin: "notes", general: "business" })).result
    assert.equal(wait.waitingForApproval, true)
    const forOwner = (await b.call("approvals.list", { plugin: "notes" })).result.waiting
    assert.deepEqual([forOwner[0].kind, forOwner[0].title, forOwner[0].mayAnswer], ["Share", "Share Notes with anyone at Acme?", true])
    assert.equal((await b.call("approvals.count")).result.count, 1)
    assert.equal((await b.call("ui.frame")).result.approvals, 1)
    assert.equal((await kaj.call("ui.frame")).result.approvals, 0, "Kaj asked: it is not his to answer")
    const kl = (await kaj.call("approvals.list")).result
    assert.deepEqual([kl.waiting.length, kl.sent[0].id], [0, wait.id])
    // Kaj cannot answer his own; the page's answer needs this Singular's own page.
    assert.equal((await kaj.answer(wait.id, true)).error, "not_allowed")
    const bare = await fetch(`${s.address}/_approvals/answer`, { method: "POST", headers: { "content-type": "application/json", origin: s.address, cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join("; ") }, body: JSON.stringify({ id: wait.id, yes: true }) })
    assert.equal(bare.status, 403)
    const yes = await b.answer(wait.id, true)
    assert.deepEqual([yes.ok, yes.result.state, yes.result.where], [true, "done", "approvals"])
    assert.equal((await b.answer(wait.id, false)).result.state, "done", "answered once")
    assert.equal((await kaj.call("members.share", { plugin: "notes" })).result.general, "business")
    const history = (await b.call("approvals.list")).result
    assert.deepEqual([history.waiting.length, history.answered[0].answeredBy, history.answered[0].where], [0, "elias", "approvals"])
    assert.equal((await kaj.call("approvals.list")).result.answered[0].id, wait.id, "the asker sees how it went")
    assert.equal((await b.call("ui.frame")).result.approvals, 0)

    // Answered on the page it is about.
    const other = (await kaj.call("members.share_general", { plugin: "notes", general: "link" })).result
    assert.equal(other.waitingForApproval, true, JSON.stringify(other))
    assert.deepEqual([(await b.answer(other.id, false, "page")).result.where, (await b.call("approvals.list")).result.answered[0].state], ["page", "declined"])

    // Kaj withdraws what he asked.
    const again = (await kaj.call("members.share_general", { plugin: "notes", general: "link" })).result
    assert.equal((await kaj.call("approvals.withdraw", { id: again.id })).result.where, "withdrawn")
    assert.equal((await b.call("approvals.withdraw", { id: again.id })).error, "bad_input", "only the asker withdraws")
    assert.equal((await b.call("approvals.list")).result.waiting.length, 0)
  } finally {
    await s.close()
  }
})

test("the web app: Approvals first in your menu with its count and dot, its own page, and no inbox or bell anywhere", async () => {
  const ui = path.join(import.meta.dirname, "..", "ui", "src")
  const read = (f: string) => fs.readFileSync(path.join(ui, f), "utf8")
  const sidebar = read("frame/sidebar.tsx")
  // The menu: Approvals (with its count) above Plugins and Settings, where shadcn's menu has Notifications.
  const menu = sidebar.slice(sidebar.indexOf("<DropdownMenuHeader"))
  const [a, p, st] = ["<ShieldCheck />\n                  {format().t(\"frame.approvals\")}", "<Puzzle />\n                  {format().t(\"frame.plugins\")}", "<Settings2 />\n                {format().t(\"frame.settings\")}"].map((t) => menu.indexOf(t))
  assert.ok(a > 0 && a < p! && p! < st!, "Approvals, then Plugins, then Settings")
  assert.match(menu, /waiting > 0 && \(\s*<span data-slot="approvals-count"/, "its count, only while something waits")
  assert.match(sidebar, /dot && waiting > 0 && <span data-slot="approvals-dot"/, "a dot on the avatar, only while something waits")
  assert.match(read("frame/where.ts"), /"approvals"/)
  // Nothing of the inbox, the bell or its notifications is left (the chat protocol's own "ui/notifications/…" are not ours).
  const all = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(path.join(d, e.name)) : [path.join(d, e.name)]))
  for (const f of all(ui).filter((f) => /\.tsx?$/.test(f) && !f.endsWith("icons.ts")))
    assert.equal(fs.readFileSync(f, "utf8").match(/\binbox\b|<Bell\b|BellIcon|"notifications?"|notification (?:count|banner|bell)/i)?.[0], undefined, path.relative(ui, f))
})

test("the business's name, second line, colour and logo (owners and admins), and each person's own sidebar", async () => {
  const s = await real(4766)
  try {
    const b = await owner(s)
    const kaj = await invite(s, b, "kaj@acme.example", "Member", "Kaj Berg")
    assert.equal((await kaj.call("ui.business", { name: "Kaj's" })).error, "not_allowed")
    assert.equal((await b.call("ui.business", { name: "" })).error, "bad_input")
    assert.equal((await b.call("ui.business", { color: "blue" })).error, "bad_input")
    assert.equal((await b.call("ui.business", { tagline: "x".repeat(81) })).error, "bad_input")
    assert.equal((await b.call("ui.business", { logo: "data:image/svg+xml;base64,PHN2Zz4=" })).error, "bad_input", "no SVG")
    assert.equal((await b.call("ui.business", { logo: "data:image/png;base64," + Buffer.from("not a png").toString("base64") })).error, "bad_input", "it must be the picture it says")
    const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(513 * 1024)])
    assert.equal((await b.call("ui.business", { logo: "data:image/png;base64," + big.toString("base64") })).error, "bad_input", "at most 512 KB")
    assert.equal((await s.http("/_ui/logo")).status, 404)

    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
    const set = (await b.call("ui.business", { name: "Acme Bakery", tagline: "Since 1921", color: "#2563EB", logo: "data:image/png;base64," + png.toString("base64") })).result
    assert.deepEqual({ ...set, logo: undefined }, { name: "Acme Bakery", tagline: "Since 1921", color: "#2563eb", logo: undefined })
    assert.match(set.logo, /^\/_ui\/logo\?v=[0-9a-f]{12}$/)
    const k = (await kaj.call("ui.frame")).result
    assert.deepEqual(k.brand, set, "everyone sees it, read-only")
    assert.equal(k.business, "Acme Bakery")
    const logo = await s.http(set.logo)
    assert.deepEqual([logo.status, logo.headers.get("content-type"), logo.headers.get("x-content-type-options")], [200, "image/png", "nosniff"])
    assert.match(String(logo.headers.get("cache-control")), /immutable/)
    assert.deepEqual(Buffer.from(await logo.arrayBuffer()), png)
    // The logo is the tab's icon; the app's icon takes the brand colour.
    const page = await b.go("/settings")
    assert.ok(page.text.includes(`<link rel="icon" href="${set.logo}">`), "favicon")
    assert.match((await s.http("/_ui/icon/app.svg")).headers.get("content-type") ?? "", /svg/)
    assert.match(await (await s.http("/_ui/icon/app.svg")).text(), /#2563eb/i)
    // Cleared: back to the letter.
    const cleared = (await b.call("ui.business", { tagline: "", color: "", logo: null })).result
    assert.deepEqual(cleared, { name: "Acme Bakery" })
    assert.equal((await s.http("/_ui/logo")).status, 404)
    assert.ok(!(await b.go("/settings")).text.includes("/_ui/logo"))

    // A plugin names its sidebar group and icon in plugin.json.
    const m = { name: "x", title: "X", about: "X." }
    assert.deepEqual(manifestProblems({ ...m, category: "Sales", icon: "Calendar" }), [])
    assert.equal(manifestProblems({ ...m, category: "x".repeat(31) }).length, 1)
    assert.equal(manifestProblems({ ...m, icon: "<svg>" }).length, 1)

    // Each person's own sidebar: hidden plugins, groups.
    const layout = { hidden: ["notes"], groups: { notes: "Kitchen" }, made: ["Kitchen"] }
    const laid = await kaj.call("ui.sidebar", layout)
    assert.deepEqual(laid.result, layout, JSON.stringify(laid))
    assert.deepEqual((await kaj.call("ui.frame")).result.prefs.sidebar, layout)
    assert.deepEqual((await b.call("ui.frame")).result.prefs.sidebar, { hidden: [], groups: {}, made: [] }, "only Kaj's")
    assert.equal((await kaj.call("ui.sidebar", { hidden: ["x".repeat(41)], groups: {}, made: [] })).error, "bad_input")
    assert.equal((await kaj.call("ui.sidebar", { hidden: [], groups: { notes: "" }, made: [] })).error, "bad_input")
  } finally {
    await s.close()
  }
})

test("in the chat: one screen with its code, the approval card only the person's click answers, a tool's own screen", async () => {
  const s = await real(4764)
  try {
    const b = await owner(s)
    const me: Person = (await s.people.person("elias@acme.example"))!
    await b.call("notes.add", { text: "Order more flour" })
    const rpc = s.loader.need<any>("connection").rpc
    const callTool = async (name: string, args: unknown) => (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, me)).result

    const listed = (await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, me, { apps: true })).result.tools
    assert.match(listed.find((t: any) => t.name === "show")._meta.ui.resourceUri, /^ui:\/\/singular\/app\/[0-9a-f]{12}$/)
    assert.deepEqual(listed.find((t: any) => t.name === "answer")._meta.ui.visibility, ["app"])
    const res = (await rpc({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "ui://singular/app" } }, me)).result.contents[0]
    assert.equal(res.mimeType, "text/html;profile=mcp-app")
    assert.match(res.text, /id="singular-boot">\{"surface":"chat"\}/)
    assert.match(res.text, /<script type="module">/)
    assert.doesNotMatch(res.text, /src="\/_ui\//, "everything inline: the chat's frame cannot reach this address")

    const shown = await callTool("show", { view: "notes" })
    assert.equal(shown._meta.singular.business, "Acme")
    assert.equal(shown._meta.singular.screen.title, "Notes")
    assert.match(shown._meta.singular.screen.code, /__singular\.define\("notes\/list"/)
    assert.equal(shown.structuredContent.code, undefined, "the agent reads a link, not code")

    // A tool whose plugin names a screen for its answer shows it.
    const listedNotes = await callTool("call", { tool: "notes.list" })
    assert.deepEqual(listedNotes._meta.singular.screen.input, { result: [{ text: "Order more flour" }] })

    // A delete waits; the card holds a key the agent never reads, and only that answers it.
    const asked = await callTool("call", { tool: "notes.clear" })
    assert.equal(asked.structuredContent.waitingForApproval, true)
    assert.equal(asked.structuredContent.key, undefined)
    const card = asked._meta.singular
    assert.deepEqual([card.approval.kind, card.approval.title], ["Delete", "Delete every note?"])
    const guess = await callTool("answer", { id: asked.structuredContent.id, yes: true, key: "x".repeat(43) })
    assert.equal(guess.structuredContent.error, "not_allowed")
    const done = await callTool("answer", { id: asked.structuredContent.id, yes: true, key: card.key })
    assert.deepEqual([done.structuredContent.state, done.structuredContent.where, done.structuredContent.outcome.result.deleted], ["done", "chat", 1])
    // Answered in the chat, it reads answered on the Approvals page too.
    assert.equal((await b.call("approvals.list")).result.answered[0].where, "chat")

    // The screen's own code, for the page in the chat when it moves around after Expand.
    const sc = await callTool("screen", { view: "notes.list" })
    assert.match(sc.structuredContent.code, /notes\/list/)
  } finally {
    await s.close()
  }
})

test("check: a plugin's places name screens and tools it has, and every screen builds", async () => {
  const root = repo({
    notes: {
      ...plugin(),
      "plugin.json": manifest("notes", { places: { sidebar: { view: "board", count: "nope" }, settings: { title: "Notes" }, chat: { list: "list" }, door: true } }),
    },
    broken: { "plugin.json": manifest("broken", { places: { chat: { missing: "list" } } }), "views/list.tsx": "export default function () { return <div> }\n", "views/details.tsx": "export default () => null\n" },
  }, { people: true })
  try {
    const r = await checkRepo(root)
    const notes = r.plugins.find((p) => p.name === "notes")!
    assert.match(notes.problems.join("\n"), /"places\.door" is not a place/)
    assert.match(notes.problems.join("\n"), /"places\.settings" is \{ "title"/)
    const broken = r.plugins.find((p) => p.name === "broken")!
    assert.match(broken.problems.join("\n"), /views\/list: .*\(line 1\)/)
    assert.match(broken.problems.join("\n"), /places\.chat names the tool "missing", and broken has no such tool/)
    assert.match(broken.problems.join("\n"), /views\/details is the frame's own page/)
  } finally {
    rm(root)
  }
})

test("the web app that ships is built from its source (npm run build:ui -w packages/singular)", async () => {
  const fs = await import("node:fs")
  const path = await import("node:path")
  // @ts-ignore: a plain script beside the app's source
  const { sourceHash } = await import("../ui/hash.mjs")
  const dir = path.join(import.meta.dirname, "..", "base", "ui", "dist")
  assert.equal(fs.readFileSync(path.join(dir, "source.sha256"), "utf8").trim(), sourceHash())
})

test("the kit's list of parts (docs/kit, served through search) names every part the kit exports", () => {
  const ui = path.join(import.meta.dirname, "..", "ui", "src")
  const kit = fs.readFileSync(path.join(ui, "kit.ts"), "utf8")
  const names: string[] = []
  for (const m of kit.matchAll(/export \* from "\.\/components\/ui\/([a-z-]+)"/g)) {
    const t = fs.readFileSync(path.join(ui, "components", "ui", `${m[1]}.tsx`), "utf8")
    for (const x of t.matchAll(/export\s*\{([^}]*)\}/gs)) names.push(...x[1]!.split(",").map((s) => s.trim().split(" as ").pop()!).filter((n) => n && !/Variants$/.test(n)))
    for (const x of t.matchAll(/export (?:function|const) ([A-Z]\w+)/g)) names.push(x[1]!)
  }
  for (const m of kit.matchAll(/export \{([^}]*)\}/g)) names.push(...m[1]!.split(",").map((s) => s.trim()).filter(Boolean))
  for (const m of kit.matchAll(/export (?:async )?(?:function|const) (\w+)/g)) if (!["installShared", "CHAT_ROWS"].includes(m[1]!)) names.push(m[1]!)
  const doc = fs.readFileSync(path.join(import.meta.dirname, "..", "docs", "kit.md"), "utf8")
  const missing = names.filter((n) => !doc.includes(`\`${n}`))
  assert.deepEqual(missing, [], "every kit part is in docs/kit.md")
  // and the other way: the table of parts names nothing the kit does not have
  const table = doc.slice(doc.indexOf("## Parts"), doc.indexOf("\n## ", doc.indexOf("## Parts") + 1))
  const gone = [...table.matchAll(/`([A-Z]\w+)`/g)].map((m) => m[1]!).filter((n) => !names.includes(n) && !kit.includes(n))
  assert.deepEqual(gone, [], "docs/kit.md names only parts the kit has")
  for (const n of ["Select", "SelectItem", "Field", "FieldLabel", "SubPage", "ConfirmCard"]) assert.ok(names.includes(n), n)
  const agents = fs.readFileSync(path.join(import.meta.dirname, "..", "template", "AGENTS.md"), "utf8")
  assert.match(agents, /<Select items=/)
  assert.match(agents, /search\(\{ read: "docs\/kit" \}\)/)
})

/** Every part of the kit on one screen, the way a plugin uses them. */
export const KIT_PARTS = `import * as React from "react"
import { Alert, AlertDescription, AlertTitle, Avatar, Bar, BarChart, CartesianGrid, ChartContainer, ChartTooltip, ChartTooltipContent, DatePicker, DateRangePicker, XAxis, AvatarFallback, Badge, Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, Checkbox, Collapsible, CollapsibleContent, CollapsibleTrigger, ConfirmCard, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, Empty, EmptyDescription, EmptyTitle, Field, FieldDescription, FieldGroup, FieldLabel, Input, Kbd, Label, PageFooter, Popover, PopoverContent, PopoverTrigger, RadioGroup, RadioGroupItem, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Separator, Skeleton, Spinner, SubPage, Switch, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, TabsContent, TabsList, TabsTrigger, Textarea, Tip } from "@eliasstravik/singular/kit"
const STAGES = [{ value: "lead", label: "Lead" }, { value: "won", label: "Won" }]
export default function Parts() {
  const [stage, setStage] = React.useState("lead")
  const [day, setDay] = React.useState<string | undefined>("2026-12-02")
  const [span, setSpan] = React.useState<{ from?: string; to?: string }>({ from: "2026-12-01", to: "2026-12-07" })
  const sales = [{ month: "Oct", won: 12 }, { month: "Nov", won: 19 }, { month: "Dec", won: 7 }]
  return (
    <SubPage back={{ to: "/notes", label: "Notes" }} title="Every part" description="The kit, all on one page.">
      <Alert><AlertTitle>Heads up</AlertTitle><AlertDescription>Something to know.</AlertDescription></Alert>
      <Card><CardHeader><CardTitle>A card</CardTitle><CardDescription>Its line.</CardDescription></CardHeader><CardContent><Badge>New</Badge> <Badge variant="secondary">Old</Badge> <Kbd>⌘K</Kbd></CardContent><CardFooter><Button>Save</Button></CardFooter></Card>
      <FieldGroup>
        <Field><FieldLabel htmlFor="n">Name</FieldLabel><Input id="n" /><FieldDescription>Who it is.</FieldDescription></Field>
        <Field><FieldLabel htmlFor="t">Note</FieldLabel><Textarea id="t" /></Field>
        <Field><FieldLabel htmlFor="s">Stage</FieldLabel>
          <Select items={STAGES} value={stage} onValueChange={(v) => setStage(String(v))}><SelectTrigger id="s"><SelectValue /></SelectTrigger><SelectContent>{STAGES.map((x) => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}</SelectContent></Select>
        </Field>
        <div className="flex items-center gap-2"><Checkbox id="c" /><Label htmlFor="c">Agree</Label></div>
        <div className="flex items-center gap-2"><Switch id="w" /><Label htmlFor="w">On</Label></div>
        <RadioGroup aria-label="Size" defaultValue="s"><div className="flex items-center gap-2"><RadioGroupItem value="s" id="rs" /><Label htmlFor="rs">Small</Label></div><div className="flex items-center gap-2"><RadioGroupItem value="l" id="rl" /><Label htmlFor="rl">Large</Label></div></RadioGroup>
      </FieldGroup>
      <Field><FieldLabel htmlFor="day">Day</FieldLabel><DatePicker id="day" value={day} onChange={setDay} /></Field>
      <Field><FieldLabel htmlFor="span">Dates</FieldLabel><DateRangePicker id="span" value={span} onChange={setSpan} /></Field>
      <ChartContainer config={{ won: { label: "Won", color: "var(--chart-1)" } }} className="h-48 w-full max-w-md" aria-label="Deals won each month">
        <BarChart data={sales}><CartesianGrid vertical={false} /><XAxis dataKey="month" tickLine={false} axisLine={false} /><ChartTooltip content={<ChartTooltipContent />} /><Bar dataKey="won" fill="var(--color-won)" radius={4} /></BarChart>
      </ChartContainer>
      <Tabs defaultValue="a"><TabsList><TabsTrigger value="a">One</TabsTrigger><TabsTrigger value="b">Two</TabsTrigger></TabsList><TabsContent value="a">First</TabsContent><TabsContent value="b">Second</TabsContent></Tabs>
      <Table><TableHeader><TableRow><TableHead>Name</TableHead><TableHead>Stage</TableHead></TableRow></TableHeader><TableBody><TableRow><TableCell>Anna</TableCell><TableCell>Lead</TableCell></TableRow></TableBody></Table>
      <Collapsible><CollapsibleTrigger>More</CollapsibleTrigger><CollapsibleContent>Hidden</CollapsibleContent></Collapsible>
      <DropdownMenu><DropdownMenuTrigger render={<Button variant="outline">Menu</Button>} /><DropdownMenuContent><DropdownMenuItem>Edit</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
      <Popover><PopoverTrigger render={<Button variant="outline">Pick</Button>} /><PopoverContent>Picked</PopoverContent></Popover>
      <Tip text="A tip"><Button variant="ghost" aria-label="Help">?</Button></Tip>
      <Avatar><AvatarFallback>AB</AvatarFallback></Avatar>
      <Empty><EmptyTitle>Nothing yet</EmptyTitle><EmptyDescription>Add one.</EmptyDescription></Empty>
      <Separator /><Skeleton className="h-4 w-20" /><Spinner />
      <ConfirmCard title="Delete Anna?" description="This can't be undone." confirm="Delete" onConfirm={() => {}} />
      <PageFooter><Button variant="outline">Cancel</Button><Button>Save</Button></PageFooter>
    </SubPage>
  )
}
`

/**
 * A real browser for the accessibility check: Playwright's own headless browser when it is installed
 * (npx playwright-core install chromium-headless-shell), else the system's Chrome, else none (the test says so).
 */
function chrome(): { executablePath?: string } | undefined {
  const own = path.join(process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(process.env.HOME ?? "", ".cache", "ms-playwright"))
  if (fs.existsSync(own) && fs.readdirSync(own).some((d) => d.startsWith("chromium_headless_shell-"))) return {}
  for (const p of [process.env.SINGULAR_TEST_CHROME, "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]) if (p && fs.existsSync(p)) return { executablePath: p }
  return undefined
}

test("accessibility: axe finds nothing serious on any frame screen, a plugin's screen, the sign-in pages or any kit part", { skip: chrome() ? false : "no Chrome on this machine (set SINGULAR_TEST_CHROME)" }, async () => {
  const { chromium } = await import("playwright-core")
  const axe = fs.readFileSync(path.join(path.dirname(new URL(import.meta.resolve("axe-core")).pathname), "axe.min.js"), "utf8")
  const root = repo({ notes: { ...plugin(), "views/parts.tsx": KIT_PARTS } }, { people: true, triggers: true, users: true })
  fs.mkdirSync(path.join(root, "languages"), { recursive: true })
  fs.writeFileSync(path.join(root, "languages", "de.json"), JSON.stringify({ "you.language": "Sprache" }))
  const loader = new Loader(root, { mode: "real", log: () => {} })
  await loader.start()
  const server = await serve(loader, 4769)
  const s = { root, loader, people: loader.need<any>("people"), address: server.address, close: async () => {}, http: (p: string) => fetch(server.address + p) }
  const browser = await chromium.launch({ ...chrome(), args: ["--no-sandbox", "--no-proxy-server"], env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/proxy/i.test(k))) as Record<string, string> })
  try {
    const check = async (page: import("playwright-core").Page, where: string) => {
      await page.addScriptTag({ content: axe })
      const found: { id: string; impact: string; help: string; nodes: { target: string[] }[] }[] = await page.evaluate(async () => (await (window as any).axe.run(document, { resultTypes: ["violations"] })).violations)
      const serious = found.filter((v) => v.impact === "serious" || v.impact === "critical")
      assert.deepEqual(serious.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(", ")})`), [], `${where} has serious accessibility findings`)
    }
    // Signed out: the sign-in page, drawn on the server with the kit.
    // The page's own rules allow no outside script; the checker is added by the test alone.
    const out = await browser.newPage({ bypassCSP: true })
    await out.goto(server.address + "/sign-in")
    await check(out, "/sign-in")
    // Signed in as the owner: every frame screen, each settings page of its own, a plugin's screen and the kit's parts.
    const b = await owner(s)
    const context = await browser.newContext({ bypassCSP: true })
    await context.addCookies([...b.jar].map(([name, value]) => ({ name, value, url: server.address })))
    const page = await context.newPage()
    // A user, and a caught mail (an invitation), so Users and Mail have rows.
    const nina = (await b.call("users.add", { email: "nina@example.com", name: "Nina" })).result.user
    await b.call("members.invite", { email: "kaj@acme.example", role: "Member" })
    const screens = ["/", "/approvals", "/plugins", "/notes", "/notes/details", "/notes/details/share", "/notes/parts", "/settings/you", "/settings/business", "/settings/appearance", "/settings/members", "/settings/members/invite", "/settings/members/group", "/settings/users", `/settings/users/user/${nina.id}`, `/settings/users/erase/${nina.id}`, "/settings/mail", "/settings/activity", "/settings/system", "/settings/system/zone"]
    for (const at of screens) {
      await page.goto(server.address + at)
      await page.waitForLoadState("networkidle")
      await page.waitForSelector("main, [role=main], h1", { timeout: 10_000 }).catch(() => {})
      await check(page, at)
      if (at === "/settings/users") assert.ok(await page.getByText("nina@example.com").count(), "Users lists Nina")
      if (at === "/settings/mail") assert.ok(await page.getByText(/invited you to Acme/).count(), "Mail shows the caught invitation")
      if (at.startsWith("/settings/users/erase/")) assert.ok(await page.locator("[data-slot=confirm-card]").count(), "erasing asks on its own page")
    }
    // The kit's date picker opens its calendar (a popover that picks), and that is accessible too; the chart draws.
    await page.goto(server.address + "/notes/parts")
    await page.waitForLoadState("networkidle")
    assert.ok(await page.locator(".recharts-bar-rectangle").count() >= 3, "the chart's bars are drawn")
    await page.click("#day")
    await page.waitForSelector("[data-slot=popover-content] [role=grid]")
    await page.waitForTimeout(500) // its opening fade, so colours are read at their own strength
    await check(page, "/notes/parts with the calendar open")
    await page.keyboard.press("Escape")

    // In German, from a pack: the person's own choice; the pack's words (English where it has none) and German dates.
    await b.call("ui.set_pref", { key: "language", value: "de" })
    await page.goto(server.address + "/settings/you")
    await page.waitForLoadState("networkidle")
    await page.waitForFunction(() => document.body.innerText.includes("Sprache"))
    assert.equal(await page.getAttribute("html", "lang"), "de")
    const text = await page.locator("body").innerText()
    for (const w of ["Sprache", "Deutsch", "Appearance"]) assert.ok(text.includes(w), `"${w}" there`)
    assert.ok((await b.call("members.group_make", { name: "Sales" })).ok, "a line in Activity")
    await page.goto(server.address + "/settings/activity")
    await page.waitForSelector("time[title]")
    assert.match((await page.getAttribute("time[title]", "title"))!, /^\d{2}\.\d{2}\.\d{4}, \d{2}:\d{2}$/, "a date the German way: 02.12.2026, 14:03")
    await page.goto(server.address + "/notes/parts")
    await page.waitForLoadState("networkidle")
    assert.match(await page.locator("#day").innerText(), /02\.12\.2026|2026-12-02/)
    await check(page, "/notes/parts in German")
    await b.call("ui.set_pref", { key: "language", value: "auto" })
  } finally {
    await browser.close()
    await server.close()
    await loader.stop()
    rm(root)
  }
})
