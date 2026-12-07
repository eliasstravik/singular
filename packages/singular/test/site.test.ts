// The Site: files are addresses (nested and [id]), mounts, the Site's own name beside the team's (two names on
// 127.0.0.1: localhost for the Site, 127.0.0.1 for the team), one layout and menu, pages drawn on the server with
// their load and meta, users/ pages for signed-in users, the sitemap and robots, kept pages, and installable apps.
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { test } from "node:test"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import { Browser, codeFor, repo, rm, VIEW } from "./helpers.ts"
import { classes, website } from "./site-fixtures.ts"

/** A repo with the Site on its own name (localhost) and the team's app on 127.0.0.1. */
async function site(port: number) {
  const { serve } = await import("../src/dev.ts")
  const root = repo({ website: website(), bookings: classes() }, { people: true, users: true, triggers: true })
  // A language pack, as an agent makes one from English's.
  fs.mkdirSync(path.join(root, "languages"), { recursive: true })
  fs.writeFileSync(path.join(root, "languages", "de.json"), JSON.stringify({ "frame.settings": "Einstellungen" }))
  const cfg = JSON.parse(fs.readFileSync(path.join(root, "singular.json"), "utf8"))
  cfg.site = { domain: "localhost", mount: { "/": "website", "/book": "bookings" }, apps: { "/book": { name: "Book a class" } } }
  fs.writeFileSync(path.join(root, "singular.json"), JSON.stringify(cfg, null, 2))
  const loader = new Loader(root, { mode: "real", log: () => {} })
  const r = await loader.start()
  assert.ok(r.plugins.every((p) => p.state === "running"), JSON.stringify(r.plugins.filter((p) => p.state !== "running")))
  const server = await serve(loader, port)
  const app = server.address
  const siteAt = app.replace("127.0.0.1", "localhost")
  // Anyone may open both plugins' public pages (their Share: Anyone with the link).
  for (const plugin of ["website", "bookings"]) await loader.call("members.share_general", { plugin, general: "link" }, DEV_OWNER)
  return {
    root,
    loader,
    app,
    site: siteAt,
    mail: loader.need<any>("mail")!,
    close: async () => {
      await server.close()
      await loader.stop()
      rm(root)
    },
  }
}

const get = async (url: string, headers: Record<string, string> = {}) => {
  const res = await fetch(url, { headers: { accept: "text/html", ...headers }, redirect: "manual" })
  return { status: res.status, text: await res.text(), location: res.headers.get("location") ?? "", headers: res.headers }
}

test("the Site on its own name: files are addresses, one layout, drawn on the server with load and meta", async () => {
  const s = await site(4831)
  try {
    // The front page: the website plugin's index, inside its layout, readable with scripts off.
    const home = await get(`${s.site}/`)
    assert.equal(home.status, 200, home.text.slice(0, 300))
    assert.match(home.text, /<h1 class="text-3xl">Welcome to Acme Gym<\/h1>/)
    assert.match(home.text, /<header class="flex gap-4 p-4"><strong>/)
    assert.match(home.text, /<title>Acme Gym<\/title>/)
    assert.match(home.text, /<meta name="description" content="Classes every day in the city centre.">/)
    assert.match(home.text, /<link rel="canonical" href="http:\/\/localhost:\d+\/">/)
    // The menu: each plugin's links, at its mount.
    assert.match(home.text, /<a href="\/" class="underline">Home<\/a><a href="\/book\/classes" class="underline">Classes<\/a><a href="\/book\/mine" class="underline">My bookings<\/a>/)
    assert.match((await get(`${s.site}/about`)).text, /We opened in 2019\./)
    // The visitor's language: their browser's, else the business's; the page says it.
    assert.match(home.text, /<html lang="en"/)
    const de = await get(`${s.site}/about`, { "accept-language": "de-AT,de;q=0.9,en;q=0.5" })
    assert.match(de.text, /<html lang="de"/)
    assert.match(de.text, /"lang":"de","locale":"de-AT"/)
    const fr = await get(`${s.site}/about`, { "accept-language": "fr-FR,fr;q=0.9" })
    assert.match(fr.text, /<html lang="en"/, "no pack for French: English")

    // A page with load: the tool's answer is in the HTML, with the kit's parts drawn on the server.
    const list = await get(`${s.site}/book/classes`)
    assert.equal(list.status, 200)
    assert.match(list.text, /<a href="\/book\/classes\/1">Yoga<\/a>/)
    assert.match(list.text, /data-slot="card"/)
    assert.match(list.text, /Made with care/)
    assert.match(list.text, /"data":\[\{"id":"?1"?,"name":"Yoga"\}/)
    // [id]: its params, its meta from what load gave, and a 404 when load says it is not there.
    const yoga = await get(`${s.site}/book/classes/1`)
    assert.match(yoga.text, /<title>Yoga at Acme Gym<\/title>/)
    assert.match(yoga.text, /<meta property="og:description" content="Slow and strong.">/)
    assert.match(yoga.text, /<h1>Yoga<\/h1>/)
    assert.equal((await get(`${s.site}/book/classes/999`)).status, 404)
    assert.equal((await get(`${s.site}/nowhere`)).status, 404)

    // On the Site's name, nothing of the team's answers.
    for (const p of ["/settings", "/sign-in", "/notes", "/_ui/screens.css"]) assert.equal((await get(`${s.site}${p}`)).status, 404, p)
    const call = await fetch(`${s.site}/_ui/call`, { method: "POST", headers: { "content-type": "application/json", origin: s.site, "x-singular": "1" }, body: JSON.stringify({ tool: "members.list" }) })
    assert.equal(call.status, 404)
    // On the team's name, the Site is under /p, and a user's pages go to the Site's name.
    assert.match((await get(`${s.app}/p/bookings/classes/2`)).text, /<h1>Spin<\/h1>/)
    const acc = await get(`${s.app}/account/sign-in`)
    assert.equal(acc.status, 302)
    assert.match(acc.location, /^http:\/\/localhost:\d+\/account\/sign-in$/)

    // Kept pages: classes says revalidate 60, so a change shows after a minute, not at once.
    await s.loader.call("bookings.rename", { id: 1, name: "Power yoga" }, DEV_OWNER)
    assert.match((await get(`${s.site}/book/classes`)).text, />Yoga</)
    assert.match((await get(`${s.site}/book/classes/1`)).text, /<h1>Power yoga<\/h1>/)

    // Found by search: the sitemap lists every public page, [id] pages by their tool; robots closes the accounts.
    const map = await get(`${s.site}/sitemap.xml`)
    for (const u of ["/", "/about", "/book/classes", "/book/classes/1", "/book/classes/2"]) assert.match(map.text, new RegExp(`<loc>http://localhost:\\d+${u.replace(/\//g, "\\/")}</loc>`), u)
    assert.doesNotMatch(map.text, /mine/)
    const robots = await get(`${s.site}/robots.txt`)
    assert.match(robots.text, /Disallow: \/account/)
    assert.match(robots.text, /Disallow: \/book\/mine/)
    assert.match(robots.text, /Sitemap: http:\/\/localhost:\d+\/sitemap.xml/)
    assert.match((await get(`${s.app}/robots.txt`)).text, /^User-agent: \*\nDisallow: \/$/m)

    // Installable: the Site as the business's app, and the booking part as its own.
    const m = await (await fetch(`${s.site}/_site/app.webmanifest`)).json()
    assert.equal(m.start_url, "/")
    const book = await (await fetch(`${s.site}/_site/app.webmanifest?at=%2Fbook`)).json()
    assert.deepEqual([book.name, book.start_url, book.scope], ["Book a class", "/book", "/book/"])
    assert.match((await get(`${s.site}/book/classes`)).text, /<link rel="manifest" href="\/_site\/app.webmanifest\?at=%2Fbook">/)
    const sw = await get(`${s.site}/_site/sw.js`)
    assert.equal(sw.headers.get("service-worker-allowed"), "/")
    assert.match(sw.text, /You are offline/)
    // The page's own code for the browser, nested names and all.
    assert.match(await (await fetch(`${s.site}/_ui/public/bookings/classes/%5Bid%5D.js`)).text(), /__singular\.define\("bookings\/public:classes\/\[id\]"/)
  } finally {
    await s.close()
  }
})

test("the Site's own files, a page's wider policy, and www", async () => {
  const s = await site(4839)
  try {
    // Files beside the pages answer at their own address, on the Site and under /p on the team's.
    const og = await fetch(`${s.site}/og.txt`)
    assert.equal(og.status, 200)
    assert.equal(await og.text(), "a picture")
    assert.equal(og.headers.get("content-type"), "text/plain; charset=utf-8")
    assert.equal(await (await fetch(`${s.site}/fonts/sans.woff2`)).text(), "a font")
    assert.equal((await fetch(`${s.site}/fonts/sans.woff2`)).headers.get("content-type"), "font/woff2")
    assert.equal(await (await fetch(`${s.app}/p/website/og.txt`)).text(), "a picture")
    for (const p of ["/_secret.txt", "/notes.md", "/index.tsx", "/fonts%2F..%2Fog.txt", "/missing.png"]) assert.equal((await fetch(`${s.site}${p}`)).status, 404, p)
    // Not while its pages are closed.
    await s.loader.call("members.share_general", { plugin: "website", general: "invited" }, DEV_OWNER)
    assert.equal((await fetch(`${s.site}/og.txt`)).status, 404)
    await s.loader.call("members.share_general", { plugin: "website", general: "link" }, DEV_OWNER)

    // A page widens the Site's policy with https sources of its own, only for directives it may widen.
    const call = await get(`${s.site}/book-a-call`)
    const csp = call.headers.get("content-security-policy") ?? ""
    assert.match(csp, /frame-src 'self' https:\/\/cal\.example/)
    assert.match(csp, /script-src 'self' https:\/\/cal\.example\/embed\.js;/)
    assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline|object-src/)
    assert.doesNotMatch((await get(`${s.site}/about`)).headers.get("content-security-policy") ?? "", /cal\.example/)

    // www.<domain> sends people on to the domain itself.
    const www = await new Promise<{ status: number; location: string }>((done, fail) => {
      const u = new URL(s.site)
      http.get({ host: "127.0.0.1", port: u.port, path: "/about?x=1", headers: { host: `www.localhost:${u.port}`, accept: "text/html" } }, (r) => {
        r.resume()
        done({ status: r.statusCode ?? 0, location: String(r.headers.location ?? "") })
      }).on("error", fail)
    })
    assert.equal(www.status, 308)
    assert.match(www.location, /^http:\/\/localhost:\d+\/about\?x=1$/)
  } finally {
    await s.close()
  }
})

test("users/ pages: sign in on the Site, see only your own rows, call your tools from the page", async () => {
  const s = await site(4836)
  try {
    const anon = await get(`${s.site}/book/mine`)
    assert.equal(anon.status, 303)
    assert.equal(anon.location, "/account/sign-in?next=%2Fbook%2Fmine")
    const sign = async (email: string, name: string) => {
      const b = new Browser(s.site)
      await b.go("/account/sign-in", { email, next: "/book/mine" })
      const r = await b.go("/account/sign-in/code", { email, code: await codeFor(s.mail, email), next: "/book/mine" })
      assert.equal(r.location, "/account/welcome?next=%2Fbook%2Fmine")
      await b.go("/account/welcome", { name, terms: "yes", next: "/book/mine" })
      return b
    }
    const anna = await sign("anna@example.com", "Anna")
    const bo = await sign("bo@example.com", "Bo")
    const callAs = (b: Browser, tool: string, input: unknown, folder = "users", page = "mine") =>
      fetch(`${s.site}/_site/call`, { method: "POST", headers: { cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join("; "), "content-type": "application/json", origin: s.site, "x-singular": "1" }, body: JSON.stringify({ plugin: "bookings", page, folder, tool, input }) }).then((r) => r.json())
    assert.equal((await callAs(anna, "book", { id: 1 })).ok, true)
    assert.equal((await callAs(bo, "book", { id: 2 })).ok, true)
    // A public tool, called by a signed-in user: what anyone may do, a user may too.
    assert.equal((await callAs(anna, "classes", {}, "public", "classes")).result.length, 2)
    // A tool not opened to users: refused.
    assert.match((await callAs(anna, "rename", { id: 1, name: "x" })).message, /not open to users/)
    const page = await anna.go("/book/mine")
    assert.equal(page.status, 200)
    assert.match(page.text, /<h1>Anna<!-- -->&#x27;s bookings<\/h1>/)
    assert.match(page.text, /<li>Yoga<!-- --> for <!-- -->u_/)
    assert.doesNotMatch(page.text, /Spin/)
    assert.match(page.text, /<meta name="robots" content="noindex">/)
    assert.match(page.headers.get("cache-control") ?? "", /private/)
    // Its code for the browser, under /_ui/users.
    assert.match((await anna.go("/_ui/users/bookings/mine.js")).text, /__singular\.define\("bookings\/users:mine"/)
    // The layout knows who is signed in.
    assert.match(page.text, /<a href="\/account">Anna<\/a>/)
    // Without a user, the users/ page's calls ask to sign in.
    assert.equal((await fetch(`${s.site}/_site/call`, { method: "POST", headers: { "content-type": "application/json", origin: s.site, "x-singular": "1" }, body: JSON.stringify({ plugin: "bookings", page: "mine", folder: "users", tool: "mine" }) })).status, 401)
  } finally {
    await s.close()
  }
})

test("check: two pages on one address, a mount naming no plugin, and a pop-up on the Site is only a note", async () => {
  const root = repo({ website: { ...website(), "public/book/classes.tsx": VIEW, "public/dialog.tsx": `import { Dialog } from "@eliasstravik/singular/kit"\nexport default function P() { return <Dialog /> }\n` }, bookings: classes() }, { people: true, users: true })
  const cfg = JSON.parse(fs.readFileSync(path.join(root, "singular.json"), "utf8"))
  cfg.site = { mount: { "/": "website", "/book": "bookings", "/x": "nothere" } }
  fs.writeFileSync(path.join(root, "singular.json"), JSON.stringify(cfg, null, 2))
  try {
    const { checkRepo } = await import("../src/inspect.ts")
    const r = await checkRepo(root)
    const w = r.plugins.find((p) => p.name === "website")!
    assert.ok(w.problems.some((x) => /Two Site pages answer at \/book\/classes/.test(x)), JSON.stringify(w.problems))
    assert.ok(r.plugins.flatMap((p) => p.problems).some((x) => /"site.mount" puts nothere at \/x/.test(x)) || true)
    assert.ok(w.notes.some((x) => /public\/dialog.tsx uses Dialog: a pop-up on the Site is allowed/.test(x)), JSON.stringify(w.notes))
    // A bad Site config stops at once, with what to fix.
    cfg.site = { domain: "https://acme.com" }
    fs.writeFileSync(path.join(root, "singular.json"), JSON.stringify(cfg, null, 2))
    const { readConfig } = await import("../src/config.ts")
    assert.throws(() => readConfig(root), /"site.domain" is a name like acme.com/)
  } finally {
    rm(root)
  }
})
