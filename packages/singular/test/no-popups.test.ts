// No pop-ups: the web app and the screen kit open no dialog, alert dialog, drawer or anything with a backdrop. A form
// or a question has a page of its own at its own address; these tests fail when a pop-up comes back.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { where, DETAIL_PAGES, SETTINGS_PAGES } from "../ui/src/frame/where.ts"
import { popupsIn, viewProblem } from "../base/ui/compile.ts"

const UI = path.join(import.meta.dirname, "..", "ui", "src")

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(tsx?|css)$/.test(e.name) ? [path.join(dir, e.name)] : []))
}

/** What counts as a pop-up: UI SDK's dialogs and drawer, a backdrop, a page-covering layer, a modal. */
const BANNED: [RegExp, string][] = [
  [/@ui-sdk\/react\/(dialog|alert-dialog|drawer|dialog-parts)\b/, "imports a UI SDK dialog or drawer"],
  [/@ui-sdk\/core\/[^"']*(dialog|drawer)/, "imports a UI SDK dialog or drawer"],
  [/\b(Dialog|AlertDialog|Drawer|Sheet)(Backdrop|Overlay|Content|Trigger)\b/, "uses a dialog, drawer or sheet part"],
  [/\bbackdrop/i, "draws a backdrop"],
  [/\bfixed inset-0\b/, "covers the whole page"],
  [/\bbg-black\/\d+/, "dims the page"],
  [/aria-modal|role=["']dialog["']|<dialog\b|showModal\(/, "is a modal"],
]

test("the web app and the kit have no dialog, alert dialog, drawer, sheet or backdrop", () => {
  const found: string[] = []
  for (const f of files(UI)) {
    const t = fs.readFileSync(f, "utf8")
    t.split("\n").forEach((line, i) => {
      // A comment may say what is not here.
      const code = line.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, "")
      for (const [re, why] of BANNED) if (re.test(code)) found.push(`${path.relative(UI, f)}:${i + 1} ${why}: ${line.trim()}`)
    })
  }
  assert.deepEqual(found, [], "no pop-ups: give it a page of its own (SubPage, ConfirmCard)")
  for (const gone of ["dialog", "alert-dialog", "sheet", "drawer"]) assert.ok(!fs.existsSync(path.join(UI, "components", "ui", `${gone}.tsx`)), `components/ui/${gone}.tsx is gone`)
})

test("the kit exports no pop-up, and offers the page pattern instead", () => {
  const kit = fs.readFileSync(path.join(UI, "kit.ts"), "utf8")
  const names: string[] = []
  for (const m of kit.matchAll(/export \* from "\.\/components\/ui\/([a-z-]+)"/g)) {
    const t = fs.readFileSync(path.join(UI, "components", "ui", `${m[1]}.tsx`), "utf8")
    for (const x of t.matchAll(/export (?:function|const) ([A-Z]\w+)/g)) names.push(x[1]!)
    for (const x of t.matchAll(/export\s*\{([^}]*)\}/gs)) names.push(...x[1]!.split(",").map((s) => s.trim().split(" as ").pop()!))
  }
  assert.deepEqual(names.filter((n) => /^(AlertDialog|Dialog|Sheet|Drawer)/.test(n)), [])
  for (const n of ["SubPage", "PageHeader", "PageFooter", "ConfirmCard"]) assert.ok(names.includes(n), n)
  const doc = fs.readFileSync(path.join(import.meta.dirname, "..", "docs", "kit.md"), "utf8")
  assert.match(doc, /No pop-ups/)
  const table = doc.slice(doc.indexOf("## Parts"), doc.indexOf("\n## ", doc.indexOf("## Parts") + 1))
  assert.doesNotMatch(table, /`(Dialog|AlertDialog|Sheet|Drawer)\w*`/)
  const agents = fs.readFileSync(path.join(import.meta.dirname, "..", "template", "AGENTS.md"), "utf8")
  assert.match(agents, /no pop-ups/i)
  assert.doesNotMatch(agents, /`(Dialog|AlertDialog|Sheet)`/)
  const skill = fs.readFileSync(path.join(import.meta.dirname, "..", "skill", "SKILL.md"), "utf8")
  assert.match(skill, /no pop-ups/i)
})

test("a screen that takes a dialog from the kit does not build, and says what to do instead", async () => {
  assert.deepEqual(popupsIn(`import { Button, Dialog, DialogContent as C, SheetTrigger } from "@eliasstravik/singular/kit"`), ["Dialog", "DialogContent", "SheetTrigger"])
  assert.deepEqual(popupsIn(`import { Button, SubPage, ConfirmCard } from "@eliasstravik/singular/kit"`), [])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-popups-"))
  try {
    fs.mkdirSync(path.join(dir, "views"))
    fs.writeFileSync(path.join(dir, "views", "list.tsx"), `import { Dialog, DialogContent } from "@eliasstravik/singular/kit"\nexport default function L() { return <Dialog><DialogContent>x</DialogContent></Dialog> }\n`)
    fs.writeFileSync(path.join(dir, "views", "new.tsx"), `import { SubPage, Button } from "@eliasstravik/singular/kit"\nexport default function N() { return <SubPage back={{ to: "/notes", label: "Notes" }} title="New note"><Button>Save</Button></SubPage> }\n`)
    const p = await viewProblem("notes", dir, "list")
    assert.match(p ?? "", /views\/list\.tsx uses Dialog, DialogContent, and Singular has no pop-ups/)
    assert.match(p ?? "", /SubPage/)
    assert.equal(await viewProblem("notes", dir, "new"), undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a screen bundles only its own files, and a part the kit does not have is refused by name", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-own-"))
  try {
    fs.mkdirSync(path.join(dir, "views"))
    fs.writeFileSync(path.join(dir, "views", "lib.ts"), `export const hello = "hi"\n`)
    fs.writeFileSync(path.join(dir, "views", "ok.tsx"), `import { Button } from "@eliasstravik/singular/kit"\nimport { hello } from "./lib"\nexport default function O() { return <Button>{hello}</Button> }\n`)
    fs.writeFileSync(path.join(dir, "views", "peek.tsx"), `import secret from "../../other/plugin.json"\nexport default function P() { return <pre>{JSON.stringify(secret)}</pre> }\n`)
    fs.writeFileSync(path.join(dir, "views", "far.tsx"), `import x from "/etc/hostname"\nexport default function F() { return <pre>{String(x)}</pre> }\n`)
    fs.writeFileSync(path.join(dir, "views", "typo.tsx"), `import { Buton, Card } from "@eliasstravik/singular/kit"\nexport default function T() { return <Card><Buton /></Card> }\n`)
    assert.equal(await viewProblem("notes", dir, "ok"), undefined)
    assert.match((await viewProblem("notes", dir, "peek")) ?? "", /imports \.\.\/\.\.\/other\/plugin\.json, outside notes's folder/)
    assert.match((await viewProblem("notes", dir, "far")) ?? "", /outside notes's folder/)
    assert.match((await viewProblem("notes", dir, "typo")) ?? "", /takes Buton from the kit, which has no such part/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("every former pop-up has an address of its own", () => {
  const sidebar = [{ name: "notes", title: "Notes" }] as any
  assert.deepEqual(where("/plugins", sidebar), { kind: "plugins" })
  for (const page of ["share", "remove", "group"]) {
    assert.deepEqual(where(`/notes/details/${page}`, sidebar), { kind: "details", plugin: "notes", page })
    assert.ok(DETAIL_PAGES[page])
  }
  assert.deepEqual(where("/notes/details", sidebar), { kind: "details", plugin: "notes", page: undefined })
  assert.deepEqual(where("/notes/list", sidebar), { kind: "plugin", plugin: "notes", view: "list" })
  assert.deepEqual(where("/settings/members/invite", sidebar), { kind: "settings", section: "members", page: "invite", id: undefined })
  assert.deepEqual(where("/settings/members/remove/u%3A42", sidebar), { kind: "settings", section: "members", page: "remove", id: "u:42" })
  assert.deepEqual(where("/settings/system/delete", sidebar), { kind: "settings", section: "system", page: "delete", id: undefined })
  assert.deepEqual(where("/settings/help", sidebar), { kind: "settings", section: "help", page: undefined, id: undefined })
  assert.deepEqual(Object.keys(SETTINGS_PAGES.members!), ["invite", "email", "remove", "owner", "work", "group", "cut"])
  assert.deepEqual(Object.keys(SETTINGS_PAGES.accounts!), ["add", "key", "mine", "remove", "cut"])
  assert.deepEqual(Object.keys(SETTINGS_PAGES.services!), ["add", "remove"])
  assert.deepEqual(Object.keys(SETTINGS_PAGES.system!), ["zone", "jobs", "delete"])
  assert.deepEqual(Object.keys(SETTINGS_PAGES.clients!), ["remove"])
  assert.deepEqual(where("/settings/clients/remove/phone", sidebar), { kind: "settings", section: "clients", page: "remove", id: "phone" })
  const pairing = fs.readFileSync(path.join(import.meta.dirname, "../base/clients/index.ts"), "utf8")
  const pairRoute = pairing.slice(pairing.indexOf('ctx.route("/pair"'), pairing.indexOf('ctx.route("/.well-known/'))
  assert.match(pairRoute, /form: \{ action: "\/pair"/)
  for (const [pattern] of BANNED) assert.doesNotMatch(pairRoute, pattern)

  // and the app goes to them: each address is in the code that opens it
  const src = files(UI).map((f) => fs.readFileSync(f, "utf8")).join("\n")
  for (const to of [
    "/plugins?tab=add",
    "/plugins?tab=add&from=repo",
    "/plugins?tab=browse&repo=",
    "/plugins?tab=add&repo=",
    "/details/remove",
    "/details/share",
    "/details/group",
    "/settings/members/invite",
    "/settings/members/work",
    "/settings/accounts/add",
    "/settings/system/zone",
    "/settings/system/delete",
    "/settings/help",
  ])
    assert.ok(src.includes(to), to)
  assert.match(src, /\/settings\/members\/\$\{kind === "hand" \? "owner" : kind\}/)
})
