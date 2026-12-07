// Hosting: the real one follows the repo's main branch; backups are locked by the vault and put back by restore; the
// vault is the only way out, to a fixed list; the safe start; owner-link; deploy's files; update.
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"
import { codeAt, stepNow } from "../base/members/secrets.ts"
import { caddyfile, composeFile, deploy, dockerfile, heldBy, machineFile, portTaken } from "../src/deploy.ts"
import { commandCall, startReal } from "../src/dev.ts"
import { Loader } from "../src/loader.ts"
import { ownerLinkCommand, restoreInside, rollbackCommand, updateCommand } from "../src/machine.ts"
import { newRepo } from "../src/new.ts"
import { startVault } from "../src/vault.ts"
import { BIN, Browser, gitInit, manifest, notes, repo, rm, VIEW } from "./helpers.ts"
import { s3Env, startS3 } from "./s3.ts"

const PW = "correct horse battery"
const keyOf = (html: string) => /Or type this key: ([A-Z2-7 ]+)</.exec(html)![1]!.replace(/ /g, "")

/** A plugin that keeps a note and a file. */
const keeper = (): Record<string, string> => ({
  ...notes(),
  "tools/keep.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Keep a file.", input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  run: (i: { text: string }, ctx) => ctx.files.save(i.text, { name: "kept.txt" }) })
`,
  "tools/kept.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Every file's text.", run: async (_i, ctx) => Promise.all((await ctx.files.list()).map(async (f) => (await ctx.files.read(f.handle))!.data.toString())) })
`,
})

/** Set env for the length of one test. */
function env(vars: Record<string, string | undefined>) {
  const old: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(vars)) {
    old[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  return () => {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

const OWNER = { id: "o", name: "Owner", role: "Owner" } as const

/** Become the owner of a served real one through the owner link printed on the machine; the owner as a Person. */
async function becomeOwner(loader: Loader, address: string) {
  const link = ((await commandCall(loader, { machine: "owner-link" })) as any).result.link
  const b = new Browser(address)
  assert.equal((await b.go(link, { email: "elias@acme.example", password: PW })).location, "/sign-in/setup")
  const key = keyOf((await b.go("/sign-in/setup")).text)
  assert.equal((await b.go("/sign-in/setup", { code: codeAt(key, stepNow()) })).location, "/")
  const owner = (await loader.need("people").admins())[0]
  await loader.need("people").setMaker("notes", owner.id)
  return owner
}

for (const where of ["disk", "object storage"] as const)
test(`backup and restore (files on ${where}): one locked file with the database and the files, put back by restore; a wrong passphrase opens nothing`, async () => {
  const s3 = where === "object storage" ? await startS3() : undefined
  const restoreS3 = env(s3 ? s3Env(s3) : {})
  const port = where === "disk" ? 4750 : 4751
  const root = repo({ notes: keeper() }, { people: true, extra: ["base:hosting"] })
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "singular-data-"))
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), "singular-keys-"))
  const backups = fs.mkdtempSync(path.join(os.tmpdir(), "singular-backups-"))
  fs.writeFileSync(path.join(keys, "backup.passphrase"), "a long backup passphrase\n")
  const vault = await startVault({ keyDir: keys, backupsDir: backups, token: "t0ken", allow: [], log: () => {} })
  const restoreEnv = env({ SINGULAR_VAULT: `http://127.0.0.1:${vault.port}`, SINGULAR_VAULT_TOKEN: "t0ken", SINGULAR_DATA: data, DATABASE_URL: undefined })
  let s = await startReal(root, { dataDir: data, port })
  let loader = s.loader
  try {
    assert.ok(loader.plugins().every((p) => p.state === "running"))
    const OWNER = await becomeOwner(loader, s.address)
    // Real: no seed data. One note and one file.
    await loader.call("notes.add", { text: "Before the backup" }, OWNER)
    await loader.call("notes.keep", { text: "A kept file" }, OWNER)
    assert.ok(fs.existsSync(path.join(keys, "unlock.key")), "the vault makes its own unlocking key")
    const made = (await commandCall(loader, { machine: "backup" })) as any
    assert.equal(made.ok, true, JSON.stringify(made))
    assert.match(made.result.file, /^acme-\d{4}-\d{2}-\d{2}T.*\.backup$/)
    const file = path.join(backups, made.result.file)
    const bytes = fs.readFileSync(file)
    assert.ok(bytes.subarray(0, 22).toString().startsWith("age-encryption.org/v1"), "an age file")
    // Opened without Singular: the age program with the passphrase, then tar.
    const age = [path.join(os.homedir(), ".local/bin/age"), "/usr/local/bin/age", "/usr/bin/age"].find((p) => fs.existsSync(p))
    if (age && where === "disk") {
      const out = fs.mkdtempSync(path.join(os.tmpdir(), "singular-age-"))
      try {
        // age asks on a terminal: script(1) gives it one, and the passphrase is typed in.
        execFileSync("script", ["-qec", `${age} -d -o ${out}/backup.tar ${file}`, "/dev/null"], { input: "a long backup passphrase\n", stdio: ["pipe", "ignore", "pipe"] })
        execFileSync("tar", ["-xf", `${out}/backup.tar`, "-C", out])
        const meta = JSON.parse(fs.readFileSync(path.join(out, "meta.json"), "utf8"))
        assert.equal(meta.name, "Acme")
        assert.ok(fs.existsSync(path.join(out, "database.tar.gz")), "the embedded database, packed")
        const kept = fs.readdirSync(path.join(out, "files", "notes"))
        assert.equal(fs.readFileSync(path.join(out, "files", "notes", kept[0]!), "utf8"), "A kept file")
      } finally {
        rm(out)
      }
    } else if (where === "disk") console.log("# the age program is not on this machine: opening with it alone was not tried")
    assert.ok(!bytes.includes(Buffer.from("A kept file")), "the backup is locked: the file's text is not in it")
    // The screen says when the last one was.
    const sys = (await loader.call("ui.system", {}, OWNER)) as any
    assert.match(sys.hosting.backups, /^Nightly 02:00 · last one today \d\d:\d\d · database and files$/)

    // Change things after the backup, then put it back.
    await loader.call("notes.add", { text: "After the backup" }, OWNER)
    await loader.call("notes.keep", { text: "A later file" }, OWNER)
    // The check before a restore: it opens and reads through, while the real one still runs, and changes nothing.
    const checked = await restoreInside(made.result.file, undefined, { check: true })
    assert.equal(checked.ok, true, checked.message)
    assert.match(checked.message, /opens and reads through/)
    assert.equal(((await loader.call("notes.list", {}, OWNER)) as unknown[]).length, 2, "the check put nothing back")
    assert.equal((await restoreInside(made.result.file, "not the passphrase", { check: true })).ok, false)
    await s.stop()
    const wrong = await restoreInside(made.result.file, "not the passphrase")
    assert.equal(wrong.ok, false)
    assert.match(wrong.message, /passphrase is wrong/)
    const back = await restoreInside(made.result.file)
    assert.equal(back.ok, true, back.message)
    assert.match(back.message, /the database and 1 file/)
    s = await startReal(root, { dataDir: data, port })
    loader = s.loader
    assert.deepEqual(await loader.call("notes.list", {}, OWNER), [{ text: "Before the backup" }])
    assert.deepEqual(await loader.call("notes.kept", {}, OWNER), ["A kept file"])
    if (s3) {
      // The backup's files went back to object storage at the start, and out of the data folder.
      assert.ok([...s3.objects.keys()].some((k) => k.startsWith("acme/notes/f_")))
      assert.ok(!fs.existsSync(path.join(data, "files", "notes")) || fs.readdirSync(path.join(data, "files", "notes")).length === 0)
      assert.equal(s3.refused, 0)
    }
    assert.equal((await loader.need("people").admins())[0].id, OWNER.id, "members come back too")

  } finally {
    await s.stop()
    await vault.close()
    restoreEnv()
    restoreS3()
    await s3?.close()
    for (const d of [root, data, keys, backups]) rm(d)
  }
})

test("dev has no backups and no owner link; the safe start loads only the base pack", async () => {
  const root = repo({ notes: notes() }, { people: true, extra: ["base:hosting"] })
  const restoreEnv = env({ SINGULAR_VAULT: undefined, SINGULAR_DATA: undefined })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  const safe = new Loader(root, { mode: "dev", dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "singular-safe-")), safe: true, log: () => {} })
  try {
    await loader.start()
    const b = (await commandCall(loader, { machine: "backup" }).catch((e) => ({ ok: false, message: e.message }))) as any
    assert.match(b.message, /Dev has no backups: dev data never moves/)
    const o = (await commandCall(loader, { machine: "owner-link" })) as any
    assert.match(o.message, /In dev you are the owner without signing in/)
    assert.match((await ownerLinkCommand(root)).message, /In dev you are the owner/)
    await loader.stop()
    await safe.start()
    assert.deepEqual(
      safe.plugins().map((p) => p.name),
      ["storage", "members", "approvals", "ui", "agent", "plugins", "hosting"],
    )
    const sys = (await safe.call("ui.system", {}, OWNER)) as any
    assert.equal(sys.hosting.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone)
    assert.equal(sys.hosting.backups, undefined, "dev shows no backups line")
    await safe.call("hosting.set_time_zone", { time_zone: "Europe/Stockholm" }, OWNER)
    assert.equal(((await safe.call("ui.system", {}, OWNER)) as any).hosting.timeZone, "Europe/Stockholm")
    await assert.rejects(safe.call("hosting.set_time_zone", { time_zone: "Mars/Olympus" }, OWNER), /not a time zone/)
    await assert.rejects(safe.call("hosting.set_time_zone", { time_zone: "UTC" }, { id: "m", name: "M", role: "Member" }), /owner and admins/)
  } finally {
    await loader.stop()
    await safe.stop()
    restoreEnv()
    rm(root)
  }
})

test("the vault is the only way out: an allowed address gets a tunnel, any other is refused, and a wrong token gets nothing", async () => {
  const target = net.createServer((s) => s.end("hello from the allowed address\n"))
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", () => r()))
  const port = (target.address() as net.AddressInfo).port
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), "singular-keys-"))
  const vault = await startVault({ keyDir: keys, backupsDir: path.join(keys, "b"), token: "t0ken", allow: [`127.0.0.1:${port}`], log: () => {} })
  const connect = (to: string, token?: string) =>
    new Promise<string>((resolve) => {
      const s = net.connect(vault.port, "127.0.0.1", () => s.write(`CONNECT ${to} HTTP/1.1\r\nhost: ${to}\r\n${token ? `proxy-authorization: Basic ${Buffer.from("singular:" + token).toString("base64")}\r\n` : ""}\r\n`))
      let got = ""
      s.on("data", (b) => (got += b))
      s.on("close", () => resolve(got))
      s.on("error", () => resolve(got))
      setTimeout(() => s.destroy(), 1500)
    })
  try {
    for (const [method, route] of [["GET", "/repo"], ["POST", "/repo/pull"], ["POST", "/git/github.com/example/app.git/git-receive-pack"]]) {
      const r = await fetch(`http://127.0.0.1:${vault.port}${route}`, { method, headers: { authorization: "Bearer t0ken" } })
      assert.equal(r.status, 404, route)
    }
    const ok = await connect(`127.0.0.1:${port}`, "t0ken")
    assert.match(ok, /^HTTP\/1.1 200/)
    assert.match(ok, /hello from the allowed address/)
    assert.match(await connect("example.com:443", "t0ken"), /^HTTP\/1.1 403 .*not on the vault's list/)
    assert.match(await connect(`127.0.0.1:${port}`, "wrong"), /^HTTP\/1.1 407/)
    const health = await (await fetch(`http://127.0.0.1:${vault.port}/health`)).json()
    assert.deepEqual(health, { ok: true, holds: 0 })
    assert.equal((await fetch(`http://127.0.0.1:${vault.port}/backups`)).status, 403)
  } finally {
    await vault.close()
    target.close()
    rm(keys)
  }
})

test("the real one runs only the image it was built as: no git and no build while it runs; owners hear what the updater did", async () => {
  const root = repo({ notes: notes() }, { people: true, extra: ["base:activity", "base:hosting", "base:mail"] })
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "singular-box-"))
  // Stand-ins for git and docker that write down every time they are run.
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "singular-bin-"))
  const ran = path.join(bin, "ran")
  for (const cmd of ["git", "docker", "npm"]) fs.writeFileSync(path.join(bin, cmd), `#!/bin/sh\necho "${cmd} $*" >> ${ran}\nexit 1\n`, { mode: 0o755 })
  const restoreEnv = env({ SINGULAR_DATA: undefined, SINGULAR_VAULT: undefined, PATH: `${bin}:${process.env.PATH}` })
  const s = await startReal(root, { dataDir: data, port: 4760 })
  try {
    const owner = await becomeOwner(s.loader, s.address)
    await s.loader.call("notes.add", { text: "Hello" }, owner)
    // What the updater on the machine did: a new image switched to, and one refused. Owners hear both.
    fs.mkdirSync(path.join(data, "control"), { recursive: true })
    fs.writeFileSync(path.join(data, "control", "result-1.json"), JSON.stringify({ kind: "update", ok: true, image: "singular-acme:0a1b2c3d4e5f", why: "" }))
    fs.writeFileSync(path.join(data, "control", "result-2.json"), JSON.stringify({ kind: "update", ok: false, image: "singular-acme:9f8e7d6c5b4a", why: "The new version did not start." }))
    await s.loader.call("ui.system", {}, owner)
    const log = JSON.stringify(await s.loader.call("activity.list", {}, owner))
    assert.ok(log.includes("A new version from main runs now"), log)
    assert.ok(log.includes("A new version from main was not switched to"), log)
    // A failure is also a mail to every owner and admin.
    const mail = s.loader.need<{ caught: (to?: string) => Promise<{ subject: string; text: string }[]> }>("mail")!
    let mails: { subject: string; text: string }[] = []
    for (let i = 0; i < 50 && !mails.length; i++) {
      mails = await mail.caught("elias@acme.example")
      if (!mails.length) await new Promise((r) => setTimeout(r, 200))
    }
    assert.ok(mails.some((m) => m.subject === "Acme: A new version from main was not switched to" && m.text.includes("did not start")), JSON.stringify(mails))
    assert.ok(!mails.some((m) => m.subject.includes("runs now")), "what worked is not mailed")
    assert.deepEqual(fs.readdirSync(path.join(data, "control")).filter((f) => f.startsWith("result-")), [], "each answer is read once")
    assert.ok(!s.loader.tools().some((t) => t.name === "hosting.follow"), "nothing follows main")
    assert.ok(!fs.existsSync(ran), `nothing ran git, docker or npm: ${fs.existsSync(ran) ? fs.readFileSync(ran, "utf8") : ""}`)
  } finally {
    await s.stop()
    restoreEnv()
    for (const d of [root, data, bin]) rm(d)
  }
})

test("updates keep their backups and roll back: the last 48 hours and the last 3 taken before an update are kept; rollback switches to the image before, holds the newer one, and names the backup", async () => {
  const { keepers } = await import("../src/offsite.ts")
  const { backupName } = await import("../src/backup.ts")
  const now = new Date("2026-12-02T12:00:00Z")
  const hours = (h: number) => new Date(now.getTime() - h * 3600_000)
  const files = [
    ...Array.from({ length: 6 }, (_, i) => ({ name: backupName("Acme", hours(5 + i * 24 * 40), true), at: hours(5 + i * 24 * 40) })),
    ...Array.from({ length: 30 }, (_, i) => ({ name: backupName("Acme", hours(i * 2)), at: hours(i * 2) })),
  ]
  const kept = keepers(files, { daily: 1, weekly: 0, monthly: 0 }, now)
  for (const f of files) if (now.getTime() - f.at.getTime() < 48 * 3600_000) assert.ok(kept.has(f.name), `everything from the last 48 hours: ${f.name}`)
  const before = files.filter((f) => f.name.includes("-before-update-"))
  for (const f of before.slice(0, 3)) assert.ok(kept.has(f.name), `the last 3 before an update: ${f.name}`)
  for (const f of before.slice(3)) assert.ok(!kept.has(f.name), `older ones before an update go: ${f.name}`)

  // The updater keeps the old image and refuses a newer one only after its backup failed three times.
  const { updaterScript } = await import("../src/deploy.ts")
  const u = updaterScript()
  assert.match(u, /backup --before-update/)
  assert.match(u, /failed three times/)
  assert.match(u, /"\$H\/held"/, "a rolled back image is held")

  // rollback on "this machine", with a stand-in docker: it switches the image back and holds the newer one.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "singular-rb-"))
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "singular-rb-home-"))
  const backups = fs.mkdtempSync(path.join(os.tmpdir(), "singular-rb-backups-"))
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "singular-rb-bin-"))
  const ran = path.join(bin, "ran")
  fs.writeFileSync(path.join(bin, "docker"), `#!/bin/sh\necho "docker $*" >> ${ran}\nif [ "$1" = image ]; then echo "sha256:$5"; fi\nexit 0\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(backups, backupName("Acme", hours(1), true)), "x")
  fs.writeFileSync(path.join(home, ".env"), `SINGULAR_IMAGE=singular-acme:new\nSINGULAR_IMAGE_BEFORE=singular-acme:old\nSINGULAR_BACKUPS=${backups}\n`)
  fs.mkdirSync(path.join(root, ".singular"))
  fs.writeFileSync(path.join(root, ".singular", "deployed.json"), JSON.stringify({ where: { kind: "this" }, project: "singular-acme", home, address: "http://127.0.0.1:4102", at: now.toISOString() }))
  const restoreEnv = env({ PATH: `${bin}:${process.env.PATH}` })
  try {
    const dry = await rollbackCommand(root, { dryRun: true })
    assert.ok(dry.ok && fs.readFileSync(path.join(home, ".env"), "utf8").includes("SINGULAR_IMAGE=singular-acme:new"), "a dry run changes nothing")
    const r = await rollbackCommand(root)
    assert.ok(r.ok, r.message)
    const e = fs.readFileSync(path.join(home, ".env"), "utf8")
    assert.match(e, /^SINGULAR_IMAGE=singular-acme:old$/m)
    assert.match(e, /^SINGULAR_IMAGE_BEFORE=singular-acme:new$/m)
    assert.match(fs.readFileSync(path.join(home, "held"), "utf8"), /singular-acme:new/)
    assert.match(String(r.message), /restore acme-before-update-/, "it names the backup taken before the update")
    assert.match(fs.readFileSync(ran, "utf8"), /compose .* up -d --wait/)
    const again = await rollbackCommand(root, { resume: true })
    assert.ok(again.ok && !fs.existsSync(path.join(home, "held")), "resume lets the updater take main again")
  } finally {
    restoreEnv()
    for (const d of [root, home, backups, bin]) rm(d)
  }
})

test("owner-link on the machine reaches the running real one; the public address never answers the command's way in", async () => {
  const root = repo({ notes: notes() }, { people: true, extra: ["base:hosting"] })
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "singular-data-"))
  const restoreEnv = env({ SINGULAR_DATA: data, SINGULAR_VAULT: undefined })
  const s = await startReal(root, { dataDir: data, port: 4770 })
  try {
    const r = await ownerLinkCommand(root)
    assert.equal(r.ok, true, r.message)
    assert.match(String(r.link), /^http:\/\/127\.0\.0\.1:4770\/join\//)
    const running = JSON.parse(fs.readFileSync(path.join(data, `running-${os.hostname()}.json`), "utf8"))
    assert.notEqual(running.port, s.port, "the command's way in is its own address")
    const outside = await fetch(`${s.address}/_singular/call`, { method: "POST", headers: { "x-key": running.key, "content-type": "application/json" }, body: JSON.stringify({ machine: "owner-link" }) })
    assert.equal(outside.status, 404)
    assert.equal((await fetch(`${s.address}/_singular/status`)).status, 200)
  } finally {
    await s.stop()
    restoreEnv()
    rm(root)
    rm(data)
  }
})

test("the server command issues a working key for an owner-created link", async () => {
  const root = repo({ notes: notes() }, { people: true })
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "singular-key-"))
  const restoreEnv = env({ SINGULAR_DATA: data, DATABASE_URL: undefined })
  const run = async (...args: string[]) => JSON.parse((await promisify(execFile)(process.execPath, [BIN, "key", ...args, "--json"], { cwd: root })).stdout)
  let app: Awaited<ReturnType<typeof startReal>> | undefined
  try {
    app = await startReal(root, { dataDir: data, port: 0 })
    await assert.rejects(run("list"), (error: Error & { stdout?: string }) => {
      assert.match(error.stdout ?? "", /Set up the owner on this server/)
      return true
    })
    const b = new Browser(app.address)
    const invite = await ownerLinkCommand(root)
    assert.equal((await b.go(String(invite.link), { email: "key-owner@example.test", password: PW })).location, "/sign-in/setup")
    assert.equal((await b.go("/sign-in/setup", { code: codeAt(keyOf((await b.go("/sign-in/setup")).text), stepNow()) })).location, "/")
    const link = await b.call("agent.make_link", { name: "Reports" })
    assert.ok(link.ok)
    const made = await run("new", link.result.id, "--name", "Server report")
    const call = () => fetch(made.address, {
      method: "POST",
      headers: { authorization: `Bearer ${made.key}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "report", version: "1" } } }),
    })
    assert.equal((await call()).status, 200)
    assert.ok((await run("list")).connected.some((c: { id: string }) => c.id === made.id))
    await run("revoke", made.id)
    assert.equal((await call()).status, 401)
  } finally {
    await app?.stop()
    restoreEnv()
    rm(root)
    rm(data)
  }
})

test("deploy: the boxes (four, or three in the small shape), the image from CI, the private or public proxy, what it asks for, and a dry run that changes nothing", async () => {
  const compose = composeFile()
  for (const svc of ["singular:", "vault:", "postgres:", "proxy:"]) assert.match(compose, new RegExp(`^  ${svc}$`, "m"))
  assert.match(compose, /inside:\n    internal: true/)
  assert.match(compose, /restart: unless-stopped/)
  const box = compose.split(/^  singular:$/m)[1]!.split(/^  vault:$/m)[0]!
  assert.match(box, /networks: \[inside\]/)
  assert.doesNotMatch(box, /outside/, "Singular's box has no way out but the vault")
  assert.doesNotMatch(compose, /ports:/, "ports are the machine's own, never in the repo")
  assert.match(machineFile({ kind: "private", address: "100.64.1.2", port: 8080 }), /ports: \["100\.64\.1\.2:8080:80"\]/)
  assert.match(machineFile({ kind: "public", domain: "acme.example" }), /"80:80", "443:443"/)
  assert.match(caddyfile({ kind: "public", domain: "acme.example" }), /^acme\.example \{/m)
  assert.match(caddyfile({ kind: "private", address: "100.64.1.2", port: 80 }), /auto_https off/)
  assert.match(caddyfile({ kind: "private", address: "100.64.1.2", port: 80 }), /respond @inside 404/)
  assert.match(caddyfile({ kind: "private", address: "100.64.1.2", port: 80 }), /encode zstd gzip/, "answers go out compressed")
  assert.match(caddyfile({ kind: "private", address: "100.64.1.2", port: 80 }), /dynamic a singular 3000[\s\S]*health_uri \/_singular\/ready/, "requests spread over the copies that are ready")
  assert.match(box, /scale: \$\{SINGULAR_COPIES:-1\}/)
  // A tight box: no rights, none to gain, read-only, a memory limit, logs that never fill the disk; the plugin sandbox's
  // seccomp profile and its own /proc.
  assert.match(compose, /mem_limit: 1g/, "the vault has room to unlock a backup")
  for (const line of ["cap_drop: [ALL]", "no-new-privileges:true", "seccomp=${SINGULAR_HOME}/seccomp.json", "systempaths=unconfined", "read_only: true", "mem_limit: ${SINGULAR_MEMORY:-2g}", "max-size: 10m", "SINGULAR_DB_POOL"]) assert.ok(box.includes(line), line)
  const { SECCOMP } = await import("../src/deploy.ts")
  const profile = JSON.parse(SECCOMP)
  assert.equal(profile.defaultAction, "SCMP_ACT_ERRNO")
  for (const call of ["clone", "unshare", "mount", "pivot_root", "setns"]) assert.ok(profile.syscalls.some((x: any) => x.names.includes(call) && x.action === "SCMP_ACT_ALLOW"), call)

  const root = repo({ notes: notes() }, { people: true, extra: ["base:hosting"] })
  gitInit(root)
  try {
    assert.match(dockerfile(root), /^FROM ghcr\.io\/eliasstravik\/singular-base:0\.1$/m, "the box starts from the prebuilt base")
    const base = fs.readFileSync(new URL("../../../docker/base/Dockerfile", import.meta.url), "utf8")
    assert.match(base, /^FROM node:24-bookworm-slim/m)
    assert.match(base, /install -y --no-install-recommends .*bubblewrap/, "the plugin sandbox is in the box")
    assert.match(base, /postgresql-client-17/)
    assert.match(dockerfile(root), /^USER node$/m)
    assert.match(dockerfile(root), /--mount=type=secret,id=npm,env=NODE_AUTH_TOKEN/, "the registry's token is a build secret, never in the image")
    assert.doesNotMatch(dockerfile(root), /ARG NODE_AUTH_TOKEN/)
    const lockPath = path.join(root, "package-lock.json")
    const packages = { "": { dependencies: { "@eliasstravik/singular": "file:vendor/framework.tgz" } }, "node_modules/example": { resolved: "https://registry.npmjs.org/example/-/example.tgz" } }
    fs.writeFileSync(lockPath, JSON.stringify({ packages }))
    assert.doesNotMatch(dockerfile(root), /--mount|NODE_AUTH_TOKEN/)
    packages["node_modules/example"].resolved = "https://npm.pkg.github.com/download/private/example"
    fs.writeFileSync(lockPath, JSON.stringify({ packages }))
    assert.match(dockerfile(root), /--mount=type=secret,id=npm,env=NODE_AUTH_TOKEN/)
    const a = { where: { kind: "this" as const }, reach: { kind: "private" as const, address: "100.64.1.2", port: 80 }, backups: "/mnt/backup", timeZone: "Europe/Stockholm", passphrase: "a long backup passphrase", image: "ghcr.io/acme/acme" }
    const dry = await deploy(root, a, { dryRun: true })
    assert.equal(dry.ok, true)
    assert.equal(dry.address, "http://100.64.1.2")
    assert.ok(!fs.existsSync(path.join(root, "Dockerfile")), "a dry run writes nothing")
    // The compose file lives on the machine: the image only, never a build, never the repo.
    const compose = dry.files!["compose.yaml"]!
    assert.doesNotMatch(compose, /build:|origin|SINGULAR_REPO/)
    assert.match(compose, /SINGULAR_ROLE: vault/, "the vault is the same image")
    assert.match(compose, /postgres:17-alpine/)
    assert.ok(dry.steps.some((x) => x.step.includes("ghcr.io/acme/acme:main")))
    // The small shape: the embedded database, no Postgres box.
    const small = (await deploy(root, { ...a, database: "embedded" }, { dryRun: true })).files!["compose.yaml"]!
    assert.doesNotMatch(small, /postgres:17|DATABASE_URL/)
    // CI builds the image from main beside the checks; it becomes :main only once they pass.
    const ci = dry.files![".github/workflows/checks.yml"]!
    assert.match(ci, /needs: \[check, image\]/)
    assert.match(ci, /docker\/build-push-action/)
    assert.match(ci, /imagetools create -t "\$IMAGE:main"/)
    await assert.rejects(deploy(root, { ...a, image: "Not An Image!" }, { dryRun: true }), /not an image name/)
    await assert.rejects(deploy(root, { ...a, passphrase: "short" }), /at least 12 characters/)
    await assert.rejects(deploy(root, { ...a, timeZone: "Nowhere/Here" }), /not a time zone/)
    const cli = execFileSync(process.execPath, [BIN, "deploy", "--json"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).toString()
    assert.fail("deploy without answers should fail: " + cli)
  } catch (e: any) {
    if (e.code === "ERR_ASSERTION") throw e
    const j = JSON.parse(String(e.stdout))
    assert.equal(j.ok, false)
    assert.deepEqual(j.missing, ["--where this|ssh:<user@host>", "--reach private|public:<domain>", "--backups <folder>", "the backup passphrase on standard input with --passphrase-stdin"])
  } finally {
    rm(root)
  }
})

test("update: an older lock's base line is the version it starts from, and goes once package.json holds it", async () => {
  const { registry, REGISTRY_TOKEN } = await import("./registry.ts")
  const { version } = await import("../src/new.ts")
  const reg = await registry(["0.1.3", version()])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-update-"))
  const restore = env({ SINGULAR_REGISTRY: reg.url, NODE_AUTH_TOKEN: REGISTRY_TOKEN, SINGULAR_VENDOR: undefined })
  try {
    const r = newRepo("acme", { cwd: dir, install: false })
    assert.equal(r.ok, true, r.message)
    const root = path.join(dir, "acme")
    assert.equal((await updateCommand(root, undefined, { install: false })).changed, false, "the newest already")
    // A repo from before: its lock names the base, package.json does not.
    fs.writeFileSync(path.join(root, "singular.lock"), JSON.stringify({ base: "@eliasstravik/singular@0.1.3", plugins: {} }, null, 2) + "\n")
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
    delete pkg.dependencies["@eliasstravik/singular"]
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg, null, 2) + "\n")
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@x", "commit", "-qam", "Old base"], { cwd: root })
    const dry = await updateCommand(root, undefined, { dryRun: true, install: false })
    assert.match(dry.message, new RegExp(`Would move package.json from Singular 0\\.1\\.3 to ${version().replace(/\./g, "\\.")}`))
    const u = await updateCommand(root, undefined, { install: false })
    assert.equal(u.ok, true, u.message)
    assert.equal(u.committed, true)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "singular.lock"), "utf8")), { plugins: {} })
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).dependencies["@eliasstravik/singular"], version())
    assert.match(execFileSync("git", ["log", "-1", "--format=%s"], { cwd: root, encoding: "utf8" }), /^Update Singular to /)
    assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }), "")
  } finally {
    restore()
    await reg.close()
    rm(dir)
  }
})

test("backups off the machine: each one copied to S3-style storage (a stand-in), both kept 7 daily, 4 weekly, 6 monthly; a lost machine's backup opens from the copy; the restore check reads the newest through", async () => {
  const { keepers } = await import("../src/offsite.ts")
  const { createServer } = await import("node:http")
  // The keeping rule, on a year of nightly backups.
  const now = new Date("2026-12-02T02:00:00Z")
  const year = Array.from({ length: 365 }, (_, i) => ({ name: `d${i}`, at: new Date(now.getTime() - i * 86_400_000) }))
  const kept = keepers(year, undefined, now)
  for (let i = 0; i < 7; i++) assert.ok(kept.has(`d${i}`), `the last 7 days: day ${i}`)
  assert.ok(kept.has("d32"), "the newest of each of the last 6 months (Oct 31)")
  assert.ok(!kept.has("d200") && !kept.has("d8"), "older days go unless a week or month keeps them")
  assert.ok(kept.size <= 17, `at most 7 + 4 + 6 (${kept.size})`)

  // The storage: S3's way of putting, getting, removing and listing, and only with a signed request.
  const objects = new Map<string, Buffer>()
  const signed: string[] = []
  const s3 = createServer(async (req, res) => {
    const auth = String(req.headers.authorization ?? "")
    if (!auth.startsWith("AWS4-HMAC-SHA256 Credential=TESTKEY/")) return void (res.writeHead(403), res.end("<Error><Code>AccessDenied</Code></Error>"))
    signed.push(`${req.method} ${req.url}`)
    const u = new URL(req.url!, "http://s3")
    const [, bucket, ...rest] = u.pathname.split("/")
    if (bucket !== "acme-backups") return void (res.writeHead(404), res.end())
    const key = rest.map(decodeURIComponent).join("/")
    if (req.method === "GET" && !key && u.searchParams.get("list-type") === "2") {
      const prefix = u.searchParams.get("prefix") ?? ""
      const items = [...objects].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => `<Contents><Key>${k}</Key><LastModified>${new Date().toISOString()}</LastModified><Size>${v.length}</Size></Contents>`)
      res.writeHead(200, { "content-type": "application/xml" })
      return void res.end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${items.join("")}</ListBucketResult>`)
    }
    if (req.method === "PUT") {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      objects.set(key, Buffer.concat(chunks))
      return void (res.writeHead(200), res.end())
    }
    if (req.method === "GET") return void (objects.has(key) ? (res.writeHead(200), res.end(objects.get(key))) : (res.writeHead(404), res.end()))
    if (req.method === "DELETE") return void (objects.delete(key), res.writeHead(204), res.end())
    res.writeHead(400)
    res.end()
  })
  await new Promise<void>((r) => s3.listen(0, "127.0.0.1", r))
  const endpoint = `http://127.0.0.1:${(s3.address() as any).port}`

  const root = repo({ notes: keeper() }, { people: true, extra: ["base:activity", "base:hosting"] })
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "singular-data-"))
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), "singular-keys-"))
  const backups = fs.mkdtempSync(path.join(os.tmpdir(), "singular-backups-"))
  fs.writeFileSync(path.join(keys, "backup.passphrase"), "a long backup passphrase\n")
  // Forty older nights, here and there.
  for (let i = 1; i <= 40; i++) {
    const name = `acme-${new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)}T02-00-00Z.backup`
    fs.writeFileSync(path.join(backups, name), "old")
    objects.set(`nightly/${name}`, Buffer.from("old"))
  }
  const vault = await startVault({ keyDir: keys, backupsDir: backups, token: "t0ken", allow: [], log: () => {}, offsite: { endpoint, bucket: "acme-backups", prefix: "nightly", region: "auto", keyId: "TESTKEY", secret: "test-secret" } })
  const restoreEnv = env({ SINGULAR_VAULT: `http://127.0.0.1:${vault.port}`, SINGULAR_VAULT_TOKEN: "t0ken", SINGULAR_DATA: data, DATABASE_URL: undefined })
  const s = await startReal(root, { dataDir: data, port: 4761 })
  try {
    const OWNER = await becomeOwner(s.loader, s.address)
    await s.loader.call("notes.add", { text: "Kept off the machine" }, OWNER)
    const made = (await commandCall(s.loader, { machine: "backup" })) as any
    assert.equal(made.ok, true, JSON.stringify(made))
    const name = made.result.file
    assert.equal(made.result.copied, true)
    assert.match(made.result.offsite, /^s3:\/\/acme-backups\/nightly at 127\.0\.0\.1:\d+$/)
    assert.ok(objects.get(`nightly/${name}`)!.subarray(0, 22).toString().startsWith("age-encryption.org/v1"), "the copy is the locked file")
    assert.ok(!objects.get(`nightly/${name}`)!.includes(Buffer.from("Kept off the machine")))
    // Both copies keep the same set.
    const here = fs.readdirSync(backups).filter((f) => f.endsWith(".backup")).sort()
    const there = [...objects.keys()].map((k) => k.slice("nightly/".length)).sort()
    assert.deepEqual(here, there)
    assert.ok(here.length < 41 && here.length <= 17, `older nights went (${here.length} kept)`)
    assert.ok(here.includes(name))

    // The restore check: the newest, from the copy off the machine, unlocked and read through.
    const ok = ((await commandCall(s.loader, { machine: "backup-check" })) as any).result
    assert.equal(ok.ok, true, ok.message)
    assert.equal(ok.file, name)
    assert.match(ok.message, /s3:\/\/acme-backups/)
    assert.match(ok.message, /restores into a scratch database \(\d+ tables\)/)
    assert.ok(signed.some((l) => l.startsWith(`GET /acme-backups/nightly/${name}`)), "it fetched the copy")

    // This machine lost its file: the copy opens.
    fs.rmSync(path.join(backups, name))
    const opened = await fetch(`http://127.0.0.1:${vault.port}/open?file=${encodeURIComponent(name)}`, { method: "POST", headers: { authorization: "Bearer t0ken" } })
    assert.equal(opened.status, 200)
    assert.ok(Buffer.from(await opened.arrayBuffer()).length > 100)

    // A damaged copy: the check says so, and owners hear it.
    const bad = Buffer.from(objects.get(`nightly/${name}`)!)
    bad[bad.length - 20]! ^= 0xff
    objects.set(`nightly/${name}`, bad)
    const failed = ((await commandCall(s.loader, { machine: "backup-check" })) as any).result
    assert.equal(failed.ok, false)
    assert.match(failed.message, /backup file was changed|damaged/)
    assert.ok(JSON.stringify(await s.loader.call("activity.list", {}, OWNER)).includes("The restore check failed"))
  } finally {
    await s.stop()
    await vault.close()
    restoreEnv()
    s3.close()
    for (const d of [root, data, keys, backups]) rm(d)
  }
})

void manifest
void VIEW

test("several on one machine, private over https: the address people use is in every link; each listens on its own port; a held port is refused", async () => {
  const root = repo({ notes: notes() }, { people: true, extra: ["base:hosting"] })
  gitInit(root)
  try {
    const a = { where: { kind: "this" as const }, reach: { kind: "private" as const, address: "127.0.0.1", port: 4102, https: "https://mini.example.ts.net:8482" }, backups: "/tmp/b", timeZone: "Europe/Stockholm", passphrase: "a long enough passphrase" }
    const dry = await deploy(root, a, { dryRun: true })
    assert.equal(dry.address, "https://mini.example.ts.net:8482", "every link it hands out uses the https address")
    assert.match(dry.files!["machine.yaml"]!, /"127\.0\.0\.1:4102:80"/, "it listens only on 127.0.0.1, on its own port")
    await assert.rejects(deploy(root, { ...a, reach: { ...a.reach, https: "http://mini:8482" } }), /--address is where people reach it over https/)
    // The command takes --address with a private reach. A preview needs no passphrase.
    const cli = JSON.parse(execFileSync(process.execPath, [BIN, "deploy", "--where", "this", "--reach", "private:127.0.0.1:4103", "--address", "https://mini.example.ts.net:8483", "--backups", "/tmp/b", "--time-zone", "UTC", "--dry-run", "--json"], { cwd: root, encoding: "utf8", env: { ...process.env, SINGULAR_BACKUP_PASSPHRASE: "" } }))
    assert.equal(cli.address, "https://mini.example.ts.net:8483")
    await assert.rejects(deploy(root, { ...a, passphrase: "" }), /backup passphrase needs at least 12 characters/)

    // What other Singulars on the machine hold, from their machine.yaml: one per port.
    const held = heldBy([
      { project: "singular-shop", text: machineFile({ kind: "private", address: "127.0.0.1", port: 4102 }) },
      { project: "singular-stravik", text: machineFile({ kind: "private", address: "127.0.0.1", port: 4101 }) },
    ])
    assert.equal(held.get("127.0.0.1:4102"), "singular-shop")
    assert.equal(portTaken(held, { kind: "private", address: "127.0.0.1", port: 4102 }, "singular-cafe"), "singular-shop (127.0.0.1:4102)")
    assert.equal(portTaken(held, { kind: "private", address: "127.0.0.1", port: 4102 }, "singular-shop"), undefined, "its own port again is fine")
    assert.equal(portTaken(held, { kind: "private", address: "127.0.0.1", port: 4103 }, "singular-cafe"), undefined)
    assert.match(portTaken(heldBy([{ project: "singular-pub", text: machineFile({ kind: "public", domain: "acme.example" }) }]), { kind: "public", domain: "b.example" }, "singular-b") ?? "", /singular-pub/)
  } finally {
    rm(root)
  }
})

test("a hosting notice uses the recipient's language in the captured mail", async () => {
  const root = repo({ notes: notes() }, { people: true, extra: ["base:mail", "base:hosting"] })
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), "singular-localized-mail-"))
  fs.writeFileSync(path.join(keys, "backup.passphrase"), "throwaway backup test phrase\n")
  fs.mkdirSync(path.join(root, "languages"))
  fs.writeFileSync(path.join(root, "languages", "de.json"), JSON.stringify({
    "server.hosting.noticeSubject": "[DE subject] {business} / {title}",
    "server.hosting.checkFailed": "[DE restore check failed]",
    "server.hosting.noBackup": "[DE no backup]",
  }))
  const vault = await startVault({ keyDir: keys, backupsDir: path.join(keys, "backups"), token: "local-test", allow: [], log: () => {} })
  const reset = env({ SINGULAR_VAULT: `http://127.0.0.1:${vault.port}`, SINGULAR_VAULT_TOKEN: "local-test" })
  const app = await startReal(root, { dataDir: path.join(root, ".singular"), port: 0, log: () => {} })
  try {
    const person = await becomeOwner(app.loader, app.address)
    await app.loader.call("ui.set_pref", { key: "language", value: "de" }, person)
    const check = (await commandCall(app.loader, { machine: "backup-check" })) as any
    assert.equal(check.result.ok, false)
    const [caught] = await app.loader.need<import("../base/mail/index.ts").MailApi>("mail")!.caught()
    assert.equal(caught?.subject, "[DE subject] Acme / [DE restore check failed]")
    assert.match(caught?.text ?? "", /\[DE no backup\]/)
    console.log(caught!.subject)
  } finally {
    await app.stop()
    reset()
    await vault.close()
    rm(root)
    rm(keys)
  }
})
