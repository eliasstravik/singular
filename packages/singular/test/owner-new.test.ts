// singular owner new: a new owner's Singular on Railway in one go. These tests stand in for gh and railway (a Run that
// answers as they do) and check the order of the steps, that keys only ever go on standard input, the files of the
// Railway shape, and what it says when a step fails. The real run (GitHub and Railway for real) is tried by hand on a
// throwaway owner, then deleted: docs/new-owner.md.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { checkAnswers, ownerNew, railwayFiles, type Ran, type Run, skillSourcesSetting } from "../src/owner-new.ts"
import { main } from "../src/cli.ts"
import { parseSeed } from "../base/skills/index.ts"

const PASS = "a long backup passphrase"
const answers = { name: "acme", title: "Acme", repo: "maker/acme", workspace: "Maker", skills: "maker/acme-skills", shared: ["maker/skills"], timeZone: "Europe/Stockholm", passphrase: PASS }

type Call = { cmd: string; args: string[]; input?: string }
function standIn(over: (c: Call) => Ran | undefined = () => undefined): { run: Run; calls: Call[] } {
  const calls: Call[] = []
  const ok = (out = ""): Ran => ({ code: 0, out, err: "" })
  const run: Run = async (cmd, args, o = {}) => {
    const c = { cmd, args, ...(o.input ? { input: o.input } : {}) }
    calls.push(c)
    const forced = over(c)
    if (forced) return forced
    const a = args.join(" ")
    if (cmd === "gh" && a === "api user --jq .login") return ok("maker\n")
    if (cmd === "gh" && a.startsWith("api repos/maker/skills")) return ok("maker/skills\n")
    if (cmd === "gh" && a.startsWith("api repos/")) return { code: 1, out: "", err: "Not Found (HTTP 404)" }
    if (cmd === "railway" && args[0] === "init") return ok(JSON.stringify({ id: "proj-1", name: "Acme" }))
    if (cmd === "railway" && args[0] === "domain") return ok(JSON.stringify({ domain: "https://singular-production-1.up.railway.app" }))
    if (cmd === "railway" && args[0] === "ssh") return ok('starting…\n{"ok":true,"message":"A new one-time owner link.","link":"https://singular-production-1.up.railway.app/_singular/owner?code=once"}\n')
    return ok()
  }
  return { run, calls }
}

test("owner new: the repo, the skills repo, the Railway project, the keys on standard input only, then the owner link", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "owner-new-"))
  try {
    const { run, calls } = standIn()
    const waited: string[] = []
    const r = await ownerNew(answers, { cwd, run, install: false, waitReady: async (a) => (waited.push(a), true) })
    assert.equal(r.ok, true, r.message)
    assert.equal(r.address, "https://singular-production-1.up.railway.app")
    assert.equal(r.mcp, "https://singular-production-1.up.railway.app/mcp")
    assert.equal(r.ownerLink, "https://singular-production-1.up.railway.app/_singular/owner?code=once")
    assert.deepEqual(waited, [r.address])
    assert.equal(r.skillSources, "maker/skills,maker/acme-skills#github", "the new skills repo is private: read with the owner's GitHub account")
    // The order: checks first, then the repo, the skills repo, the project, its keys, its address, the deploys, the link.
    const steps = calls.map((c) => `${c.cmd} ${c.args.slice(0, 2).join(" ")}`)
    const at = (s: string) => steps.findIndex((x) => x.startsWith(s))
    for (const [a, b] of [["gh repo create", "railway init"], ["railway init", "railway config"], ["railway config", "railway variable"], ["railway variable", "railway domain"], ["railway domain", "railway redeploy"], ["railway redeploy", "railway ssh"]]) assert.ok(at(a) >= 0 && at(a) < at(b), `${a} before ${b}: ${steps.join(" | ")}`)
    assert.equal(calls.filter((c) => c.cmd === "gh" && c.args[1] === "create").length, 2, "the repo and the skills repo")
    // Keys: on standard input, to the vault, never in an argument; the vault's token made here and never returned.
    const sets = calls.filter((c) => c.args[0] === "variable")
    assert.deepEqual(sets.map((c) => [c.args[2], c.args[c.args.indexOf("--service") + 1], c.args.includes("--stdin")]), [["SINGULAR_VAULT_TOKEN", "vault", true], ["SINGULAR_BACKUP_PASSPHRASE", "vault", true]])
    assert.equal(sets[1]!.input, PASS)
    const token = sets[0]!.input!
    assert.ok(token.length >= 40)
    for (const c of calls) for (const secret of [PASS, token]) assert.ok(!c.args.some((x) => x.includes(secret)), `${c.cmd} ${c.args[0]} got a key in its arguments`)
    assert.ok(!JSON.stringify(r).includes(token) && !JSON.stringify(r).includes(PASS))
    // The repo: Skills on, the Railway shape, no key in any file.
    const dir = path.join(cwd, "acme")
    assert.ok(JSON.parse(fs.readFileSync(path.join(dir, "singular.json"), "utf8")).plugins.includes("base:skills"))
    for (const f of [".railway/railway.ts", ".railway/Caddyfile", "scripts/start-container.sh", "Dockerfile"]) assert.ok(fs.existsSync(path.join(dir, f)), f)
    assert.ok(fs.statSync(path.join(dir, "scripts/start-container.sh")).mode & 0o100, "the start script runs")
    const every = fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => !f.startsWith(".git/") && fs.statSync(path.join(dir, f)).isFile())
    for (const f of every) assert.ok(!fs.readFileSync(path.join(dir, f), "utf8").includes(PASS), `${f} holds the passphrase`)
    assert.match(fs.readFileSync(path.join(dir, ".railway/railway.ts"), "utf8"), /SINGULAR_SKILL_SOURCES: "maker\/skills,maker\/acme-skills#github"/)
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
})

test("owner new: nothing is made before both tools are signed in and the names are free; a failure halfway says how to undo", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "owner-new-"))
  try {
    const signedOut = standIn((c) => (c.cmd === "railway" && c.args[0] === "whoami" ? { code: 1, out: "", err: "Unauthorized" } : undefined))
    const r1 = await ownerNew(answers, { cwd, run: signedOut.run, install: false })
    assert.equal(r1.ok, false)
    assert.match(r1.message, /railway login/)
    assert.ok(!fs.existsSync(path.join(cwd, "acme")) && !signedOut.calls.some((c) => c.args[1] === "create"))
    const taken = standIn((c) => (c.cmd === "gh" && c.args.join(" ").startsWith("api repos/maker/acme ") ? { code: 0, out: "maker/acme", err: "" } : undefined))
    assert.match((await ownerNew(answers, { cwd, run: taken.run, install: false })).message, /maker\/acme is on GitHub already/)
    // The project's setup fails: what was made, and how to take each away.
    const broken = standIn((c) => (c.cmd === "railway" && c.args[0] === "config" ? { code: 1, out: "", err: "apply failed" } : undefined))
    const r3 = await ownerNew(answers, { cwd, run: broken.run, install: false })
    assert.equal(r3.ok, false)
    assert.match(r3.message, /apply failed/)
    assert.deepEqual(r3.undo, ["railway delete --project proj-1 --yes", "rm -rf acme", "gh repo delete maker/acme --yes", "gh repo delete maker/acme-skills --yes"])
    // Dry run: says what, makes nothing.
    fs.rmSync(path.join(cwd, "acme"), { recursive: true, force: true })
    const dry = standIn()
    const r4 = await ownerNew(answers, { cwd, run: dry.run, dryRun: true })
    assert.match(r4.message, /^Would make: .*maker\/acme-skills \(private, new\)/)
    assert.ok(!fs.existsSync(path.join(cwd, "acme")) && !dry.calls.some((c) => c.args[1] === "create" || c.args[0] === "init"))
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true })
  }
})

test("owner new: the answers it checks, the skill sources it writes, and the Railway shape's files", async () => {
  assert.deepEqual(checkAnswers(answers), [])
  const bad = checkAnswers({ ...answers, name: "Acme", repo: "acme", passphrase: "short", timeZone: "Mars/Base", shared: ["x"] })
  assert.equal(bad.length, 5)
  const setting = skillSourcesSetting(["maker/skills/general@main"], "acme/skills", true)
  assert.deepEqual(parseSeed(setting).sources, [
    { repo: "maker/skills", folder: "general", ref: "main", account: null },
    { repo: "acme/skills", folder: "", ref: "", account: "github" },
  ])
  const files = railwayFiles(answers, setting)
  assert.match(files[".railway/railway.ts"]!, /SINGULAR_VAULT_TOKEN: preserve\(\)/)
  assert.match(files[".railway/railway.ts"]!, /github\("maker\/acme"/)
  assert.doesNotMatch(files[".github/workflows/checks.yml"]!, /image:|packages: write/)
  assert.match(files[".github/workflows/checks.yml"]!, /npx singular check/)
  assert.match(files.Dockerfile!, /caddy postgresql-client-18/)
  // The command line: asked nothing with --json, it names what is missing.
  let said = ""
  const code = await main(["owner", "new", "acme", "--repo", "maker/acme", "--json"], { write: (s) => void (said += s) })
  assert.equal(code, 1)
  assert.match(JSON.parse(said).message, /--workspace/)
})
