// The repo as a whole: one version everywhere, everything private, the agent plugin's files, and the name.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { brand } from "../packages/singular/src/brand.ts"
import { repack, SPEC } from "../scripts/agent-plugin.ts"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const json = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8"))

test("one version for everything, raised 0.0.1 at a time, never above 0.1.x", () => {
  const v = json("plugin.json").version
  assert.match(v, /^0\.1\.\d+$/, "Singular stays at 0.1.x (AGENTS.md)")
  assert.equal(json(".claude-plugin/plugin.json").version, v)
  assert.equal(json(".codex-plugin/plugin.json").version, v)
  assert.equal(json("packages/singular/package.json").version, v)
  assert.equal(json("packages/create-singular/package.json").version, v)
  assert.equal(json("packages/client/package.json").version, v)
  assert.equal(json("packages/create-singular-app/package.json").version, v)
  assert.equal(json("packages/create-singular/package.json").dependencies[brand.package], v)
  const lock = json("package-lock.json")
  assert.equal(lock.packages["packages/singular"].version, v)
  assert.equal(lock.packages["packages/create-singular"].version, v)
  assert.equal(lock.packages["packages/client"].version, v)
  assert.equal(lock.packages["packages/create-singular-app"].version, v)
})

test("ready to publish to the public npm registry with provenance, and a guard outside the publish workflow", () => {
  assert.equal(json("package.json").private, true, "the workspace root is never a package")
  for (const f of ["packages/singular/package.json", "packages/create-singular/package.json", "packages/client/package.json", "packages/create-singular-app/package.json"]) {
    const p = json(f)
    assert.equal(p.private, undefined, f)
    assert.deepEqual(p.publishConfig, { access: "public", provenance: true }, f)
    assert.match(p.scripts.prepublishOnly, /SINGULAR_RELEASE !== 'yes'/, f)
    assert.equal(p.license, "MIT", f)
  }
  const r = spawnSync(process.execPath, ["-e", json("packages/singular/package.json").scripts.prepublishOnly.replace(/^node -e /, "").replace(/^"|"$/g, "").replace(/\\"/g, '"')], { encoding: "utf8", env: { ...process.env, SINGULAR_RELEASE: "" } })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /Not published/)
})

test("the framework's own dependencies are exact versions: a new repo gets what was tested (a caret once pulled a broken release)", () => {
  const deps = json("packages/singular/package.json").dependencies
  const loose = Object.entries(deps).filter(([, v]) => !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(String(v)))
  assert.deepEqual(loose, [])
})

test("package names and the command follow brand.ts", () => {
  assert.equal(json("packages/singular/package.json").name, brand.package)
  assert.equal(json("packages/create-singular/package.json").name, brand.starter)
  assert.equal(json("packages/create-singular-app/package.json").name, brand.appStarter)
  assert.deepEqual(json("packages/singular/package.json").bin, { [brand.command]: "./bin/singular.js" })
  // npx github:<owner>/<repo> runs the command from the source.
  assert.deepEqual(json("package.json").bin, { [brand.command]: "packages/singular/bin/singular.js" })
  for (const f of ["packages/singular/src", "packages/singular/base", "packages/singular/template"]) assert.ok(json("package.json").files.includes(f), f)
})

test("the agent plugin: the one skill and the setup command, for both kinds of agent", () => {
  const skill = fs.readFileSync(path.join(ROOT, "skills/singular/SKILL.md"), "utf8")
  assert.match(skill, /^---\nname: singular\ndescription: "[^\n]+"\n---\n/)
  assert.ok(skill.includes("../../packages/singular/bin/singular.js"))
  assert.ok(fs.existsSync(path.join(ROOT, "skills/singular", "../../packages/singular/bin/singular.js")))
  assert.equal(json(".claude-plugin/plugin.json").name, brand.command)
  assert.deepEqual(json(".claude-plugin/marketplace.json").plugins.map((p: any) => [p.name, p.source]), [[brand.command, "./"]])
  assert.equal(json(".codex-plugin/plugin.json").skills, "./skills/")
  assert.deepEqual(json(".agents/plugins/marketplace.json").plugins.map((p: any) => [p.name, p.source.path]), [[brand.command, "./"]])
  assert.match(fs.readFileSync(path.join(ROOT, "commands/setup.md"), "utf8"), /singular new/)
})

test("the agent plugin is written once in the shared format and repacked for the apps that use their own", () => {
  const shared = json("plugin.json")
  assert.equal(shared.$schema, `${SPEC}/plugin.schema.json`)
  assert.match(shared.name, /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/)
  for (const k of Object.keys(shared)) assert.ok(["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"].includes(k), k)
  // One skill, one connection: a coding agent in a business's repo starts its own Singular's connection, never one
  // fetched from the registry.
  assert.deepEqual(fs.readdirSync(path.join(ROOT, "skills")), ["singular"])
  const mcp = json("mcp.json")
  assert.equal(mcp.$schema, `${SPEC}/mcp.schema.json`)
  assert.deepEqual(Object.keys(mcp.mcpServers), ["singular"])
  assert.ok(mcp.mcpServers.singular.args.includes("--no-install"))
  for (const [f, v] of Object.entries(repack(shared))) {
    if (typeof v === "string") assert.equal(fs.readFileSync(path.join(ROOT, f), "utf8"), v, `${f} is out of date: npm run agent-plugin`)
    else assert.deepEqual(json(f), JSON.parse(JSON.stringify(v)), `${f} is out of date: npm run agent-plugin`)
  }
  // A team's copy points at its own Singular's address.
  const team = repack(shared, "https://acme.example/") as any
  assert.deepEqual(team["mcp.json"].mcpServers.singular, { type: "streamable-http", url: "https://acme.example/agent" })
  assert.deepEqual(team[".mcp.json"].mcpServers.singular, { type: "http", url: "https://acme.example/agent" })
})

test("every file says Singular: the old name is left only in the frozen history and where a doc says it was renamed", () => {
  const frozen = ["docs/launch/", "docs/one-system-per-business/", "docs/handoff/", "docs/shape/"]
  const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !frozen.some((d) => f.startsWith(d)) && !["test/agent-plugin.test.ts", "AGENTS.md", "README.md"].includes(f))
  const stray = files.filter((f) => {
    const buf = fs.readFileSync(path.join(ROOT, f))
    return !buf.includes(0) && /workbench/i.test(buf.toString("utf8"))
  })
  assert.deepEqual(stray, [])
})
