// The client commands and the station starter, for real in the temp folder: client new makes the folder, the types
// and the build file; the station program shows a code, an owner pairs it, a tool's order runs its orders/open-door.ts,
// it calls a tool back, and it keeps working through a cut connection. Then the command line from another computer:
// login with a code, call --at.
import assert from "node:assert/strict"
import { type ChildProcess, spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { main } from "../src/cli.ts"
import { clientsWorkflow } from "../src/client-new.ts"
import { serve } from "../src/dev.ts"
import { Loader } from "../src/loader.ts"
import { doorNotes } from "./client-helpers.ts"
import { Browser, repo, rm } from "./helpers.ts"

const CLIENT_PKG = path.resolve(import.meta.dirname, "../../client")

async function cli(root: string, ...args: string[]) {
  let said = ""
  const code = await main([...args, "--json"], { cwd: root, write: (s) => void (said += s) })
  return { code, out: JSON.parse(said.trim().split("\n").pop()!) }
}

test("app new uses the matching separate package for all three templates", async () => {
  const root = repo({})
  try {
    for (const [kind, file] of [["desktop", "src-tauri/src/lib.rs"], ["phone", "src/main.ts"], ["station", "main.ts"]]) {
      const made = await cli(root, "app", "new", kind!, `sample-${kind}`)
      assert.equal(made.code, 0, JSON.stringify(made.out))
      const text = fs.readFileSync(path.join(root, "clients", `sample-${kind}`, file!), "utf8")
      assert.doesNotMatch(text, /\{\{\w+\}\}/)
      if (kind === "desktop") assert.match(text, /keyring::Entry/)
      if (kind === "phone") assert.match(text, /SecureStorage\.setItem/)
    }
    const refused = await cli(root, "app", "new", "system", "example")
    assert.equal(refused.code, 1)
    assert.match(refused.out.message, /supported app.*client new/)
    const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"))
    assert.ok(!pkg.files.includes("starters"))
    assert.ok(!pkg.dependencies["@eliasstravik/create-singular-app"])
  } finally {
    rm(root)
  }
})

/** Lines a program prints, as they come. */
function lines(child: ChildProcess) {
  const got: string[] = []
  child.stdout!.on("data", (d) => got.push(...String(d).split("\n").filter(Boolean)))
  child.stderr!.on("data", (d) => got.push(...String(d).split("\n").filter(Boolean)))
  return {
    got,
    wait: async (re: RegExp, ms = 15_000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < ms) {
        const l = got.find((x) => re.test(x))
        if (l) return l
        await new Promise((r) => setTimeout(r, 50))
      }
      throw new Error(`Never printed ${re}. It printed:\n${got.join("\n")}`)
    },
  }
}

test("client new, list, types, offer; the station starter pairs, runs an order, calls back, and rides out a cut connection", async () => {
  const root = repo({ notes: doorNotes() }, { people: true, live: true })
  // The client package, as npm would put it there.
  fs.symlinkSync(CLIENT_PKG, path.join(root, "node_modules", "@eliasstravik", "singular-client"))
  let child: ChildProcess | undefined
  let server: Awaited<ReturnType<typeof serve>> | undefined
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    const made = await cli(root, "client", "new", "station", "front-desk", "--plugins", "notes")
    assert.equal(made.code, 0, JSON.stringify(made.out))
    for (const f of ["clients/front-desk/client.json", "clients/front-desk/main.ts", "clients/front-desk/orders/open-door.ts", "clients/front-desk/package.json", ".github/workflows/clients.yml"]) assert.ok(fs.existsSync(path.join(root, f)), f)
    // It turned clients (and Live) on in the config.
    assert.ok(JSON.parse(fs.readFileSync(path.join(root, "singular.json"), "utf8")).plugins.includes("base:clients"))
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "clients/front-desk/client.json"), "utf8")), { name: "front-desk", title: "Front Desk", kind: "station", for: "device", reach: { plugins: ["notes"] }, offers: ["open-door"] })
    // A second of the same name, a bad name, an unknown kind: refused with what to do.
    assert.match((await cli(root, "client", "new", "station", "front-desk")).out.message, /there already/)
    assert.match((await cli(root, "client", "new", "station", "Front")).out.message, /lower case/)
    assert.match((await cli(root, "client", "new", "toaster", "x")).out.message, /Say its kind/)
    // A system is only its file.
    assert.equal((await cli(root, "client", "new", "system", "webshop", "--plugins", "notes")).code, 0)
    assert.deepEqual(fs.readdirSync(path.join(root, "clients/webshop")), ["client.json"])

    const list = await cli(root, "client", "list")
    assert.deepEqual(list.out.clients.map((c: any) => [c.name, c.signsInBy, c.builds]), [["front-desk", "code", "node"], ["webshop", "key", "files"]])
    assert.ok(list.out.clients[0].watches.includes("clients/front-desk/") && list.out.clients[0].watches.includes("plugins/notes/"))

    // Types: from the plugins' own tool files, only the tools opened to devices for a station.
    const types = await cli(root, "client", "types")
    assert.equal(types.code, 0, JSON.stringify(types.out))
    const dts = fs.readFileSync(path.join(root, "clients/front-desk/singular.d.ts"), "utf8")
    assert.match(dts, /add\(input: \{ text: string \}\): Promise<\{ text: string \}>/)
    assert.match(dts, /list\(input\?: Record<string, never>\): Promise<unknown>/)
    assert.doesNotMatch(dts, /clear|open_door/)
    assert.match(fs.readFileSync(path.join(root, "clients/webshop/singular.d.ts"), "utf8"), /clear\(/)
    assert.equal((await cli(root, "client", "types")).out.changed.length, 0, "the same input makes the same file")

    // A power the station offers: its file and its order.
    const offer = await cli(root, "client", "offer", "front-desk", "print")
    assert.equal(offer.code, 0, JSON.stringify(offer.out))
    assert.ok(fs.existsSync(path.join(root, "clients/front-desk/orders/print.ts")))
    assert.match((await cli(root, "client", "offer", "webshop", "open-door")).out.message, /only a station names/)

    // Dev, and the owner's yes.
    const r = await loader.start()
    assert.ok(r.ok, r.fatal)
    server = await serve(loader, 4871)
    const browser = new Browser(server.address)
    const ap = loader.need<any>("approvals")
    for (let i = 0; i < 50 && !(await ap.waiting()).some((a: any) => a.tool === "clients.permit"); i++) await new Promise((r) => setTimeout(r, 100))
    for (const a of await ap.waiting()) await ap.answerOnMachine(a.id, true)

    // The station program itself.
    child = spawn(process.execPath, ["main.ts"], { cwd: path.join(root, "clients/front-desk"), env: { ...process.env, SINGULAR_ADDRESS: server.address } })
    const said = lines(child)
    const codeLine = await said.wait(/type: [A-Z0-9-]+/)
    const code = /type: ([A-Z0-9-]+)/.exec(codeLine)![1]!
    const yes = await browser.go("/pair", { code, step: "answer", name: "Door 1", answer: "yes" })
    assert.equal(yes.status, 200, yes.text.slice(0, 500))
    await said.wait(/Ready for orders: open-door, print/)
    // Its sign-in and key are files only this user reads.
    const mode = fs.statSync(path.join(root, "clients/front-desk/.station")).mode & 0o777
    assert.equal(mode, 0o700)

    // A plugin's tool sends the order; the station's orders/open-door.ts runs and answers.
    const door = await browser.call("notes.open_door", { device: "Door 1" })
    assert.equal(door.ok, true, JSON.stringify(door) + said.got.join("\n"))
    assert.equal(door.result.opened, 1)
    await said.wait(/Opening door 1/)

    // A cut connection: the Singular goes away and comes back; the station opens its line again by itself.
    await server.close()
    await new Promise((r) => setTimeout(r, 800))
    server = await serve(loader, 4871)
    let again: any
    for (let i = 0; i < 40; i++) {
      again = await browser.call("notes.open_door", { device: "Door 1" })
      if (again.ok) break
      await new Promise((r) => setTimeout(r, 500))
    }
    assert.equal(again.ok, true, JSON.stringify(again))

    // It is still paired after a restart (its sign-in was kept): no new code.
    child.kill()
    child = spawn(process.execPath, ["main.ts"], { cwd: path.join(root, "clients/front-desk"), env: { ...process.env, SINGULAR_ADDRESS: server.address } })
    const said2 = lines(child)
    await said2.wait(/Signed in as Door 1/)
    assert.ok(!said2.got.some((l) => /type:/.test(l)))

    // The command line from another computer: a code, the person's yes on /pair, then call --at.
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "singular-login-"))
    process.env.SINGULAR_CONFIG_HOME = home
    try {
      let shown: { code: string; url: string } | undefined
      let said3 = ""
      const signing = main(["login", server.address, "--json"], {
        cwd: os.tmpdir(),
        write: (s) => {
          said3 += s
          for (const l of s.split("\n").filter(Boolean)) {
            const j = JSON.parse(l)
            if (j.code) shown = j
          }
        },
      })
      for (let i = 0; i < 100 && !shown; i++) await new Promise((r) => setTimeout(r, 50))
      assert.ok(shown, said3)
      const page = await browser.go(new URL(shown!.url).pathname + new URL(shown!.url).search)
      assert.match(page.text, /sign in as you/)
      const ok = await browser.go("/pair", { code: shown!.code, step: "answer", answer: "yes" })
      assert.equal(ok.status, 200, ok.text.slice(0, 300))
      assert.equal(await signing, 0, said3)
      assert.equal(fs.statSync(path.join(home, "singular", "logins.json")).mode & 0o777, 0o600)
      let out = ""
      assert.equal(await main(["call", "--at", server.address, "notes.add", '{"text":"From afar"}', "--json"], { cwd: os.tmpdir(), write: (s) => void (out += s) }), 0, out)
      assert.deepEqual(JSON.parse(out), { ok: true, result: { text: "From afar" } })
      // As an agent: a delete waits for the person's yes there.
      out = ""
      await main(["call", "--at", server.address, "notes.clear", "--json"], { cwd: os.tmpdir(), write: (s) => void (out += s) })
      assert.equal(JSON.parse(out).result.waitingForApproval, true)
      out = ""
      assert.equal(await main(["logout", server.address, "--json"], { cwd: os.tmpdir(), write: (s) => void (out += s) }), 0)
      out = ""
      assert.equal(await main(["call", "--at", server.address, "notes.list", "--json"], { cwd: os.tmpdir(), write: (s) => void (out += s) }), 1)
      assert.equal(JSON.parse(out).error, "needs_sign_in")
    } finally {
      delete process.env.SINGULAR_CONFIG_HOME
      fs.rmSync(home, { recursive: true, force: true })
    }
  } finally {
    child?.kill()
    await server?.close()
    await loader.stop()
    rm(root)
  }
})

test("the build file lists the clients and builds only what changed; actionlint passes it when it is here", async () => {
  const wf = clientsWorkflow()
  assert.match(wf, /client list --json/)
  assert.match(wf, /actions\/upload-artifact@v4/)
  assert.match(wf, /bundle\/deb\/\*\.deb/)
  assert.match(wf, /apk\/debug\/\*\.apk/)
  assert.doesNotMatch(wf, /TAURI_SIGNING_PRIVATE_KEY|macos-latest|windows-latest/)
  const lint = ["/usr/local/bin/actionlint", path.join(os.homedir(), ".local/bin/actionlint"), path.join(os.homedir(), "go/bin/actionlint")].find((p) => fs.existsSync(p))
  if (!lint) return
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-actionlint-"))
  try {
    fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true })
    fs.writeFileSync(path.join(dir, ".github/workflows/clients.yml"), wf)
    const { spawnSync } = await import("node:child_process")
    const r = spawnSync(lint, ["-shellcheck=", ".github/workflows/clients.yml"], { cwd: dir, encoding: "utf8" })
    assert.equal(r.status, 0, r.stdout + r.stderr)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
