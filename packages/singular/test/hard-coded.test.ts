// No hard-coded words on a screen: every word the web app (the frame and its settings, plugins, approvals, chat, sign-in
// and public pages) and the Example plugin's screens show comes from a message file, read with f.t("id", values), so a
// language pack can say it in another language. TypeScript's own parser reads each screen and finds words written in
// the code: text between tags, a string in an attribute that people read (a title, a hint, a placeholder, an
// aria-label…) or in a toast. Brand names and code people copy stay as they are: the short list below, each with its
// reason. Every id a screen asks for is in English's file, and every English message reads as an ICU message.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import ts from "typescript"

const PKG = path.join(import.meta.dirname, "..")
const ROOT = path.join(PKG, "..", "..")
const UI = path.join(PKG, "ui", "src")
const EXAMPLE = path.join(ROOT, "examples", "suggestions")
const BASE = path.join(PKG, "base")
const OWN = path.join(ROOT, "examples")
const SCREENS = [UI, BASE, OWN]
const SERVER_LABELS = new Set(["lead", "foot", "label", "placeholder", "ariaLabel"])

/** Not words to translate: the exact strings, each with why. */
const ALLOWED: Record<string, string> = {
  Singular: "the product's name",
  Claude: "a product's name",
  "Claude Code": "a product's name",
  ChatGPT: "a product's name",
  Codex: "a product's name",
  Google: "a company's name",
  Microsoft: "a company's name",
  GitHub: "a company's name",
  "Ctrl K": "a keyboard shortcut",
  "⌘K": "a keyboard shortcut",
  "#2563eb": "a colour, as the colour field takes it",
  "https://…": "the shape of an address",
  "https://": "the start of an address",
}

/** Attributes people read (or hear, from a screen reader). */
const SHOWN = new Set(["placeholder", "title", "aria-label", "alt", "label", "description", "hint", "sub", "text", "rows", "options"])

function files(dir: string, suffix = /\.tsx$/): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() && e.name !== "dist" && e.name !== "node_modules" ? files(path.join(dir, e.name), suffix) : suffix.test(e.name) ? [path.join(dir, e.name)] : []))
}

const parse = (file: string) => ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)

/** Words: two letters or more, not on the list. */
const isWords = (s: string) => {
  const whole = s.replace(/\s+/g, " ").trim()
  // Punctuation around a name is not words either: "Singular ·".
  const text = whole.replace(/^[^\p{L}\p{N}⌘]+|[^\p{L}\p{N}]+$/gu, "")
  return (text.match(/\p{L}/gu) ?? []).length >= 2 && !(whole in ALLOWED) && !(text in ALLOWED)
}

/** The strings an expression shows as it is: itself, either side of a ?:, a fallback, a joined piece, a list's items, a label in an object. Not what it passes to a call (an id, a tool's name), nor what it compares. */
function shownStrings(e: ts.Node, out: ts.Node[]) {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) out.push(e)
  else if (ts.isTemplateExpression(e)) {
    out.push(e.head)
    for (const s of e.templateSpans) {
      shownStrings(s.expression, out)
      out.push(s.literal)
    }
  } else if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isJsxExpression(e)) {
    if ((e as any).expression) shownStrings((e as any).expression, out)
  } else if (ts.isConditionalExpression(e)) {
    shownStrings(e.whenTrue, out)
    shownStrings(e.whenFalse, out)
  } else if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind
    if (op === ts.SyntaxKind.PlusToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) shownStrings(e.left, out)
    if (op === ts.SyntaxKind.PlusToken || op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.AmpersandAmpersandToken) shownStrings(e.right, out)
  } else if (ts.isArrayLiteralExpression(e)) for (const x of e.elements) shownStrings(x, out)
  else if (ts.isObjectLiteralExpression(e)) {
    for (const p of e.properties) if (ts.isPropertyAssignment(p) && SHOWN.has(p.name.getText().replace(/["']/g, ""))) shownStrings(p.initializer, out)
  } else if (ts.isArrowFunction(e) && !ts.isBlock(e.body)) shownStrings(e.body, out)
  else if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && ["map", "flatMap"].includes(e.expression.name.text)) for (const a of e.arguments) shownStrings(a, out)
}

const isToast = (e: ts.Expression) => (ts.isIdentifier(e) && e.text === "toast") || (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "toast")

/** The words a screen has in its code, as file:line: text. */
function hardCoded(file: string): string[] {
  const sf = parse(file)
  const found: string[] = []
  const add = (n: ts.Node, text: string) => {
    if (isWords(text)) found.push(`${path.relative(ROOT, file)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${text.replace(/\s+/g, " ").trim()}`)
  }
  const addAll = (e: ts.Node) => {
    const out: ts.Node[] = []
    shownStrings(e, out)
    for (const s of out) add(s, (s as ts.LiteralLikeNode).text)
  }
  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n)) add(n, n.text)
    else if (ts.isJsxElement(n) && n.openingElement.tagName.getText() === "style") return // CSS, not words
    else if (ts.isJsxExpression(n) && n.expression && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))) addAll(n.expression)
    else if (ts.isJsxAttribute(n) && n.initializer) {
      const name = n.name.getText()
      if (SHOWN.has(name)) addAll(n.initializer)
      // A handler given a string is a message it shows (onDone="Saved.").
      else if (/^on[A-Z]/.test(name) && ts.isStringLiteral(n.initializer)) add(n.initializer, n.initializer.text)
    } else if (ts.isPropertyAssignment(n) && file.startsWith(BASE + path.sep) && SERVER_LABELS.has(n.name.getText(sf)) && !ts.isObjectLiteralExpression(n.initializer)) {
      addAll(n.initializer)
    } else if (ts.isCallExpression(n) && isToast(n.expression)) for (const a of n.arguments) addAll(a)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

/** The ids a file asks for: f.t("id"), t("id"), format().t("id"). */
function ids(file: string): { id: string; at: string }[] {
  const sf = parse(file)
  const out: { id: string; at: string }[] = []
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
      const c = n.expression
      if ((ts.isIdentifier(c) && (c.text === "t" || c.text === "serverText")) || (ts.isPropertyAccessExpression(c) && c.name.text === "t")) out.push({ id: n.arguments[0].text, at: `${path.relative(ROOT, file)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}` })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

const json = (f: string): Record<string, string> => JSON.parse(fs.readFileSync(f, "utf8"))

test("no hard-coded words on a screen: each comes from a message file", () => {
  const all = SCREENS.flatMap((dir) => dir === BASE ? files(dir, /\.tsx?$/) : files(dir))
  assert.ok(all.length > 40, "the screens are found")
  const found = all.flatMap(hardCoded)
  assert.deepEqual(found, [], "put the words in messages/en.json and show them with f.t(\"area.key\", values)")
})

test("the check finds words, and lets brand names, code and values through", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hard-coded-"))
  try {
    const f = path.join(dir, "x.tsx")
    fs.writeFileSync(f, `export const X = ({ n }: { n: string }) => (<>
  <p>Hello there</p>
  <p>{n ? "Some" : "None"}</p>
  <Input placeholder="Your name" aria-label={f.t("a.b")} title={n} />
  <p>Singular · {n}</p>
  <p>{n === "Owner" ? n : ""}</p>
  <p className="text-sm">{call("members.me")} x</p>
</>)
toast.success("Saved.")
toast.error(e.message)
`)
    assert.deepEqual(
      hardCoded(f).map((l) => l.replace(/^.*?:(\d+): /, "$1 ")),
      ["2 Hello there", "3 Some", "3 None", "4 Your name", "9 Saved."],
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("every id a screen asks for is in English's messages", () => {
  const frame = json(path.join(PKG, "messages", "en.json"))
  const missing = [...files(UI), ...files(BASE, /\.tsx?$/)]
    .flatMap(ids)
    .filter((x) => !(x.id in frame))
    .map((x) => `${x.at}: ${x.id}`)
  assert.deepEqual(missing, [], "add them to packages/singular/messages/en.json")
  for (const dir of fs.readdirSync(OWN, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    const folder = path.join(OWN, dir.name)
    const english = path.join(folder, "messages", "en.json")
    const own = { ...frame, ...(fs.existsSync(english) ? json(english) : {}) }
    const missingOwn = files(folder).flatMap(ids).filter((x) => !(x.id in own)).map((x) => `${x.at}: ${x.id}`)
    assert.deepEqual(missingOwn, [], `add them to examples/${dir.name}/messages/en.json`)
  }
})

test("every English message reads as an ICU message", async () => {
  const { IntlMessageFormat } = await import("intl-messageformat")
  for (const f of [path.join(PKG, "messages", "en.json"), path.join(EXAMPLE, "messages", "en.json")])
    for (const [k, v] of Object.entries(json(f))) assert.doesNotThrow(() => new IntlMessageFormat(v, "en", undefined, { ignoreTag: true }), `${path.relative(ROOT, f)}: ${k}`)
})
