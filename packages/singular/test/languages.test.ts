// Languages and local formats: message files in the ICU format (FormatJS), the person's language (their choice, their
// browser's, the business's), dates and numbers by Intl, English built in, other languages as packs, and no fixed locale
// left in the code.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { formatFor, frameMessages, isoDay, LANGS, loadPacks, pickLang, serverText, withServerLanguage } from "../src/i18n.ts"

const PKG = path.join(import.meta.dirname, "..")

test("no fixed locale in the code: no en-GB anywhere Singular's own code formats a date or a number", () => {
  const found: string[] = []
  const walk = (d: string) => {
    for (const n of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, n.name)
      if (n.isDirectory()) {
        if (!["node_modules", "dist"].includes(n.name)) walk(f)
      } else if (/\.(ts|tsx|mjs|js)$/.test(n.name) && !f.endsWith("languages.test.ts")) {
        fs.readFileSync(f, "utf8").split("\n").forEach((line, i) => {
          if (/["'`]en-GB["'`]/.test(line)) found.push(`${path.relative(PKG, f)}:${i + 1}`)
        })
      }
    }
  }
  for (const d of ["src", "base", "ui/src", "bin"]) if (fs.existsSync(path.join(PKG, d))) walk(path.join(PKG, d))
  assert.deepEqual(found, [])
})

test("English is built in and the only language shipped; each message reads as an ICU message", async () => {
  const { IntlMessageFormat } = await import("intl-messageformat")
  assert.deepEqual([...LANGS], ["en"])
  assert.deepEqual(fs.readdirSync(path.join(PKG, "messages")), ["en.json"], "no other language ships: each is a pack")
  const m = frameMessages()
  for (const [k, v] of Object.entries(m.en!)) assert.doesNotThrow(() => new IntlMessageFormat(v, "en", undefined, { ignoreTag: true }), k)
})

test("the language: the person's choice, then the browser's, then the business's; formats by the browser's region", () => {
  loadPacks(path.join(PKG, "no-such-repo"))
  assert.equal(pickLang("de", "en-US", "en"), "en", "a language with no pack is not there to pick")
  assert.equal(pickLang(undefined, undefined, undefined), "en")
  const gb = formatFor({ accept: "en-GB" })
  assert.equal(gb.date(new Date(2026, 11, 2)), "02/12/2026")
  assert.equal(gb.t("frame.youWaiting", { count: 1 }), "You: 1 approval waits")
  assert.equal(formatFor({ accept: "en-US" }).date(new Date(2026, 11, 2)), "12/02/2026")
  assert.equal(isoDay(new Date("2026-12-02T23:30:00Z"), "Europe/Stockholm"), "2026-12-03")
  // A plugin's own words; an unknown id is itself.
  const p = formatFor({ plugin: { en: { "shop.hello": "Hello {name}" } } })
  assert.equal(p.t("shop.hello", { name: "Kaj" }), "Hello Kaj")
  assert.equal(p.t("shop.nope"), "shop.nope")
})

test("another language is a pack: languages/<tag>.json in the repo, a plugin's messages/<tag>.json; English fills the gaps", async () => {
  const { DEV_OWNER, Loader } = await import("../src/loader.ts")
  const { manifest, repo, rm, VIEW } = await import("./helpers.ts")
  const root = repo({ shop: { "plugin.json": manifest("shop"), "views/list.tsx": VIEW, "messages/en.json": JSON.stringify({ "shop.hello": "Hello {name}", "shop.bye": "Goodbye" }), "messages/de.json": JSON.stringify({ "shop.hello": "Hallo {name}" }), "messages/fr.json": JSON.stringify({ "shop.hello": "Bonjour" }) } }, { people: true })
  // The pack an agent made from English's: the same ids, translated.
  fs.mkdirSync(path.join(root, "languages"))
  fs.writeFileSync(path.join(root, "languages", "de.json"), JSON.stringify({ "frame.settings": "Einstellungen", "frame.youWaiting": "Sie: {count, plural, one {# Freigabe wartet} other {# Freigaben warten}}" }))
  const l = new Loader(root, { mode: "dev", log: () => {} })
  await l.start()
  try {
    assert.deepEqual(await l.call("ui.languages", {}, DEV_OWNER), [{ tag: "en", name: "English" }, { tag: "de", name: "Deutsch" }])
    const m = (await l.call("ui.messages", { plugin: "shop" }, DEV_OWNER)) as any
    assert.deepEqual(Object.keys(m).sort(), ["de", "en"], "only languages there is a pack for")
    assert.equal(((await l.call("ui.messages", { frame: "de" }, DEV_OWNER)) as any).de["frame.settings"], "Einstellungen")
    await assert.rejects(l.call("ui.business", { language: "fr" }, DEV_OWNER), /Another comes as a pack: languages\/<lang>\.json/)
    await l.call("ui.business", { language: "de" }, DEV_OWNER)
    assert.equal(((await l.call("ui.frame", {}, DEV_OWNER)) as any).language, "de")
    const f = await l.need<any>("language").format({ plugin: "shop" })
    assert.equal(f.lang, "de")
    assert.equal(f.t("shop.hello", { name: "Kaj" }), "Hallo Kaj")
    assert.equal(f.t("shop.bye"), "Goodbye", "a missing one is English's")
    assert.equal(f.t("frame.youWaiting", { count: 2 }), "Sie: 2 Freigaben warten")
    assert.equal(f.t("frame.signOut"), "Sign out")
    fs.writeFileSync(path.join(root, "languages", "fr.json"), JSON.stringify({ "server.members.signInTo": "Connexion à {title}" }))
    assert.ok((await l.call("ui.languages", {}, DEV_OWNER) as any[]).some((entry) => entry.tag === "fr"), "a new pack is available without restarting")
    assert.equal(withServerLanguage(root, "fr-FR", "en", () => serverText("server.members.signInTo", { title: "Test" })), "Connexion à Test")
    assert.equal(withServerLanguage(root, "en", "en", () => serverText("server.members.signInTo", { title: "Test" })), "Sign in to Test")
    fs.rmSync(path.join(root, "languages", "fr.json"))
    assert.ok(!(await l.call("ui.languages", {}, DEV_OWNER) as any[]).some((entry) => entry.tag === "fr"), "removal is also picked up")

    await l.call("ui.set_pref", { key: "language", value: "en" }, DEV_OWNER)
    assert.equal((await l.need<any>("language").format({ person: DEV_OWNER })).lang, "en", "a person's own choice wins")
  } finally {
    await l.stop()
    rm(root)
    loadPacks(path.join(PKG, "no-such-repo"))
  }
})

test("the mailbox uses the active language pack for the whole page", async () => {
  const { Loader } = await import("../src/loader.ts")
  const { serve } = await import("../src/dev.ts")
  const { repo, rm } = await import("./helpers.ts")
  const root = repo({}, { people: true, extra: ["base:mail"] })
  fs.mkdirSync(path.join(root, "languages"))
  fs.writeFileSync(path.join(root, "languages", "de.json"), JSON.stringify({
    "server.mail.mailbox.title": "[DE title] {business}",
    "server.mail.mailbox.heading": "[DE heading]",
    "server.mail.mailbox.description": "[DE description]",
    "server.mail.mailbox.empty": "[DE empty]",
    "server.mail.mailbox.recipient": "[DE recipient] {to} {at}",
  }))
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  await loader.start()
  const server = await serve(loader, 0)
  const page = async () => {
    const response = await fetch(`${server.address}/_singular/mailbox`, { headers: { "accept-language": "de" } })
    assert.equal(response.status, 200)
    return response.text()
  }
  try {
    const empty = await page()
    for (const marker of ["DE title", "DE heading", "DE description", "DE empty"]) assert.ok(empty.includes(`[${marker}]`), empty)
    assert.match(empty, /<html lang="de">/)
    await loader.need<import("../base/mail/index.ts").MailApi>("mail")!.send("owner@example.test", { kind: "needed", subject: "A caught note", text: "A local test." })
    assert.match(await page(), /\[DE recipient\] owner@example\.test/)
  } finally {
    await server.close()
    await loader.stop()
    rm(root)
    loadPacks(path.join(PKG, "no-such-repo"))
  }
})
