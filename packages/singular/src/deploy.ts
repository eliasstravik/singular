// singular deploy: makes the real one. Asks where (this machine, or another machine over SSH), who can reach it
// (private: the machine's private address; public: a domain that gets a certificate by itself), the backup folder, the
// backup passphrase and the time zone. On a machine: installs the container runtime if missing, writes the compose file
// (Singular, the vault, Postgres unless the small shape, a small web proxy), takes the first image, starts them (they
// start again after a reboot), sets up the updater, and prints the address and a one-time owner link. Dev data never
// moves. A merge to main is the deploy from then on: CI builds the image, the updater pulls it and switches.
//
// What goes where: the Dockerfile and its workflow go in the repo, like code. Everything about one machine (the compose
// file, ports, passwords, the vault's key folder, the data) goes in the Singular's home on that machine, never in the
// repo: ~/.local/share/singular/<name>/. The machine holds no copy of the repo.
import { execFile, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { promisify } from "node:util"
import { brand } from "./brand.ts"
import { readConfig } from "./config.ts"
import { version } from "./new.ts"
import { alertHost } from "./alert.ts"
import { BASE_ALLOW } from "./vault.ts"

const exec = promisify(execFile)

export class DeployError extends Error {}

export type Where = { kind: "this" } | { kind: "ssh"; target: string }
/**
 * private: listens on the machine's private address and port; `https` is the address people use when something in
 * front gives it https (the private network's own, like tailscale serve), and every link it hands out uses it.
 */
export type Reach = { kind: "private"; address: string; port: number; https?: string } | { kind: "public"; domain: string }

/**
 * image: where CI pushes the box (its :main tag is followed), like ghcr.io/acme/acme; from the repo's GitHub address
 * when left out. database: Postgres in its own box, or the small shape's embedded one.
 */
export type DeployAnswers = { where: Where; reach: Reach; backups: string; timeZone: string; passphrase: string; image?: string; database?: Database; copies?: number }

/** Where the command finds a deployed real one later (backup, restore, owner-link, safe): .singular/deployed.json. */
export type Deployed = { where: Where; project: string; home: string; address: string; at: string; image?: string }

const deployedFile = (root: string) => path.join(root, brand.dir, "deployed.json")

export function readDeployed(root: string): Deployed | undefined {
  try {
    return JSON.parse(fs.readFileSync(deployedFile(root), "utf8"))
  } catch {
    return undefined
  }
}

/** The project's name on the machine: singular-<repo folder's name>. */
export function projectOf(root: string) {
  const slug =
    path
      .basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "app"
  return `${brand.command}-${slug}`
}

// ---------- the files ----------

/**
 * The one box Singular runs in, anywhere: Node, the Postgres tools for backups, the repo's packages and the repo's code,
 * as of the commit it was built from. The same image runs on a machine you own and on any host, with settings only; the
 * vault is the same image started with SINGULAR_ROLE=vault. It never fetches or builds code once it runs: a merge to
 * main builds the next image (the CI workflow), and the machine's updater or the host switches to it.
 */
/** The box's seccomp profile: Docker's default, plus the calls bubblewrap needs to make a plugin's namespaces. */
export const SECCOMP = fs.readFileSync(new URL("./seccomp.json", import.meta.url), "utf8")

// An older repo or a lock with private packages keeps the credential-capable build.
function bundledInstall(root: string): boolean {
  const file = path.join(root, "package-lock.json")
  if (!fs.existsSync(file)) return false
  const packages = JSON.parse(fs.readFileSync(file, "utf8")).packages
  if (!packages?.[""]?.dependencies?.[brand.package]?.startsWith("file:vendor/")) return false
  return Object.entries(packages).every(([name, entry]) => {
    const pkg = entry as { resolved?: string; inBundle?: boolean }
    return !name || pkg.inBundle || /^(file:|https:\/\/registry\.npmjs\.org\/)/.test(pkg.resolved ?? "")
  })
}

/**
 * The prebuilt base every box starts from: Node 24, tini, curl, git, util-linux, bubblewrap (the plugin sandbox), the
 * Postgres tools for backups, a /data folder, and npm's cache warmed with Singular and its dependencies. Singular's own
 * workflow (.github/workflows/base-image.yml) builds it from docker/base/Dockerfile on every merge to main and pushes
 * it to GHCR as :0.1 (the line every app follows), :main and :<commit>. An app's box then only installs its own
 * lockfile (from that cache) and copies its code: about a minute.
 */
export const BASE_IMAGE = "ghcr.io/eliasstravik/singular-base:0.1"

export function dockerfile(root?: string, bundled = root ? bundledInstall(root) : false, vendor = root ? fs.existsSync(path.join(root, "vendor")) : false): string {
  return `# syntax=docker/dockerfile:1
# ${brand.name}'s one box: the repo's packages and code as of the commit it was built from. CI builds it from every
# merge to main (or the host builds it from main); the real one never builds or fetches code itself. It starts from
# ${brand.name}'s prebuilt base (Node, the plugin sandbox, the Postgres tools, npm's cache warmed with ${brand.name}), so
# a build only installs this lockfile and copies the code. A plugin that needs more of the system (Chrome, FFmpeg):
# add "RUN apt-get update && apt-get install -y --no-install-recommends chromium ffmpeg" under FROM.
# The vault is the same image started with SINGULAR_ROLE=vault. Written by ${brand.command}.
FROM ${BASE_IMAGE}
WORKDIR /app/repo
# The packages first: a change to the code alone reuses this layer.
COPY package.json package-lock.json* .npmrc* ./
${vendor ? "COPY vendor ./vendor\n" : ""}# ${bundled ? "Every package comes from the public registry or the repo itself." : "Private packages use a build secret for the registry token."}
RUN${bundled ? "" : " --mount=type=secret,id=npm,env=NODE_AUTH_TOKEN"} \\
    if [ -f package-lock.json ]; then npm ci --prefer-offline --ignore-scripts --omit=dev --no-audit --no-fund; else npm install --prefer-offline --ignore-scripts --omit=dev --no-audit --no-fund; fi
COPY . ./
ENV PATH=/app/repo/node_modules/.bin:$PATH NODE_ENV=production SINGULAR_DATA=/data
USER node
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.SINGULAR_PORT||process.env.PORT||3000)+'/_${brand.command}/ready').then(r => process.exit(r.ok || process.env.SINGULAR_ROLE === 'vault' ? 0 : 1), () => process.exit(process.env.SINGULAR_ROLE === 'vault' ? 0 : 1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["${brand.command}", "start"]
`
}

export { CI_FILE, ciWorkflow } from "./new.ts"

export const DOCKERIGNORE = `node_modules\n${brand.dir}\n.git\n.env\n.env.*\n`

/** Where the database is: Postgres in its own box (the default), or the embedded one in the data folder (one person's own, small). */
export type Database = "postgres" | "embedded"

/**
 * The compose file, kept in the Singular's home on the machine (never in the repo): the image (SINGULAR_IMAGE, the one
 * the updater switched to last), the vault, Postgres unless the small shape, and a small web proxy. Values that
 * differ per machine come from the .env file beside it.
 */
export function composeFile(database: Database = "postgres"): string {
  const c = brand.command
  const pg = database === "postgres"
  return `# The real one: ${pg ? "four boxes" : "three boxes (the small shape: the embedded database in the data folder)"} that travel together. Written by ${c} deploy into this
# Singular's home on the machine; what differs per machine (ports, passwords, folders) is in the .env file beside it.
# Only the web proxy listens outside the machine. ${pg ? "Postgres and the vault are" : "The vault is"} reachable only from Singular's box, and
# Singular's box has no way out to the internet but through the vault. The box runs the image it was built as.
name: \${SINGULAR_PROJECT}
services:
  ${c}:
    image: \${SINGULAR_IMAGE}
    restart: unless-stopped
    # Copies side by side on one Postgres (deploy --copies): jobs run once across them, the proxy spreads requests.
    scale: \${SINGULAR_COPIES:-1}
    user: "\${SINGULAR_UID}:\${SINGULAR_GID}"
    # A stop lets the requests under way finish (up to 20 seconds) before it is cut.
    stop_grace_period: 30s
    # A tight box: no rights at all, none to gain, the image read-only (data only in /data), a memory limit and logs
    # that never fill the disk. The seccomp profile is Docker's own plus what the plugin sandbox (bubblewrap) needs to
    # make its namespaces; systempaths lets it mount a /proc of its own.
    cap_drop: [ALL]
    security_opt:
      - no-new-privileges:true
      - seccomp=\${SINGULAR_HOME}/seccomp.json
      - systempaths=unconfined
    read_only: true
    tmpfs: [/tmp]
    mem_limit: \${SINGULAR_MEMORY:-2g}
    logging: &logs
      driver: json-file
      options: { max-size: 10m, max-file: "3" }
    environment:
      SINGULAR_DATA: /data
      SINGULAR_LISTEN: 0.0.0.0
      SINGULAR_ADDRESS: \${SINGULAR_ADDRESS}
      SINGULAR_PROJECT: \${SINGULAR_PROJECT}
      SINGULAR_RUNS_ON: \${SINGULAR_RUNS_ON}
      SINGULAR_BACKUPS: \${SINGULAR_BACKUPS}
      SINGULAR_TIME_ZONE: \${SINGULAR_TIME_ZONE}
      SINGULAR_TRUST_PROXY: "1"
      SINGULAR_SAFE: \${SINGULAR_SAFE:-}
      SINGULAR_CANDIDATE: \${SINGULAR_CANDIDATE:-}
      SINGULAR_DEFER_MIGRATIONS: \${SINGULAR_DEFER_MIGRATIONS:-}
      SINGULAR_ALERT_URL: \${SINGULAR_ALERT_URL:-}
      NODE_AUTH_TOKEN: \${NODE_AUTH_TOKEN:-}
      SINGULAR_FILES_S3: \${SINGULAR_FILES_S3:-}
      SINGULAR_FILES_S3_KEY_ID: \${SINGULAR_FILES_S3_KEY_ID:-}
      SINGULAR_FILES_S3_SECRET: \${SINGULAR_FILES_S3_SECRET:-}
      SINGULAR_DB_POOL: \${SINGULAR_DB_POOL:-}
${pg ? `      DATABASE_URL: postgres://singular:\${POSTGRES_PASSWORD}@postgres:5432/singular
` : ""}      SINGULAR_VAULT: http://vault:4300
      SINGULAR_VAULT_TOKEN: \${SINGULAR_VAULT_TOKEN}
      HTTPS_PROXY: http://singular:\${SINGULAR_VAULT_TOKEN}@vault:4300
      HTTP_PROXY: http://singular:\${SINGULAR_VAULT_TOKEN}@vault:4300
      NO_PROXY: vault,postgres,localhost,127.0.0.1
      NODE_USE_ENV_PROXY: "1"
      HOME: /data/home
    volumes:
      - \${SINGULAR_HOME}/data:/data
    networks: [inside]
    depends_on:
${pg ? `      postgres:
        condition: service_healthy
` : ""}      vault:
        condition: service_started
  vault:
    image: \${SINGULAR_IMAGE}
    restart: unless-stopped
    user: "\${SINGULAR_UID}:\${SINGULAR_GID}"
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    read_only: true
    tmpfs: [/tmp]
    # Unlocking a backup stretches its passphrase with scrypt, which needs a few hundred MB on its own.
    mem_limit: 1g
    logging: *logs
    environment:
      SINGULAR_ROLE: vault
      SINGULAR_VAULT_KEYS: /keys
      SINGULAR_VAULT_BACKUPS: /backups
      SINGULAR_VAULT_TOKEN: \${SINGULAR_VAULT_TOKEN}
      SINGULAR_VAULT_ALLOW: \${SINGULAR_VAULT_ALLOW}
      SINGULAR_BACKUP_S3: \${SINGULAR_BACKUP_S3:-}
      SINGULAR_BACKUP_S3_KEY_ID: \${SINGULAR_BACKUP_S3_KEY_ID:-}
      SINGULAR_BACKUP_S3_SECRET: \${SINGULAR_BACKUP_S3_SECRET:-}
    volumes:
      - \${SINGULAR_HOME}/vault:/keys
      - \${SINGULAR_BACKUPS}:/backups
    networks: [inside, outside]
${pg ? `  postgres:
    image: postgres:17-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: singular
      POSTGRES_DB: singular
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
    security_opt: [no-new-privileges:true]
    logging: *logs
    volumes:
      - db:/var/lib/postgresql/data
    networks: [inside]
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "singular"]
      interval: 5s
      timeout: 5s
      retries: 20
` : ""}  proxy:
    image: caddy:2-alpine
    restart: unless-stopped
    user: "\${SINGULAR_UID}:\${SINGULAR_GID}"
    sysctls:
      net.ipv4.ip_unprivileged_port_start: "0"
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    read_only: true
    logging: *logs
    volumes:
      - \${SINGULAR_HOME}/Caddyfile:/etc/caddy/Caddyfile:ro
      - \${SINGULAR_HOME}/proxy/data:/data
      - \${SINGULAR_HOME}/proxy/config:/config
    networks: [inside, outside]
    depends_on: [${c}]
networks:
  inside:
    internal: true
  outside: {}
${pg ? "volumes:\n  db: {}\n" : ""}`
}

/** The web proxy's settings: plain on the private address, or the domain with a certificate it gets by itself. */
export function caddyfile(reach: Reach): string {
  // A sign-in link's pages go straight to the vault, so what a person types there never passes through Singular.
  // Answers go out compressed (zstd, else gzip); the web app's named files are cached for a year by Singular itself.
  const block = `\tencode zstd gzip\n\thandle /_vault/* {\n\t\treverse_proxy vault:4300\n\t}\n\thandle {\n\t\t@inside path /_${brand.command}/call* /_${brand.command}/mcp* /_${brand.command}/status /_${brand.command}/ready\n\t\trespond @inside 404\n\t\treverse_proxy {\n\t\t\tdynamic a ${brand.command} 3000 {\n\t\t\t\trefresh 5s\n\t\t\t}\n\t\t\tlb_policy round_robin\n\t\t\tlb_try_duration 10s\n\t\t\thealth_uri /_${brand.command}/ready\n\t\t}\n\t}\n`
  if (reach.kind === "public") return `{\n\tadmin off\n}\n\n${reach.domain} {\n${block}}\n`
  return `{\n\tadmin off\n\tauto_https off\n}\n\n:80 {\n${block}}\n`
}

/** The ports, per machine: only the web proxy's. */
export function machineFile(reach: Reach): string {
  const ports = reach.kind === "public" ? [`"80:80"`, `"443:443"`] : [`"${reach.address}:${reach.port}:80"`]
  return `# This machine's own part of the compose file: where the web proxy listens. Written by ${brand.command} deploy.\nservices:\n  proxy:\n    ports: [${ports.join(", ")}]\n`
}

export function addressOf(reach: Reach) {
  if (reach.kind === "private" && reach.https) return reach.https.replace(/\/+$/, "")
  return reach.kind === "public" ? `https://${reach.domain}` : `http://${reach.address}${reach.port === 80 ? "" : `:${reach.port}`}`
}

/** The address and port each Singular on a machine listens on, from its machine.yaml: "127.0.0.1:4102". */
export function heldBy(machineYamls: { project: string; text: string }[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of machineYamls) for (const p of m.text.matchAll(/"(?:([0-9.]+):)?(\d+):\d+"/g)) out.set(`${p[1] ?? "0.0.0.0"}:${p[2]}`, m.project)
  return out
}

/** Whether another Singular on the machine already listens where this one would: its name, or undefined. */
export function portTaken(held: Map<string, string>, reach: Reach, project: string): string | undefined {
  const want = reach.kind === "public" ? ["0.0.0.0:80", "0.0.0.0:443"] : [`${reach.address}:${reach.port}`]
  for (const w of want) {
    const [, port] = w.split(":")
    for (const [at, who] of held) {
      if (who === project) continue
      const [addr, p] = at.split(":")
      if (p === port && (addr === "0.0.0.0" || w.startsWith("0.0.0.0") || at === w)) return `${who} (${at})`
    }
  }
  return undefined
}

/**
 * The updater: run every minute by the machine's own service manager. It alone switches boxes, and it never builds:
 * it pulls the image CI made from main, takes a backup, runs the migrations, starts the new box beside the old one,
 * checks that it answers, and only then switches. The one before stays on the machine for roll back.
 */
export function updaterScript(): string {
  const c = brand.command
  return `#!/bin/sh
# ${brand.name}'s updater for one Singular. The machine runs it every minute. It never builds and never reads the repo:
# it pulls the image CI made from main (SINGULAR_IMAGE_FROM, its :main tag), and when that is new it takes a backup,
# runs the migrations, starts the new box beside the old one, checks that it answers, and only then switches. A
# version that does not start, or does not answer, is never switched to; the one before is kept for roll back.
# It also does "Delete this Singular" when the owner asks for it on the screen. Written by ${c} deploy.
set -u
H="$(cd "$(dirname "$0")" && pwd)"
. "$H/updater.env"
C="$H/data/control"
dc() { docker compose -p "$PROJECT" --env-file "$H/.env" -f "$H/compose.yaml" -f "$H/machine.yaml" "$@"; }
say() { printf '%s %s\\n' "$(date -u +%FT%TZ)" "$*" >> "$H/updater.log"; }
setting() { sed -n "s/^$1=//p" "$H/.env"; }
put() { sed -i.bak "s|^$1=.*|$1=$2|" "$H/.env" && rm -f "$H/.env.bak"; }
result() { mkdir -p "$C"; printf '{"kind":"update","ok":%s,"image":"%s","why":"%s"}\\n' "$1" "$2" "$3" > "$C/result-$(date +%s).json"; }
answers() { i=0; while [ $i -lt "$2" ]; do [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = "true" ] || { [ $i -gt 2 ] && return 1; }; if docker exec "$1" node -e "fetch('http://127.0.0.1:3000/_${c}/ready').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))" >/dev/null 2>&1; then return 0; fi; i=$((i + 1)); sleep 2; done; return 1; }
if [ -f "$C/delete.json" ]; then
  say "deleting: asked for on the screen"
  dc down -v --remove-orphans >> "$H/updater.log" 2>&1
  docker images -q "$PROJECT" | sort -u | xargs -r docker rmi -f >> "$H/updater.log" 2>&1
  [ -n "\${UNINSTALL:-}" ] && sh -c "$UNINSTALL" >> "$H/updater.log" 2>&1
  rm -rf "$H"
  exit 0
fi
from=$(setting SINGULAR_IMAGE_FROM)
[ -n "$from" ] || exit 0
# One run at a time.
exec 9>"$H/updater.lock"
flock -n 9 2>/dev/null || { command -v flock >/dev/null && exit 0; }
docker pull -q "$from:main" >/dev/null 2>&1 || exit 0
new=$(docker image inspect -f '{{.Id}}' "$from:main" 2>/dev/null) || exit 0
old=$(setting SINGULAR_IMAGE)
[ "$(docker image inspect -f '{{.Id}}' "$old" 2>/dev/null)" = "$new" ] && exit 0
grep -qx "$new" "$H/refused" 2>/dev/null && exit 0
# Rolled back by hand (singular rollback): the image it left is not taken again until singular rollback --resume.
grep -qx "$new" "$H/held" 2>/dev/null && exit 0
tag="$PROJECT:$(printf '%s' "$new" | sed 's/^sha256://' | cut -c1-12)"
docker tag "$new" "$tag"
say "a new image on main: $tag"
refuse() { say "refused $tag: $1"; echo "$new" >> "$H/refused"; result false "$tag" "$1"; docker rm -f "$PROJECT-candidate" >/dev/null 2>&1; docker rmi "$tag" >/dev/null 2>&1; exit 0; }
if ! dc exec -T ${c} ${c} backup --before-update --json >> "$H/updater.log" 2>&1; then
  n=$(( $(cat "$H/backup-tries" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$H/backup-tries"
  docker rmi "$tag" >/dev/null 2>&1
  # Three tries, then it stops and the owners hear why: an update never goes ahead without its backup.
  [ "$n" -ge 3 ] && { rm -f "$H/backup-tries"; echo "$new" >> "$H/refused"; say "refused $tag: the backup before it failed three times"; result false "$tag" "The backup before the update failed three times, so the update did not go ahead."; exit 0; }
  say "the backup before the update failed ($n of 3): nothing changed, trying again in a minute"
  exit 0
fi
rm -f "$H/backup-tries"
# Only the migrations that add run now (a file marked "-- second step", and every one after it, waits): the old box
# keeps running on them while the new one is tried. What removes runs only once the new one has taken over.
SINGULAR_IMAGE="$tag" SINGULAR_CANDIDATE=1 dc run --rm --no-deps -T ${c} ${c} migrate >> "$H/updater.log" 2>&1 || refuse "Its migrations did not run."
docker rm -f "$PROJECT-candidate" >/dev/null 2>&1
if ! SINGULAR_IMAGE="$tag" SINGULAR_CANDIDATE=1 dc run -d --no-deps --name "$PROJECT-candidate" ${c} >> "$H/updater.log" 2>&1 || ! answers "$PROJECT-candidate" "\${CANDIDATE_TRIES:-45}"; then
  docker logs --tail 20 "$PROJECT-candidate" >> "$H/updater.log" 2>&1
  refuse "The new version did not start."
fi
docker rm -f "$PROJECT-candidate" >/dev/null 2>&1
put SINGULAR_IMAGE "$tag"
if ! SINGULAR_DEFER_MIGRATIONS=1 dc up -d ${c} vault >> "$H/updater.log" 2>&1 || ! answers "$PROJECT-${c}-1" 45; then
  put SINGULAR_IMAGE "$old"
  dc up -d ${c} vault >> "$H/updater.log" 2>&1
  refuse "The new version started beside the old one but not on its own; the old one runs again."
fi
# Both health gates have passed. Watch it for its first minutes before anything that removes runs: a version that
# crashes (its box restarts) or stops answering three times in a row goes back to the old one, and Activity says why.
box="$PROJECT-${c}-1"
r0=$(docker inspect -f '{{.RestartCount}}' "$box" 2>/dev/null || echo 0)
t=0; misses=0; crashed=""
while [ $t -lt "\${WATCH_SECONDS:-180}" ]; do
  sleep "\${WATCH_EVERY:-10}"; t=$((t + \${WATCH_EVERY:-10}))
  r=$(docker inspect -f '{{.RestartCount}}' "$box" 2>/dev/null || echo 999)
  [ "$r" -gt "$r0" ] && { crashed="it stopped and was restarted"; break; }
  if answers "$box" 1; then misses=0; else misses=$((misses + 1)); fi
  [ $misses -ge 3 ] && { crashed="it stopped answering"; break; }
done
if [ -n "$crashed" ]; then
  docker logs --tail 40 "$box" >> "$H/updater.log" 2>&1
  put SINGULAR_IMAGE "$old"
  dc up -d ${c} vault >> "$H/updater.log" 2>&1
  refuse "The new version crashed in its first minutes ($crashed); the old one runs again. The updater log has its last lines."
fi
# Only an accepted update can change existing data.
put SINGULAR_IMAGE_BEFORE "$old"
say "switched to $tag"
if ! dc exec -T ${c} ${c} migrate --second-step >> "$H/updater.log" 2>&1; then
  say "switched to $tag; its second-step migrations need attention"
  result true "$tag" "The new version is running. Its second-step migrations did not finish. Check the updater log."
  exit 0
fi
# Keep this one and the one before (for roll back); older ones go.
docker images --format '{{.Repository}}:{{.Tag}}' "$PROJECT" | grep -vx -e "$tag" -e "$old" | xargs -r docker rmi >/dev/null 2>&1
result true "$tag" ""
`
}

// ---------- running commands where it is deployed ----------

/** Run shell on this machine or on another one over SSH. */
export type Runner = { label: string; sh: (script: string, input?: string | Buffer | Readable) => Promise<{ code: number; out: string; err: string }> }

export function runner(where: Where): Runner {
  const go = (cmd: string, args: string[], input?: string | Buffer | Readable) =>
    new Promise<{ code: number; out: string; err: string }>((resolve) => {
      const child = spawn(cmd, args, { stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] })
      let out = ""
      let err = ""
      let inputProblem = ""
      child.stdout!.on("data", (b) => (out += b))
      child.stderr!.on("data", (b) => (err += b))
      child.on("error", (e) => resolve({ code: 127, out, err: e.message }))
      child.on("close", (code) => resolve({ code: code === 0 && inputProblem ? 1 : code ?? 1, out, err: err || inputProblem }))
      if (!child.stdin) return
      if (input instanceof Readable) void pipeline(input, child.stdin).catch((e) => {
        inputProblem = e.message
        if (child.exitCode === null) child.kill()
      })
      else {
        child.stdin.on("error", (e) => { inputProblem = e.message })
        child.stdin.end(input)
      }
    })
  if (where.kind === "ssh") {
    return {
      label: where.target,
      sh: (script, input) => go("ssh", ["-o", "BatchMode=yes", where.target, "sh", "-c", shq(script)], input),
    }
  }
  return { label: "this machine", sh: (script, input) => go("sh", ["-c", script], input) }
}

export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** The compose command for a deployed Singular, as one shell line. Everything it reads is in its home on the machine. */
export function dc(d: Pick<Deployed, "project" | "home">) {
  return `docker compose -p ${shq(d.project)} --env-file ${shq(d.home + "/.env")} -f ${shq(d.home + "/compose.yaml")} -f ${shq(d.home + "/machine.yaml")}`
}

/** The image CI pushes for this repo: ghcr.io/<owner>/<repo> from its GitHub address, or undefined. */
export async function imageOf(root: string): Promise<string | undefined> {
  try {
    const url = (await exec("git", ["remote", "get-url", "origin"], { cwd: root })).stdout.trim()
    const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(url)
    return m ? `ghcr.io/${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}` : undefined
  } catch {
    return undefined
  }
}

// ---------- deploy ----------

export type Step = { step: string; ok: boolean; note?: string }

export type DeployResult = {
  ok: boolean
  message: string
  dryRun?: boolean
  address?: string
  ownerLink?: string
  ownerLinkEndsAt?: string
  steps: Step[]
  notes: string[]
  files?: Record<string, string>
}

export async function deploy(root: string, a: DeployAnswers, opts: { dryRun?: boolean; log?: (line: string) => void } = {}): Promise<DeployResult> {
  const log = opts.log ?? (() => {})
  const steps: Step[] = []
  const notes: string[] = []
  const step = (s: string, ok = true, note?: string) => {
    steps.push({ step: s, ok, ...(note ? { note } : {}) })
    log(`${ok ? "✓" : "✗"} ${s}${note ? ` · ${note}` : ""}`)
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: a.timeZone })
  } catch {
    throw new DeployError(`"${a.timeZone}" is not a time zone. Use a name like Europe/Stockholm.`)
  }
  const name = readConfig(root).name
  const project = projectOf(root)
  const address = addressOf(a.reach)
  try {
    new Intl.DateTimeFormat("en", { timeZone: a.timeZone })
  } catch {
    throw new DeployError(`"${a.timeZone}" is not a time zone. Use a name like Europe/Stockholm.`)
  }
  if (!opts.dryRun && a.passphrase.length < 12) throw new DeployError("The backup passphrase needs at least 12 characters. Keep it somewhere safe: without it no backup can be opened.")
  if (!path.isAbsolute(a.backups) && !a.backups.startsWith("~/")) throw new DeployError(`Name the backup folder by its full path, like /mnt/backup or ~/backups: not "${a.backups}".`)
  if (a.reach.kind === "public" && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(a.reach.domain)) throw new DeployError(`"${a.reach.domain}" is not a domain name.`)
  if (a.reach.kind === "private" && a.reach.https !== undefined && !/^https:\/\/[a-z0-9.-]+(:\d{1,5})?\/?$/i.test(a.reach.https)) throw new DeployError(`--address is where people reach it over https, like https://mini.example.ts.net:8482: not "${a.reach.https}".`)

  const database = a.database ?? "postgres"
  const from = a.image ?? (await imageOf(root))
  if (from !== undefined && !/^[a-z0-9.-]+(:\d+)?(\/[a-z0-9._-]+)+$/.test(from)) throw new DeployError(`"${from}" is not an image name, like ghcr.io/acme/acme (without a tag: its :main is followed).`)
  // In the repo: the one box and the workflow that builds it from every merge to main.
  const { CI_FILE, ciWorkflow } = await import("./new.ts")
  const files: Record<string, string> = { Dockerfile: dockerfile(root), ".dockerignore": DOCKERIGNORE, [CI_FILE]: ciWorkflow() }
  if (opts.dryRun) {
    return {
      ok: true,
      dryRun: true,
      message: `Would deploy ${name} to ${a.where.kind === "this" ? "this machine" : a.where.target} as ${project}, reachable at ${address}. Nothing changed.`,
      address,
      steps: [
        "commit the Dockerfile and the workflow that builds it from every merge to main",
        "install the container runtime if it is missing",
        `make its home on the machine: the compose file, the vault's key folder and the backup passphrase`,
        from ? `pull the first image from ${from}:main (or build it here once, when CI has not made one yet)` : "build the first image here (no registry: name one with --image to take merges)",
        `start ${database === "postgres" ? "four boxes: Singular, the vault, Postgres and the web proxy" : "three boxes: Singular (with the embedded database), the vault and the web proxy"}`,
        "set up the updater, run every minute: it pulls a new image from main and switches only when it answers",
        "print the address and a one-time owner link",
      ].map((s) => ({ step: s, ok: true })),
      notes,
      files: { ...files, "compose.yaml": composeFile(database), "machine.yaml": machineFile(a.reach), Caddyfile: caddyfile(a.reach), "seccomp.json": "(Docker's default profile, plus what the plugin sandbox needs)" },
    }
  }

  // 1. The repo: the box and its workflow, committed. Nothing else about the real one is in the repo.
  const git = (args: string[]) => exec("git", args, { cwd: root })
  try {
    await git(["rev-parse", "--verify", "main"])
  } catch {
    throw new DeployError(`The repo has no main branch. The real one runs what is on main: commit there first.`)
  }
  let wrote = false
  for (const [f, text] of Object.entries(files)) {
    const file = path.join(root, f)
    if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === text) continue
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    wrote = true
  }
  if (wrote) {
    const id = await gitIdentity(root)
    await git(["add", "--", ...Object.keys(files)])
    await git([...id, "commit", "-q", "-m", `Add the box and the workflow that builds it`, "--", ...Object.keys(files)]).catch(() => {})
  }
  const branch = (await git(["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim()
  if (branch !== "main") notes.push(`This folder is on ${branch}; the real one runs main. Merge into main for CI to build it.`)
  step("the Dockerfile and its workflow are in the repo", true, wrote ? "committed" : "already there")

  // 2. The machine.
  const r = runner(a.where)
  const probe = await r.sh(`printf '%s\\n' "$HOME" "$(uname -s)" "$(id -u)" "$(id -g)" "$(hostname)" "$(id -un)"; command -v docker >/dev/null && docker compose version >/dev/null 2>&1 && echo yes || echo no`)
  if (probe.code !== 0) throw new DeployError(a.where.kind === "ssh" ? `${a.where.target} could not be reached over SSH: ${probe.err.trim() || "no answer"}. Check that ssh ${a.where.target} works without a password prompt.` : `This machine's shell did not answer: ${probe.err.trim()}`)
  const [home, system, uid, gid, host, user, hasDocker] = probe.out.trim().split("\n")
  // Several Singulars on one machine: each its own project, home, port and updater. A port another one holds is refused.
  const others = await r.sh(`for f in ${shq(home + "/.local/share/" + brand.command)}/*/machine.yaml; do [ -f "$f" ] && printf '%s\\t%s\\n' "$(basename "$(dirname "$f")")" "$(tr '\\n' ' ' < "$f")"; done; true`)
  const held = heldBy(others.out.split("\n").filter(Boolean).map((l) => ({ project: `${brand.command}-${l.split("\t")[0]}`, text: l.split("\t")[1] ?? "" })))
  const taken = portTaken(held, a.reach, project)
  if (taken) throw new DeployError(`Another ${brand.name} on ${r.label} already listens there: ${taken}. Pick a free port: --reach private:${a.reach.kind === "private" ? a.reach.address : "<address>"}:<port>.`)
  if (system !== "Linux" && system !== "Darwin") throw new DeployError(`${brand.name} runs on Linux or a Mac; this machine says ${system}.`)
  if (hasDocker !== "yes") {
    log(`… installing the container runtime on ${r.label}`)
    const install =
      system === "Linux"
        ? `curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker "$(id -un)" && sudo systemctl enable --now docker`
        : `command -v brew >/dev/null || { echo "Install Homebrew first: https://brew.sh"; exit 1; }; brew install colima docker docker-compose && mkdir -p ~/.docker/cli-plugins && ln -sf "$(brew --prefix)/opt/docker-compose/bin/docker-compose" ~/.docker/cli-plugins/docker-compose && colima start && brew services start colima`
    const got = await r.sh(install)
    if (got.code !== 0) throw new DeployError(`The container runtime could not be installed: ${(got.err || got.out).trim().split("\n").slice(-2).join(" ")}`)
    step("the container runtime is installed", true, system === "Linux" ? "you may need to sign in again for the docker group to apply" : "Colima")
  } else step("the container runtime is there")

  // 3. Its home on the machine: the compose file, data, the vault's key folder, the proxy's settings, the .env.
  const H = `${home}/.local/share/${brand.command}/${project.slice(brand.command.length + 1)}`
  const backups = a.backups.startsWith("~/") ? `${home}/${a.backups.slice(2)}` : a.backups
  const existing = await r.sh(`cat ${shq(H + "/.env")} 2>/dev/null`)
  const keep = (k: string) => new RegExp(`^${k}=(.*)$`, "m").exec(existing.out)?.[1]
  // Object storage's host, from the setting this deploy keeps or was given, for the way out's allow list.
  const filesHost = () => {
    const at = keep("SINGULAR_FILES_S3") ?? process.env.SINGULAR_FILES_S3
    if (!at) return []
    return [new URL(new URL(at).searchParams.get("endpoint") ?? "https://s3.amazonaws.com").host]
  }
  const env: Record<string, string> = {
    SINGULAR_PROJECT: project,
    SINGULAR_IMAGE: keep("SINGULAR_IMAGE") ?? `${project}:first`,
    SINGULAR_IMAGE_FROM: from ?? "",
    SINGULAR_IMAGE_BEFORE: keep("SINGULAR_IMAGE_BEFORE") ?? "",
    SINGULAR_HOME: H,
    SINGULAR_UID: uid!,
    SINGULAR_GID: gid!,
    SINGULAR_ADDRESS: address,
    SINGULAR_RUNS_ON: `${host}, a machine you own`,
    SINGULAR_BACKUPS: backups,
    SINGULAR_TIME_ZONE: a.timeZone,
    SINGULAR_COPIES: String(a.copies ?? Number(keep("SINGULAR_COPIES") ?? 1)),
    // The way out allows Singular's own hosts, and object storage's when files are kept there.
    SINGULAR_VAULT_ALLOW: [...BASE_ALLOW, ...filesHost(), ...alertHost({ SINGULAR_ALERT_URL: keep("SINGULAR_ALERT_URL") ?? process.env.SINGULAR_ALERT_URL })].join(","),
    // Where failures are posted (a webhook), when deploy was given one.
    ...((keep("SINGULAR_ALERT_URL") ?? process.env.SINGULAR_ALERT_URL) ? { SINGULAR_ALERT_URL: (keep("SINGULAR_ALERT_URL") ?? process.env.SINGULAR_ALERT_URL)! } : {}),
    // Kept from an earlier deploy: the database already has this password.
    ...(database === "postgres" ? { POSTGRES_PASSWORD: keep("POSTGRES_PASSWORD") ?? randomBytes(24).toString("hex") } : {}),
    SINGULAR_VAULT_TOKEN: keep("SINGULAR_VAULT_TOKEN") ?? randomBytes(24).toString("hex"),
    // A copy of every backup off the machine (S3-style storage), when deploy was given one.
    ...Object.fromEntries(["SINGULAR_BACKUP_S3", "SINGULAR_BACKUP_S3_KEY_ID", "SINGULAR_BACKUP_S3_SECRET"].flatMap((k) => { const v = keep(k) ?? process.env[k]; return v ? [[k, v]] : [] })),
    // Files in object storage (the S3 API) instead of the data folder, when deploy was given a place for them.
    ...Object.fromEntries(["SINGULAR_FILES_S3", "SINGULAR_FILES_S3_KEY_ID", "SINGULAR_FILES_S3_SECRET"].flatMap((k) => { const v = keep(k) ?? process.env[k]; return v ? [[k, v]] : [] })),
    // A private mirror's token, when there is one, for the daily check for a newer version.
    ...((keep("NODE_AUTH_TOKEN") ?? process.env.NODE_AUTH_TOKEN) ? { NODE_AUTH_TOKEN: (keep("NODE_AUTH_TOKEN") ?? process.env.NODE_AUTH_TOKEN)! } : {}),
  }
  const envText = `# This Singular on this machine. Written by ${brand.command} deploy. Never in the repo.\n` + Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n"
  const deployedHere: Deployed = { where: a.where, project, home: H, address, at: new Date().toISOString(), ...(from ? { image: from } : {}) }
  const put = async (file: string, text: string, mode: string) => {
    const w = await r.sh(`umask 077; cat > ${shq(file)} && chmod ${mode} ${shq(file)}`, text)
    if (w.code !== 0) throw new DeployError(`${file} could not be written: ${w.err.trim()}`)
  }
  const mk = await r.sh(`mkdir -p ${shq(H + "/data/control")} ${shq(H + "/data/home")} ${shq(H + "/proxy/data")} ${shq(H + "/proxy/config")} ${shq(backups)} && mkdir -p -m 700 ${shq(H + "/vault")} && chmod 700 ${shq(H + "/vault")}`)
  if (mk.code !== 0) throw new DeployError(`Its home could not be made: ${mk.err.trim()}`)
  await put(`${H}/.env`, envText, "600")
  await put(`${H}/vault/backup.passphrase`, a.passphrase + "\n", "600")
  await put(`${H}/compose.yaml`, composeFile(database), "644")
  await put(`${H}/Caddyfile`, caddyfile(a.reach), "644")
  await put(`${H}/seccomp.json`, SECCOMP, "644")
  await put(`${H}/machine.yaml`, machineFile(a.reach), "644")
  await put(`${H}/updater.sh`, updaterScript(), "755")
  await put(`${H}/deployed.json`, JSON.stringify(deployedHere, null, 2) + "\n", "644")
  step(`its home on the machine is ready`, true, H)
  const sameDisk = await r.sh(`[ "$(df -P ${shq(backups)} | awk 'NR==2 {print $1}')" = "$(df -P ${shq(H)} | awk 'NR==2 {print $1}')" ] && echo same || echo apart`)
  if (sameDisk.out.trim() === "same") notes.push(`The backup folder ${backups} is on the same disk as the data: if that disk dies, both are gone. A second disk or another machine is safer.`)

  // 4. The first image: from the registry when CI has made one, else built here once from main (later ones come from CI).
  const D = dc(deployedHere)
  const have = await r.sh(`docker image inspect ${shq(env.SINGULAR_IMAGE!)} >/dev/null 2>&1 && echo yes`)
  if (have.out.trim() !== "yes") {
    const pulled = from ? await r.sh(`docker pull -q ${shq(from + ":main")} >/dev/null 2>&1 && docker tag ${shq(from + ":main")} ${shq(env.SINGULAR_IMAGE!)} && echo yes`) : { out: "" }
    if (pulled.out.trim() === "yes") step("the first image is pulled", true, `${from}:main`)
    else {
      log(`… building the first image here (a few minutes; CI builds the next ones)`)
      const src = fs.mkdtempSync(path.join(os.tmpdir(), `${brand.command}-image-`))
      try {
        await exec("sh", ["-c", `git -C ${shq(root)} archive main | tar -x -C ${shq(src)}`])
        if (fs.existsSync(path.join(root, "vendor")) && !fs.existsSync(path.join(src, "vendor"))) fs.cpSync(path.join(root, "vendor"), path.join(src, "vendor"), { recursive: true })
        const built = await buildImage(src, env.SINGULAR_IMAGE!)
        if (!built.ok) throw new DeployError(`The first image did not build: ${built.out.trim().split("\n").slice(-4).join(" ")}`)
        if (a.where.kind === "ssh") {
          const moved = await new Promise<number>((resolve) => {
            const sh = spawn("sh", ["-c", `docker save ${shq(env.SINGULAR_IMAGE!)} | ssh -o BatchMode=yes ${shq(a.where.kind === "ssh" ? a.where.target : "")} docker load`], { stdio: "ignore" })
            sh.on("close", (c) => resolve(c ?? 1))
          })
          if (moved !== 0) throw new DeployError(`The first image could not be moved to ${r.label}.`)
        }
      } finally {
        fs.rmSync(src, { recursive: true, force: true })
      }
      step("the first image is built here", true, from ? `merges to main come from ${from}:main` : "name a registry with --image to take merges")
    }
  } else step("the image is there", true, env.SINGULAR_IMAGE)
  const up = await r.sh(`${D} up -d --wait --wait-timeout 180 2>&1`)
  if (up.code !== 0) {
    const logs = await r.sh(`${D} logs --tail 30 ${brand.command} 2>&1`)
    throw new DeployError(`It did not start: ${(up.out + up.err).trim().split("\n").slice(-3).join(" ")}\n${logs.out.trim()}`)
  }
  step(database === "postgres" ? "four boxes run: Singular, the vault, Postgres, the web proxy" : "three boxes run: Singular with its embedded database, the vault, the web proxy", true, "they start again after a reboot")

  // 6. The updater, every minute, as this user.
  const svc = await installUpdater(r, system!, user!, project, H)
  step(from ? `the updater runs every minute: it takes each new image from ${from}:main` : "the updater runs every minute", svc.ok, svc.note)
  if (!svc.ok) notes.push(svc.note)

  // 7. The first owner link.
  const link = await r.sh(`${D} exec -T ${brand.command} ${brand.command} owner-link --json`)
  let ownerLink: string | undefined
  let endsAt: string | undefined
  try {
    const j = JSON.parse(link.out.trim().split("\n").pop()!)
    ownerLink = j.link
    endsAt = j.endsAt
  } catch {}
  if (!ownerLink) notes.push(`No owner link came back: on the machine, run ${brand.command} owner-link.`)

  fs.mkdirSync(path.dirname(deployedFile(root)), { recursive: true })
  fs.writeFileSync(deployedFile(root), JSON.stringify(deployedHere, null, 2) + "\n")
  if (a.reach.kind === "private") notes.push(a.reach.https ? `It is private: it listens on ${a.reach.address}:${a.reach.port}, and people reach it at ${address}. Give that https address to the private network's own https (like tailscale serve --bg --https=<port> ${a.reach.port}).` : `It is private: only browsers that can reach ${a.reach.address} open it. Chat apps on a phone, the installed app and nudges need the public way: deploy again with a domain.`)
  notes.push(`Keep the backup passphrase somewhere safe: without it no backup can be opened.`)
  return { ok: true, message: `${name} is real at ${address}.`, address, ownerLink, ownerLinkEndsAt: endsAt, steps, notes }
}

async function installUpdater(r: Runner, system: string, user: string, project: string, H: string): Promise<{ ok: boolean; note: string }> {
  const unit = `${project}-updater`
  if (system === "Linux") {
    const uninstall = `sudo -n systemctl disable --now ${unit}.timer; sudo -n rm -f /etc/systemd/system/${unit}.service /etc/systemd/system/${unit}.timer; sudo -n systemctl daemon-reload`
    const envFile = `PROJECT=${project}\nUNINSTALL=${shq(uninstall)}\n`
    await r.sh(`umask 077; cat > ${shq(H + "/updater.env")}`, envFile)
    const service = `[Unit]\nDescription=${brand.name} updater for ${project}\nAfter=docker.service\n\n[Service]\nType=oneshot\nUser=${user}\nExecStart=/bin/sh ${H}/updater.sh\n`
    const timer = `[Unit]\nDescription=${brand.name} updater for ${project}, every minute\n\n[Timer]\nOnBootSec=1min\nOnUnitActiveSec=1min\n\n[Install]\nWantedBy=timers.target\n`
    const got = await r.sh(
      `sudo -n true 2>/dev/null || { echo "no sudo"; exit 3; }
printf '%s' ${shq(service)} | sudo -n tee /etc/systemd/system/${unit}.service >/dev/null &&
printf '%s' ${shq(timer)} | sudo -n tee /etc/systemd/system/${unit}.timer >/dev/null &&
sudo -n systemctl daemon-reload && sudo -n systemctl enable --now ${unit}.timer`,
    )
    if (got.code === 0) return { ok: true, note: `${unit}.timer` }
    return { ok: false, note: `The updater could not be set up without a password (sudo). Run on the machine, once: ${brand.command} deploy again from a terminal that can use sudo, or add a crontab line: * * * * * /bin/sh ${H}/updater.sh` }
  }
  const label = `dev.${brand.command}.${project}.updater`
  const plist = `${"$HOME"}/Library/LaunchAgents/${label}.plist`
  const uninstall = `launchctl unload "${plist}"; rm -f "${plist}"`
  await r.sh(`umask 077; cat > ${shq(H + "/updater.env")}`, `PROJECT=${project}\nUNINSTALL=${shq(uninstall)}\nPATH=/usr/local/bin:/opt/homebrew/bin:$PATH\n`)
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>/bin/sh</string><string>${H}/updater.sh</string></array><key>StartInterval</key><integer>60</integer><key>RunAtLoad</key><true/></dict></plist>\n`
  const got = await r.sh(`mkdir -p "$HOME/Library/LaunchAgents" && cat > "${plist}" && launchctl load "${plist}"`, xml)
  return got.code === 0 ? { ok: true, note: label } : { ok: false, note: `The updater could not be set up: ${got.err.trim()}` }
}

/** Build the box from a folder holding the repo's code; a private mirror's token, when set, goes in as a build secret. */
export function buildImage(dir: string, tag: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const args = ["build", "-q", "-t", tag, ...(process.env.NODE_AUTH_TOKEN ? ["--secret", "id=npm,env=NODE_AUTH_TOKEN"] : []), dir]
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, DOCKER_BUILDKIT: "1" } })
    let out = ""
    child.stdout.on("data", (b) => (out += b))
    child.stderr.on("data", (b) => (out += b))
    child.on("error", (e) => resolve({ ok: false, out: e.message }))
    child.on("close", (code) => resolve({ ok: code === 0, out }))
  })
}

async function gitIdentity(root: string): Promise<string[]> {
  const who = async (k: string) => {
    try {
      return (await exec("git", ["config", k], { cwd: root })).stdout.trim()
    } catch {
      return ""
    }
  }
  return (await who("user.name")) && (await who("user.email")) ? [] : ["-c", `user.name=${brand.name}`, "-c", `user.email=${brand.command}@localhost`]
}

/** The machine's private address: its tailnet address when it has one, else the first private network address. */
export function privateAddress(): string | undefined {
  const all = Object.values(os.networkInterfaces())
    .flat()
    .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === "IPv4" && !i.internal)
    .map((i) => i.address)
  return all.find((a) => a.startsWith("100.") && Number(a.split(".")[1]) >= 64 && Number(a.split(".")[1]) < 128) ?? all.find((a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a))
}
