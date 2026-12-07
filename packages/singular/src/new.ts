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
/** The base pack in its order. Users (the people the business serves), Live (pages that update by themselves), Clients and Skills (the business's own skills for agents) are off until asked for. */
export const BASE_ALL = ["storage", "members", "accounts", "services", "mail", "users", "live", "triggers", "activity", "skills", "ui", "agent", "clients", "plugins", "hosting"]
/** What can be added with --with (new) or enable, and what each brings along. */
/** Services is on in a new repo; an older one adds it with enable services. */
export const OPTIONAL: Record<string, string[]> = { users: ["users", "live"], live: ["live"], clients: ["clients", "live"], services: ["services"], skills: ["skills"] }
export const BASE_ON = BASE_ALL.filter((b) => !["users", "live", "clients", "skills"].includes(b))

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
    [UPDATE_FILE]: updateWorkflow(),
    // The one box, built by CI from every merge to main.
    Dockerfile: dockerfile(undefined, !!source || !npmrc(registry), !!source),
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
 * on main the box is built at the same time and becomes :main once the checks pass. A merge to main is the deploy.
 */
export function ciWorkflow(): string {
  return `# Every pull request and every push to main: ${brand.command} check (each plugin's manifest against its code, its own
# checks, and no migration changed that may have run already). On main the box is built at the same time from
# ${brand.name}'s prebuilt base and pushed to GitHub's private container registry as :<commit>; once the checks pass it
# becomes :main, which the real one's updater (or the host) takes. Written by ${brand.command}.
name: Checks
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
  packages: write
concurrency:
  group: checks-\${{ github.event_name == 'pull_request' && github.ref || github.run_id }}
  cancel-in-progress: \${{ github.event_name == 'pull_request' }}
jobs:
  check:
    runs-on: ubuntu-latest
    env:
      # What the migrations are compared with: the pull request's base, or main before this push.
      SINGULAR_CHECK_BASE: \${{ github.event.pull_request.base.sha || github.event.before }}
    steps:
      - uses: actions/checkout@v4
        with:
          filter: blob:none
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
      - run: npm ci --prefer-offline --ignore-scripts --no-audit --no-fund
      - run: npx ${brand.command} check
  image:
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
          tags: \${{ env.IMAGE }}:\${{ github.sha }}
          secrets: npm=\${{ secrets.GITHUB_TOKEN }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
  main:
    # The box that passed its checks is the one the real one takes.
    needs: [check, image]
    runs-on: ubuntu-latest
    steps:
      - run: echo "IMAGE=ghcr.io/\${GITHUB_REPOSITORY,,}" >> "$GITHUB_ENV"
      - uses: docker/setup-buildx-action@v3
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: \${{ github.actor }}
          password: \${{ secrets.GITHUB_TOKEN }}
      - run: docker buildx imagetools create -t "$IMAGE:main" "$IMAGE:$GITHUB_SHA"
`
}

/** Where a business's repo keeps the workflow that takes each new ${brand.name}. */
export const UPDATE_FILE = ".github/workflows/singular-update.yml"

/**
 * The update workflow: on each new ${brand.name} (the framework repo sends singular-next for every merge to its main and
 * singular-released for each release), every morning, or by hand, it runs singular update, then the same checks as a
 * pull request right here, and opens the pull request with auto-merge on. A pull request opened with the workflow's
 * own GITHUB_TOKEN starts no workflows (GitHub shows its checks as waiting), so it uses SINGULAR_UPDATE_TOKEN when the
 * repo has one: a GitHub App's token or a fine-grained token with Contents and Pull requests: read and write.
 */
export function updateWorkflow(): string {
  return `# Takes each new ${brand.name}: singular update, the checks right here, then a pull request that merges by itself once
# its required checks pass. FOLLOW (a repository variable) picks the line: next (every merge to ${brand.name}'s main,
# the default) or latest (the batched releases). SINGULAR_UPDATE_TOKEN (a secret: a GitHub App's token, or a
# fine-grained token with Contents and Pull requests: read and write) opens the pull request so its checks run;
# without it GitHub holds them (a pull request opened by GITHUB_TOKEN starts no workflows), which is why the checks
# also run in this job. Turn on "Allow auto-merge" in the repo's settings. Written by ${brand.command}.
name: Update ${brand.name}
on:
  repository_dispatch:
    types: [singular-released, singular-next]
  schedule:
    - cron: "17 5 * * *"
  workflow_dispatch:
    inputs:
      version:
        description: A version, next or latest (empty for the repo's line)
        type: string
        default: ""
permissions:
  contents: write
  pull-requests: write
concurrency:
  group: singular-update
  cancel-in-progress: true
jobs:
  update:
    runs-on: ubuntu-latest
    env:
      GH_TOKEN: \${{ secrets.SINGULAR_UPDATE_TOKEN || github.token }}
      WANT: \${{ inputs.version || github.event.client_payload.version || vars.FOLLOW || 'next' }}
    steps:
      - uses: actions/checkout@v4
        with:
          filter: blob:none
          token: \${{ secrets.SINGULAR_UPDATE_TOKEN || github.token }}
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
      - run: npm ci --prefer-offline --ignore-scripts --no-audit --no-fund
      - name: Take it
        id: up
        run: |
          # A singular-released event on a repo that follows next is older than what it has: skip it.
          if [ "\${{ github.event.action }}" = singular-released ] && [ "\${{ vars.FOLLOW || 'next' }}" = next ]; then echo "follows next"; exit 0; fi
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git checkout -B singular-update
          before=$(git rev-parse HEAD)
          npx ${brand.command} update "$WANT"
          [ "$(git rev-parse HEAD)" = "$before" ] && { echo "nothing new"; exit 0; }
          echo "version=$(node -p 'require("./node_modules/${brand.package}/package.json").version')" >> "$GITHUB_OUTPUT"
      - name: The checks, here (they run again on the pull request when the token lets them)
        if: steps.up.outputs.version != ''
        run: npx ${brand.command} check
        env:
          SINGULAR_CHECK_BASE: \${{ github.sha }}
      - name: The pull request, merging by itself once its checks pass
        if: steps.up.outputs.version != ''
        env:
          V: \${{ steps.up.outputs.version }}
        run: |
          git push -f origin singular-update
          n=$(gh pr list --head singular-update --state open --json number --jq '.[0].number')
          if [ -z "$n" ]; then
            gh pr create --head singular-update --title "Update ${brand.name} to $V" --body "${brand.name} $V. The checks passed in the run that opened this: $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
          else
            gh pr edit "$n" --title "Update ${brand.name} to $V"
          fi
          gh pr merge singular-update --auto --squash || echo "::warning::Auto-merge is off in this repo's settings: merge the pull request by hand."
`
}

/** singular enable users|live: the optional base parts into the config, in their places. */
export function enableParts(root: string, parts: string[], dryRun = false): { ok: boolean; message: string; added?: string[] } {
  if (!parts.length) return { ok: false, message: `Say what to add: ${brand.command} enable ${Object.keys(OPTIONAL).join("|")}.` }
  const file = path.join(root, brand.config)
  const c = JSON.parse(fs.readFileSync(file, "utf8"))
  const have = new Set<string>((c.plugins ?? []).filter((p: string) => p.startsWith(brand.base)).map((p: string) => p.slice(brand.base.length)))
  const bad = parts.filter((w) => !OPTIONAL[w])
  if (bad.length) return { ok: false, message: `"${bad.join(", ")}" is not something to add: ${Object.keys(OPTIONAL).join(" or ")}.` }
  // Only what was asked for (and what it brings along): a base part the repo left out on purpose stays out.
  const want = BASE_ALL.filter((b) => parts.some((w) => OPTIONAL[w]!.includes(b)))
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
