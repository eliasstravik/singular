// singular new <name>: starts a business's repo. A folder with the config, an empty plugins/ folder, notes for
// agents, a git repository and the framework installed. "." makes it in the folder you are in.
// The framework comes from the public npm registry (or the mirror npm is set to use, written into the repo's .npmrc).
// Run from Singular's own source with SINGULAR_VENDOR=1 (before a version is on the registry), the framework is packed
// into vendor/ instead.
import { DOCKERIGNORE, dockerfile } from "./deploy.ts"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { brand } from "./brand.ts"
import { npmrc, registryUrl } from "./registry.ts"

const PKG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const TEMPLATE = path.join(PKG_DIR, "template")
/** The base plugins a new repo starts with, in order: each one's own Settings and powers go with it if left out. */
/** The base pack in its order. Users (the people the business serves) and Live (pages that update by themselves) are off until asked for. */
export const BASE_ALL = ["storage", "members", "approvals", "accounts", "mail", "users", "live", "triggers", "activity", "ui", "agent", "clients", "plugins", "hosting"]
/** What can be added with --with (new) or enable, and what each brings along. */
export const OPTIONAL: Record<string, string[]> = { users: ["users", "live"], live: ["live"], clients: ["clients", "live"] }
export const BASE_ON = BASE_ALL.filter((b) => !Object.keys(OPTIONAL).includes(b))

/** The base pack's lines with these optional parts in their places; a name that is not one is refused. */
export function basePack(withParts: string[] = []): string[] {
  const bad = withParts.filter((w) => !OPTIONAL[w])
  if (bad.length) throw new Error(`"${bad.join(", ")}" is not something to add: ${Object.keys(OPTIONAL).join(" or ")}.`)
  const on = new Set([...BASE_ON, ...withParts.flatMap((w) => OPTIONAL[w]!)])
  return BASE_ALL.filter((b) => on.has(b))
}

export type NewResult = {
  ok: boolean
  message: string
  dir?: string
  files?: string[]
  git?: boolean
  installed?: boolean
  framework?: string
  next?: string
}

export function version(): string {
  return JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8")).version
}

/** The framework's own source checkout, when this copy runs from one. */
export function sourceRoot(): string | undefined {
  const up = path.join(PKG_DIR, "..", "..")
  try {
    return JSON.parse(fs.readFileSync(path.join(up, "package.json"), "utf8")).name === "singular-source" ? up : undefined
  } catch {
    return undefined
  }
}

export function titleOf(name: string) {
  return name
    .split("-")
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ")
}

export function newRepo(given: string | undefined, opts: { cwd?: string; dryRun?: boolean; install?: boolean; title?: string; with?: string[] } = {}): NewResult {
  const cwd = opts.cwd ?? process.cwd()
  const here = given === "." || given === "./"
  const name = here
    ? path
        .basename(cwd)
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "")
    : given
  if (!name || !/^[a-z][a-z0-9-]*$/.test(name)) return { ok: false, message: `Say what to call it, in lower case letters, digits and dashes: ${brand.command} new acme (or "." for the folder you are in).` }
  const dir = here ? cwd : path.resolve(cwd, name)
  const shown = here ? "this folder" : `${name}/`
  // Dot files (.git, an agent's settings) may be there already; anything else means the folder is someone's work.
  if (fs.existsSync(path.join(dir, brand.config))) return { ok: false, message: `${shown} holds a ${brand.name} repo already.` }
  if (fs.existsSync(dir) && fs.readdirSync(dir).some((f) => !f.startsWith("."))) return { ok: false, message: `${shown} is there already and not empty. Pick another name, or empty it first.` }

  let pack: string[]
  try {
    pack = basePack(opts.with)
  } catch (e: any) {
    return { ok: false, message: e.message }
  }
  const title = opts.title ?? titleOf(name)
  const v = version()
  const source = process.env.SINGULAR_VENDOR ? sourceRoot() : undefined
  let registry: string
  try {
    registry = registryUrl(cwd)
  } catch (e: any) {
    return { ok: false, message: e.message }
  }
  const tgz = `vendor/${brand.package.replace(/^@/, "").replace("/", "-")}-${v}.tgz`
  const files: Record<string, string> = {
    "package.json":
      JSON.stringify(
        {
          name,
          private: true,
          type: "module",
          engines: { node: ">=24" },
          scripts: { dev: `${brand.command} dev`, check: `${brand.command} check` },
          dependencies: { [brand.package]: source ? `file:${tgz}` : v },
        },
        null,
        2,
      ) + "\n",
    [brand.config]: JSON.stringify({ name: title, runtimes: {}, plugins: pack.map((b) => brand.base + b) }, null, 2) + "\n",
    [brand.lock]: JSON.stringify({ plugins: {} }, null, 2) + "\n",
    ...(npmrc(registry) ? { ".npmrc": npmrc(registry) } : {}),
    "plugins/.gitkeep": "",
    ".gitignore": `node_modules/\n${brand.dir}/\n.env\n.env.*\n`,
    [CI_FILE]: ciWorkflow(),
    // The one box, built by CI from every merge to main.
    Dockerfile: dockerfile(undefined, !!source || !npmrc(registry)),
    ".dockerignore": DOCKERIGNORE,
    "AGENTS.md": fill(fs.readFileSync(path.join(TEMPLATE, "AGENTS.md"), "utf8"), { title, command: brand.command, package: brand.package, config: brand.config, dir: brand.dir, lock: brand.lock }),
    "CLAUDE.md": "@AGENTS.md\n",
    "README.md": `# ${title}\n\n${title}'s own app, built on ${brand.name}. See AGENTS.md for how it is built and run.\n\n\`\`\`\nnpm install\nnpx ${brand.command} dev\n\`\`\`\n`,
  }
  const list = [...Object.keys(files), ...(source ? [tgz] : [])].sort()
  const next = `${here ? "" : `cd ${name} && `}npx ${brand.command} dev`
  if (opts.dryRun) return { ok: true, message: `Would make ${shown}: ${list.join(", ")}; start a git repository; ${opts.install === false ? "not install" : "install"} the framework.`, dir, files: list, next }

  fs.mkdirSync(dir, { recursive: true })
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), text)
  }
  if (source) {
    // Not on the registry: pack the framework from the source into vendor/, and depend on that file.
    fs.mkdirSync(path.join(dir, "vendor"), { recursive: true })
    execFileSync("npm", ["pack", "--silent", "--pack-destination", path.join(dir, "vendor")], { cwd: PKG_DIR, stdio: ["ignore", "pipe", "pipe"] })
  }
  const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { cwd: dir, stdio: "pipe", encoding: "utf8" })
  let installed = false
  let note = ""
  if (opts.install !== false) {
    try {
      run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"])
      installed = true
    } catch (e: any) {
      const why = String(e.stderr ?? e.message)
      note = /E401|E403|ENEEDAUTH|E404/.test(why)
        ? `npm could not get ${brand.package} ${v} from ${registry}. Check that your npm settings can read that package, then run npm install in ${shown}.`
        : `npm install did not finish. Check your npm settings and connection to ${registry}, then run npm install in ${shown}.`
    }
  }
  let git = true
  try {
    if (!fs.existsSync(path.join(dir, ".git"))) run("git", ["init", "-q", "-b", "main"])
    run("git", ["add", "-A"])
    // The person's own git name when they have one; else the commit is signed as the framework.
    const who = (k: string) => {
      try {
        return run("git", ["config", k]).trim()
      } catch {
        return ""
      }
    }
    const id = who("user.name") && who("user.email") ? [] : ["-c", `user.name=${brand.name}`, "-c", `user.email=${brand.command}@localhost`]
    run("git", [...id, "commit", "-q", "-m", `Start ${title}'s ${brand.name}`])
  } catch {
    git = false
  }
  return {
    ok: !note,
    message: note ? `${shown} was made. ${note}` : `${shown} made · ${git ? "git repo started" : "no git repo started (git is missing, or .git is not writable here)"} · ${brand.name} ${v}${source ? " (packed from the source into vendor/)" : ""} ${installed ? "installed" : "not installed yet: run npm install"}.`,
    dir,
    files: list,
    git,
    installed,
    framework: v,
    ...(!note ? { next } : {}),
  }
}

function fill(text: string, vars: Record<string, string>) {
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`)
}

/** Where a business's repo keeps its checks for the code host to run on every pull request and every push to main. */
export const CI_FILE = ".github/workflows/checks.yml"

/**
 * The checks workflow: every plugin's manifest against its code, then its own checks, as `singular check` runs them;
 * then, on main, the one box built and pushed to the private container registry. A merge to main is the deploy.
 */
export function ciWorkflow(): string {
  return `# Every pull request and every push to main: ${brand.command} check (each plugin's manifest against its code, then its
# own checks). On main, once they pass, the box is built and pushed to GitHub's private container registry as :main
# and :<commit>; the real one's updater (or the host) takes it from there. Written by ${brand.command}.
name: Checks
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
  packages: write
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci --ignore-scripts --no-audit --no-fund
      - run: npx ${brand.command} check
  image:
    needs: check
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: echo "IMAGE=ghcr.io/\${GITHUB_REPOSITORY,,}" >> "$GITHUB_ENV"
      - uses: docker/setup-buildx-action@v3
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: \${{ github.actor }}
          password: \${{ secrets.GITHUB_TOKEN }}
      - uses: docker/build-push-action@v6
        with:
          context: .
          push: true
          tags: \${{ env.IMAGE }}:main,\${{ env.IMAGE }}:\${{ github.sha }}
          secrets: npm=\${{ secrets.GITHUB_TOKEN }}
`
}

/** singular enable users|live: the optional base parts into the config, in their places. */
export function enableParts(root: string, parts: string[], dryRun = false): { ok: boolean; message: string; added?: string[] } {
  if (!parts.length) return { ok: false, message: `Say what to add: ${brand.command} enable ${Object.keys(OPTIONAL).join("|")}.` }
  const file = path.join(root, brand.config)
  const c = JSON.parse(fs.readFileSync(file, "utf8"))
  const have = new Set<string>((c.plugins ?? []).filter((p: string) => p.startsWith(brand.base)).map((p: string) => p.slice(brand.base.length)))
  let want: string[]
  try {
    want = basePack([...parts, ...Object.keys(OPTIONAL).filter((o) => have.has(o))])
  } catch (e: any) {
    return { ok: false, message: e.message }
  }
  const added = want.filter((b) => !have.has(b))
  if (!added.length) return { ok: true, message: `${parts.join(" and ")} ${parts.length === 1 ? "is" : "are"} on already.`, added }
  if (dryRun) return { ok: true, message: `Would add ${added.map((a) => brand.base + a).join(", ")} to ${brand.config}.`, added }
  // Each one goes right after the base part before it in the pack's order, so the order stays the pack's.
  const list: string[] = [...(c.plugins ?? [])]
  for (const a of added) {
    const before = BASE_ALL.slice(0, BASE_ALL.indexOf(a)).reverse().find((b) => list.includes(brand.base + b))
    const at = before ? list.indexOf(brand.base + before) + 1 : 0
    list.splice(at, 0, brand.base + a)
  }
  c.plugins = list
  fs.writeFileSync(file, JSON.stringify(c, null, 2) + "\n")
  return { ok: true, message: `Added ${added.map((a) => brand.base + a).join(", ")} to ${brand.config}. Dev loads ${added.length === 1 ? "it" : "them"} at its next start; commit it to take ${added.length === 1 ? "it" : "them"} to the real one.`, added }
}
