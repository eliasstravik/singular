// singular owner new <name>: a new owner's Singular in one go, on Railway. One Singular per owner: its own repo, its
// own Railway project (Postgres, the vault and Singular, each box with a disk of its own), its skills, and the first
// sign-in link. It runs the code host's and Railway's own command-line tools (gh, railway), each signed in already.
// Keys are made here and handed over on standard input: none is printed, written to the repo or put on a command line.
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { brand } from "./brand.ts"
import { BASE_IMAGE } from "./deploy.ts"
import { CI_FILE, ciWorkflow, newRepo } from "./new.ts"

export type Ran = { code: number; out: string; err: string }
/** Runs one program with its arguments (never a shell line); input goes to its standard input. */
export type Run = (cmd: string, args: string[], o?: { cwd?: string; input?: string }) => Promise<Ran>

export type OwnerAnswers = {
  /** The repo's name, like acme: lower case letters, digits and dashes. */
  name: string
  title: string
  /** owner/name on GitHub for the new repo. */
  repo: string
  /** The Railway workspace the project goes in (its name or id). */
  workspace: string
  /** The owner's own skills repo, owner/name: made (private) when it is not there. */
  skills: string
  /** General skills repos every owner gets, owner/name[/folder][@ref]. */
  shared: string[]
  timeZone: string
  /** The backup passphrase: kept only in the vault. */
  passphrase: string
}

export type OwnerResult = {
  ok: boolean
  message: string
  address?: string
  mcp?: string
  repo?: string
  dir?: string
  project?: string
  ownerLink?: string
  skillSources?: string
  made: string[]
  undo: string[]
  next?: string[]
}

export const RAILWAY_SDK = "railway@^3.20.3"

/** The run a test never makes: real programs, their output kept. */
export const realRun: Run = (cmd, args, o = {}) =>
  new Promise((done) => {
    const child = spawn(cmd, args, { cwd: o.cwd, stdio: ["pipe", "pipe", "pipe"], // "_" is the program run, as a shell sets it: Railway's SDK runs it to check the CLI's version, and the one
    // inherited would be this command.
    env: { ...process.env, _: cmd, GIT_TERMINAL_PROMPT: "0" } })
    let out = ""
    let err = ""
    child.stdout.on("data", (d) => (out += d))
    child.stderr.on("data", (d) => (err += d))
    child.on("error", (e) => done({ code: 127, out, err: String(e.message) }))
    child.on("close", (code) => done({ code: code ?? 1, out, err }))
    child.stdin.end(o.input ?? "")
  })

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const SOURCE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*(@[A-Za-z0-9_./-]+)?$/

/** What is wrong with the answers, in one line each (none when they will do). */
export function checkAnswers(a: Partial<OwnerAnswers>): string[] {
  const bad: string[] = []
  if (!a.name || !/^[a-z][a-z0-9-]*$/.test(a.name)) bad.push("the name is lower case letters, digits and dashes, like acme")
  if (!a.repo || !REPO.test(a.repo)) bad.push("--repo is owner/name on GitHub")
  if (!a.workspace?.trim()) bad.push("--workspace names the Railway workspace")
  if (!a.skills || !REPO.test(a.skills)) bad.push("--skills is the owner's skills repo, owner/name")
  for (const s of a.shared ?? []) if (!SOURCE.test(s)) bad.push(`--shared-skills: "${s}" is not owner/name[/folder][@ref]`)
  if (!a.timeZone || !validZone(a.timeZone)) bad.push("--time-zone is an Area/City name, like Europe/Stockholm")
  if (!a.passphrase || a.passphrase.length < 12) bad.push("the backup passphrase is at least 12 characters")
  return bad
}

function validZone(z: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: z })
    return true
  } catch {
    return false
  }
}

// ---------- the files Railway needs, beside the ones singular new writes ----------

/** The box on Railway: the one standard box, plus Caddy in front (Railway's edge reaches it on $PORT) and Postgres 18's tools. */
export function railwayDockerfile(vendor = false): string {
  return `# syntax=docker/dockerfile:1
# ${brand.name}'s one box: the repo's packages and code as of the commit it was built from. Railway builds it from every
# push to main; the real one never builds or fetches code itself. It starts from ${brand.name}'s prebuilt base (Node, the
# plugin sandbox, the Postgres tools, npm's cache warmed with ${brand.name}), so a build mostly installs this lockfile and
# copies the code. The vault is the same image started with SINGULAR_ROLE=vault. Written by ${brand.command} owner new;
# on Railway, Caddy (.railway/Caddyfile) fronts the app and scripts/start-container.sh starts it as the node user.
FROM ${BASE_IMAGE}
# What Railway needs beyond the base: Caddy in front of the app, and the Postgres 18 tools, as Railway's Postgres is
# 18 and a backup needs a pg_dump at least as new.
RUN apt-get update && apt-get install -y --no-install-recommends caddy postgresql-client-18 \\
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app/repo
# The packages first: a change to the code alone reuses this layer.
COPY package.json package-lock.json ./
${vendor ? "COPY vendor ./vendor\n" : ""}# Every package comes from the public registry; the base's npm cache already holds ${brand.name}'s.
RUN npm ci --prefer-offline --ignore-scripts --omit=dev --no-audit --no-fund && npm cache clean --force
COPY . ./
ENV PATH=/app/repo/node_modules/.bin:$PATH NODE_ENV=production SINGULAR_DATA=/data
USER node
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=3 CMD node -e "const vault = process.env.SINGULAR_ROLE === 'vault'; const port = vault ? process.env.SINGULAR_VAULT_PORT || 4300 : process.env.SINGULAR_RAILWAY_EDGE ? process.env.PORT : process.env.SINGULAR_PORT || process.env.PORT || 3000; fetch('http://127.0.0.1:' + port + (vault ? '/_${brand.command}/status' : '/_${brand.command}/ready')).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "/app/repo/scripts/start-container.sh"]
CMD ["${brand.command}", "start"]
`
}

export const CADDYFILE = `{
	admin off
	auto_https off
}

# Railway's HTTP edge reaches this proxy on $PORT; ${brand.name} itself listens on loopback.
http://:{$PORT} {
	bind {$SINGULAR_EDGE_LISTEN}

	reverse_proxy 127.0.0.1:{$SINGULAR_PORT} {
		# Railway writes X-Real-IP at its HTTP edge. ${brand.name} reads the last X-Forwarded-For entry.
		header_up X-Forwarded-For {http.request.header.X-Real-IP}
		header_up X-Forwarded-Proto {http.request.header.X-Forwarded-Proto}
	}
}
`

export const START_SCRIPT = `#!/bin/bash
set -eu

# Railway mounts /data as root. Start the server and vault as the image's normal user.
if [ "$(id -u)" = 0 ] && [ "\${RAILWAY_VOLUME_MOUNT_PATH:-}" = /data ]; then
  case "\${SINGULAR_ROLE:-}" in
    vault) install -d -m 0700 -o node -g node "$SINGULAR_VAULT_KEYS" "$SINGULAR_VAULT_BACKUPS" ;;
    *) install -d -m 0700 -o node -g node "$SINGULAR_DATA" ;;
  esac
  exec setpriv --reuid=node --regid=node --init-groups "$0" "$@"
fi

if [ "\${SINGULAR_RAILWAY_EDGE:-}" = 1 ]; then
  export HOME="$SINGULAR_DATA"
  caddy run --config /app/repo/.railway/Caddyfile --adapter caddyfile &
  proxy=$!
  "$@" &
  app=$!
  stop() { kill -TERM "$app" "$proxy" 2>/dev/null || true; }
  trap stop INT TERM
  status=0
  wait -n "$app" "$proxy" || status=$?
  stop
  wait "$app" || true
  wait "$proxy" || true
  exit "$status"
fi

exec "$@"
`

/** Railway's description of the project, in the repo: Postgres, the vault and Singular, each from main's Dockerfile. */
export function railwayConfig(a: Pick<OwnerAnswers, "repo" | "title" | "timeZone">, skillSources: string): string {
  const js = (s: string) => JSON.stringify(s)
  return `import { defineRailway, github, postgres, preserve, project, service, volume } from "railway/iac"

// ${a.title}'s ${brand.name} on Railway: managed Postgres, the vault and the app, all from this repo's main branch and
// Dockerfile. Postgres and the vault stay on private networking; only the app gets a public address. Written by
// ${brand.command} owner new. The two keys (the vault's token and the backup passphrase) are set on the vault by hand,
// on standard input, and kept here as they are (preserve()): they are never in this repo.
export default defineRailway(() => {
  // Railway deploys every push to main at once: the app's start check (/_${brand.command}/ready) is the guard, and the
  // Checks workflow runs beside the deploy and only alerts.
  const source = github(${js(a.repo)}, { branch: "main", checkSuites: false })
  const build = { builder: "DOCKERFILE", dockerfilePath: "Dockerfile" } as const
  const database = postgres("postgres")
  const appData = volume("app-data")
  const vaultData = volume("vault-data")

  // The vault redeploys only when ${brand.name} or the box changes: restarting it beside every app deploy can leave the
  // app starting while the vault's private address is not yet reachable.
  const vault = service("vault", {
    source,
    build: { ...build, watchPatterns: ["Dockerfile", "package.json", "package-lock.json", "scripts/start-container.sh"] },
    deploy: { sleepApplication: false },
    healthcheck: "/_${brand.command}/status",
    healthcheckTimeout: 120,
    networking: { privateNetworkEndpoint: "vault" },
    volumeMounts: { "/data": vaultData },
    env: {
      PORT: "4300",
      RAILWAY_RUN_UID: "0",
      SINGULAR_ROLE: "vault",
      SINGULAR_VAULT_PORT: "4300",
      SINGULAR_VAULT_LISTEN: "::",
      SINGULAR_VAULT_KEYS: "/data/keys",
      SINGULAR_VAULT_BACKUPS: "/data/backups",
      SINGULAR_VAULT_TOKEN: preserve(),
      SINGULAR_BACKUP_PASSPHRASE: preserve(),
    },
  })

  const app = service("singular", {
    source,
    build,
    deploy: { sleepApplication: false },
    healthcheck: "/_${brand.command}/ready",
    healthcheckTimeout: 120,
    volumeMounts: { "/data": appData },
    env: {
      PORT: "3000",
      RAILWAY_RUN_UID: "0",
      DATABASE_URL: database.env.DATABASE_URL,
      // Railway's generated address; change it here when a domain of your own is added.
      SINGULAR_ADDRESS: "https://\${{RAILWAY_PUBLIC_DOMAIN}}",
      SINGULAR_RAILWAY_EDGE: "1",
      SINGULAR_EDGE_LISTEN: "::",
      SINGULAR_PORT: "3001",
      SINGULAR_LISTEN: "127.0.0.1",
      SINGULAR_DATA: "/data/app",
      SINGULAR_VAULT: "http://vault.railway.internal:4300",
      SINGULAR_VAULT_TOKEN: vault.env.SINGULAR_VAULT_TOKEN,
      SINGULAR_BACKUPS: "/data/backups",
      SINGULAR_TRUST_PROXY: "1",
      SINGULAR_TIME_ZONE: ${js(a.timeZone)},
      SINGULAR_RUNS_ON: "Railway",
      // The skill repos it starts with, each added once (removing one in the app keeps it removed).
      SINGULAR_SKILL_SOURCES: ${js(skillSources)},
    },
  })

  // Daily, weekly and monthly Railway backups of both disks. The SDK's volume() mount has no field for them yet, so
  // they are set on the attachments it makes; without this an apply would turn the schedules off.
  for (const [node, name] of [[vault, "vault-data"], [app, "app-data"]] as const) {
    const attachment = node.volumeAttachments?.[name]
    if (!attachment) throw new Error(\`\${name} is not attached\`)
    attachment.backupSchedules = ["DAILY", "WEEKLY", "MONTHLY"]
  }

  return project(${js(a.title)}, { resources: [database, appData, vaultData, vault, app] })
})
`
}

/** The checks on Railway: singular check on every pull request and push; Railway builds the box itself, so no image job. */
export function railwayChecks(): string {
  const base = ciWorkflow()
  const body = base.slice(base.indexOf("name: Checks"), base.indexOf("\n  image:") + 1).replace("  packages: write\n", "")
  return `# Every pull request and every push to main: ${brand.command} check (each plugin's manifest against its code, its own
# checks, and no migration changed that may have run already). Railway builds the box from main's Dockerfile at once,
# with the app's start check (/_${brand.command}/ready) as the guard: these checks run beside the deploy and only alert.
# Written by ${brand.command} owner new.
${body}`
}

/** Every file the Railway shape adds to or changes in a repo singular new made. */
export function railwayFiles(a: Pick<OwnerAnswers, "repo" | "title" | "timeZone">, skillSources: string, vendor = false): Record<string, string> {
  return {
    Dockerfile: railwayDockerfile(vendor),
    ".railway/Caddyfile": CADDYFILE,
    ".railway/railway.ts": railwayConfig(a, skillSources),
    "scripts/start-container.sh": START_SCRIPT,
    [CI_FILE]: railwayChecks(),
  }
}

/** SINGULAR_SKILL_SOURCES: the general repos, then the owner's own (read with their GitHub account when private). */
export function skillSourcesSetting(shared: string[], own: string, ownPrivate: boolean): string {
  return [...shared, `${own}${ownPrivate ? "#github" : ""}`].join(",")
}

// ---------- the steps ----------

const lastJson = (text: string): any => {
  const lines = text.trim().split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    const from = lines.slice(i).join("\n")
    if (!/^[[{]/.test(lines[i]!.trim())) continue
    try {
      return JSON.parse(from)
    } catch {}
  }
  return undefined
}

const short = (r: Ran) => (r.err || r.out).trim().split("\n").filter(Boolean).slice(-3).join(" ") || `exit ${r.code}`

/** Ask the code host's tool for the signed-in account; undefined when it is missing or signed out. */
export async function githubLogin(run: Run): Promise<string | undefined> {
  const r = await run("gh", ["api", "user", "--jq", ".login"])
  return r.code === 0 && r.out.trim() ? r.out.trim() : undefined
}

export async function railwaySignedIn(run: Run): Promise<boolean> {
  return (await run("railway", ["whoami"])).code === 0
}

export type Steps = {
  run?: Run
  /** True once the address answers ready; polls by default. */
  waitReady?: (address: string) => Promise<boolean>
  say?: (line: string) => void
}

/** Polls <address>/_singular/ready until it answers (Railway builds the box first: a few minutes), up to 20 minutes. */
export async function pollReady(address: string, { every = 15_000, within = 20 * 60_000 } = {}): Promise<boolean> {
  const end = Date.now() + within
  while (Date.now() < end) {
    try {
      const r = await fetch(`${address}/_${brand.command}/ready`, { signal: AbortSignal.timeout(10_000) })
      if (r.ok) return true
    } catch {}
    await new Promise((ok) => setTimeout(ok, every))
  }
  return false
}

export async function ownerNew(a: OwnerAnswers, o: Steps & { cwd: string; dryRun?: boolean; install?: boolean }): Promise<OwnerResult> {
  const run = o.run ?? realRun
  const say = o.say ?? (() => {})
  const made: string[] = []
  const undo: string[] = []
  const dir = path.resolve(o.cwd, a.name)
  const fail = (message: string): OwnerResult => ({
    ok: false,
    message: made.length ? `${message} Made so far: ${made.join("; ")}. To take it away: ${undo.join(" · ")}` : message,
    made,
    undo,
  })
  const bad = checkAnswers(a)
  if (bad.length) return fail(`Not yet: ${bad.join("; ")}.`)
  if (fs.existsSync(dir) && fs.readdirSync(dir).some((f) => !f.startsWith("."))) return fail(`${a.name}/ is there already and not empty. Pick another name, or run it from another folder.`)

  // Both tools signed in, and nothing of that name there already: checked before anything is made.
  const login = await githubLogin(run)
  if (!login) return fail("The GitHub command (gh) is not signed in here: run gh auth login, then again.")
  if (!(await railwaySignedIn(run))) return fail("Railway's command (railway) is not signed in here: run railway login, then again.")
  if ((await run("gh", ["api", `repos/${a.repo}`, "--jq", ".full_name"])).code === 0) return fail(`${a.repo} is on GitHub already. Pick another --repo, or delete that one first.`)
  const skillsThere = await run("gh", ["api", `repos/${a.skills}`, "--jq", ".private"])
  const skillsNew = skillsThere.code !== 0
  for (const s of a.shared) {
    const repo = s.split("@")[0]!.split("/").slice(0, 2).join("/")
    if ((await run("gh", ["api", `repos/${repo}`, "--jq", ".full_name"])).code !== 0) return fail(`${repo} (a general skills repo) cannot be read on GitHub. Check its name.`)
  }
  const ownPrivate = skillsNew || skillsThere.out.trim() !== "false"
  const sources = skillSourcesSetting(a.shared, a.skills, ownPrivate)

  const plan = [
    `a repo ${a.name}/ from the template (with Skills), pushed to ${a.repo} (private)`,
    skillsNew ? `the owner's skills repo ${a.skills} (private, new)` : `the owner's skills repo ${a.skills} (there already${ownPrivate ? ", private" : ""})`,
    `a Railway project "${a.title}" in ${a.workspace}: Postgres, the vault and ${brand.name}, each with its own disk`,
    `skill sources: ${sources}`,
    "the first sign-in link for the owner",
  ]
  if (o.dryRun) return { ok: true, message: `Would make: ${plan.join("; ")}.`, made, undo, skillSources: sources }

  // 1. The repo, from the template, with the Railway shape, on GitHub.
  say(`Making ${a.name}/ from the template…`)
  const fresh = newRepo(a.name, { cwd: o.cwd, title: a.title, with: ["skills"], ...(o.install === false ? { install: false } : {}) })
  if (!fresh.ok) return fail(fresh.message)
  made.push(`the folder ${a.name}/`)
  undo.push(`rm -rf ${a.name}`)
  for (const [f, text] of Object.entries(railwayFiles(a, sources, fs.existsSync(path.join(dir, "vendor"))))) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), text, f.endsWith(".sh") ? { mode: 0o755 } : undefined)
  }
  // Railway's tool reads .railway/railway.ts with its SDK.
  const sdk = await run("npm", ["install", "--save-dev", "--ignore-scripts", "--no-audit", "--no-fund", RAILWAY_SDK], { cwd: dir })
  if (sdk.code !== 0) return fail(`npm could not add Railway's SDK: ${short(sdk)}`)
  for (const step of [
    ["add", "-A"],
    ["commit", "-q", "-m", `Run ${a.title}'s ${brand.name} on Railway`],
  ]) {
    const g = await run("git", step, { cwd: dir })
    if (g.code !== 0) return fail(`git ${step[0]} did not work: ${short(g)}`)
  }
  say(`Pushing it to ${a.repo}…`)
  const pushed = await run("gh", ["repo", "create", a.repo, "--private", "--source", ".", "--remote", "origin", "--push", "--description", `${a.title}'s ${brand.name}`], { cwd: dir })
  if (pushed.code !== 0) return fail(`GitHub did not take the repo: ${short(pushed)}`)
  made.push(`the repo ${a.repo}`)
  undo.push(`gh repo delete ${a.repo} --yes`)

  // 2. The owner's skills repo, when it is not there yet: private, with a first note on how a skill is written.
  if (skillsNew) {
    say(`Making the skills repo ${a.skills}…`)
    const s = await run("gh", ["repo", "create", a.skills, "--private", "--add-readme", "--description", `${a.title}'s own skills for agents: one folder per skill, each with a SKILL.md`])
    if (s.code !== 0) return fail(`GitHub did not make ${a.skills}: ${short(s)}`)
    made.push(`the skills repo ${a.skills}`)
    undo.push(`gh repo delete ${a.skills} --yes`)
  }

  // 3. The Railway project, from .railway/railway.ts. Making it links the folder to it: every railway step after runs there
  // (its --project would also want --environment).
  say(`Making the Railway project "${a.title}"…`)
  const init = await run("railway", ["init", "--name", a.title, "--workspace", a.workspace, "--json"], { cwd: dir })
  const project = lastJson(init.out)
  const projectId: string | undefined = project?.id ?? project?.projectId
  if (init.code !== 0 || !projectId) return fail(`Railway did not make the project: ${short(init)}`)
  made.push(`the Railway project "${a.title}" (${projectId})`)
  undo.unshift(`railway delete --project ${projectId} --yes`)
  const apply = await run("railway", ["config", "apply", "--yes"], { cwd: dir })
  if (apply.code !== 0) return fail(`Railway did not set the project up: ${short(apply)}`)

  // 4. The two keys, on standard input: the vault's token (made here, never shown) and the backup passphrase.
  const token = crypto.randomBytes(32).toString("base64url")
  for (const [key, value] of [
    ["SINGULAR_VAULT_TOKEN", token],
    ["SINGULAR_BACKUP_PASSPHRASE", a.passphrase],
  ] as const) {
    const set = await run("railway", ["variable", "set", key, "--stdin", "--service", "vault", "--skip-deploys"], { cwd: dir, input: value })
    // Only its error is read: what it prints on success may hold the value.
    if (set.code !== 0) return fail(`Railway did not take ${key}: ${(set.err || "").trim().split("\n").pop() || `exit ${set.code}`}`)
  }

  // 5. Its public address, then both boxes built and started.
  const domain = await run("railway", ["domain", "--service", "singular", "--port", "3000", "--json"], { cwd: dir })
  const host = /([a-z0-9-]+(?:\.[a-z0-9-]+)*\.up\.railway\.app)/.exec(domain.out)?.[1]
  if (domain.code !== 0 || !host) return fail(`Railway gave no address: ${short(domain)}`)
  const address = `https://${host}`
  // Started again from main with the keys and the address in place (what the apply started had neither).
  for (const service of ["vault", "singular"]) {
    const up = await run("railway", ["redeploy", "--from-source", "--service", service, "--yes", "--json"], { cwd: dir })
    if (up.code !== 0) return fail(`Railway did not start ${service}: ${short(up)}`)
  }
  say(`Waiting for ${address} to answer (Railway builds the box first: a few minutes)…`)
  if (!(await (o.waitReady ?? pollReady)(address))) return fail(`${address} did not answer within 20 minutes. Railway's build log says why: railway logs --build --service singular.`)

  // 6. The first sign-in link, asked of the running box through Railway's own way in.
  const link = await run("railway", ["ssh", "--service", "singular", "--", "sh", "-c", `cd /app/repo && ${brand.command} owner-link --json`], { cwd: dir })
  const got = lastJson(link.out)
  if (link.code !== 0 || !got?.link) return fail(`${address} runs, but it gave no owner link: ${short(link)}. Ask again: railway ssh --service singular -- ${brand.command} owner-link`)
  return {
    ok: true,
    message: `${a.title}'s ${brand.name} runs at ${address}.`,
    address,
    mcp: `${address}/mcp`,
    repo: a.repo,
    dir,
    project: projectId,
    ownerLink: got.link,
    skillSources: sources,
    made,
    undo,
    next: [
      `The owner opens the sign-in link within 30 minutes (it works once) and sets their password and code app.`,
      ...(ownPrivate ? [`Then Settings, Accounts: add a GitHub account that may read ${a.skills}, so its skills come in (they are read every hour).`] : []),
      `Agents connect to ${address}/mcp; a pass for an exe.dev VM: ${brand.command} key vm <vm>, run in ${a.name}/.`,
    ],
  }
}
