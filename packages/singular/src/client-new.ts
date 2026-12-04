// singular client new|list|types|offer|build|dev: a client's folder from its starter (or only its file), its types
// from the plugins' own tool files, a power added to what it offers, and its build here, unsigned.
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { brand } from "./brand.ts"
import { type ClientFile, type ClientFor, type ClientKind, clientProblems, KINDS, POWERS, readClient, readClients, signsInBy, STARTERS } from "./clients.ts"
import { readConfig, resolveEntry } from "./config.ts"
import { readManifest } from "./manifest.ts"
import { enableParts, sourceRoot, titleOf, version } from "./new.ts"
import { repoTools, writeTypes } from "./client-types.ts"

export const CLIENTS_CI = ".github/workflows/clients.yml"
const NAME = /^[a-z][a-z0-9-]{0,39}$/

type R = { ok: boolean; message: string; [k: string]: unknown }

/** The repo's own plugins, by name and folder (the base's are not typed for clients). */
export function repoPlugins(root: string): { spec: string; name: string; dir: string; from: "repo" | "base" | "package" }[] {
  const out: { spec: string; name: string; dir: string; from: "repo" | "base" | "package" }[] = []
  for (const entry of readConfig(root).plugins ?? []) {
    try {
      const r = resolveEntry(entry, root)
      if (r.from === "base") continue
      out.push({ spec: entry, name: readManifest(r.dir).name, dir: r.dir, from: r.from })
    } catch {}
  }
  return out
}

/** Every client's singular.d.ts, from the plugins' tool files. */
export async function clientTypesFor(root: string, only?: string): Promise<{ changed: string[]; clients: string[] }> {
  const { clients } = readClients(root)
  const plugins = repoPlugins(root)
  const tools = await repoTools(root, plugins)
  const pick = only ? clients.filter((c) => c.name === only) : clients
  return { changed: writeTypes(root, pick, tools, plugins), clients: pick.map((c) => c.name) }
}

const fill = (text: string, vars: Record<string, string>) => text.replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m)

/** Locate the matching template package only when someone makes an app. */
function starterPackage(root: string) {
  const found: string[] = []
  if (process.env.SINGULAR_APP_STARTERS) found.push(process.env.SINGULAR_APP_STARTERS)
  const source = sourceRoot()
  if (source) found.push(path.join(source, "packages", "create-singular-app"))
  try {
    found.push(path.dirname(createRequire(path.join(root, "package.json")).resolve(`${brand.appStarter}/package.json`)))
  } catch {}
  for (const dir of found) {
    try {
      if (JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version === version()) return { dir, clean: () => {} }
    } catch {}
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "singular-app-starter-"))
  const clean = () => fs.rmSync(temp, { recursive: true, force: true })
  try {
    const output = execFileSync("npm", ["pack", `${brand.appStarter}@${version()}`, "--silent", "--ignore-scripts", "--pack-destination", temp], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 })
    const name = path.basename(output.trim().split("\n").at(-1) ?? "")
    execFileSync("tar", ["-xzf", path.join(temp, name), "-C", temp], { stdio: "ignore" })
    return { dir: path.join(temp, "package"), clean }
  } catch {
    clean()
    throw new Error(`Could not get ${brand.appStarter}@${version()} from the project's npm registry. Check your npm settings and package access, then run ${brand.command} app new again.`)
  }
}

/** The client package's version: the same number as everything else; from the source, packed into vendor/. */
function clientDependency(root: string, dryRun: boolean): string {
  const v = version()
  if (!process.env.SINGULAR_VENDOR) return v
  const src = sourceRoot()
  if (!src) return v
  const vendor = path.join(root, "vendor")
  const file = `eliasstravik-singular-client-${v}.tgz`
  if (!dryRun && !fs.existsSync(path.join(vendor, file))) {
    fs.mkdirSync(vendor, { recursive: true })
    execFileSync("npm", ["pack", "--silent", "--pack-destination", vendor], { cwd: path.join(src, "packages", "client"), stdio: ["ignore", "pipe", "pipe"] })
  }
  return `file:../../vendor/${file}`
}

export function clientNew(root: string, kind: string | undefined, name: string | undefined, o: { for?: string; plugins?: string[]; title?: string; dryRun?: boolean }): R {
  if (!kind || !KINDS.includes(kind as ClientKind)) return { ok: false, message: `Say its kind: ${brand.command} client new <${KINDS.join("|")}> <name>.` }
  if (!name || !NAME.test(name)) return { ok: false, message: `Name it in lower case with dashes, after who and where (staff-desk, members-phone, front-desk): ${brand.command} client new ${kind} <name>.` }
  const dir = path.join(root, "clients", name)
  if (fs.existsSync(dir)) return { ok: false, message: `clients/${name}/ is there already.` }
  const k = kind as ClientKind
  const forWho = (o.for ?? (k === "station" ? "device" : "members")) as ClientFor
  const file: ClientFile = {
    name,
    title: o.title ?? titleOf(name),
    kind: k,
    for: forWho,
    ...(o.plugins?.length ? { reach: { plugins: o.plugins } } : {}),
    // A desktop app's window calls from Tauri's own origin (its HTTP plugin says so), and signs in back on this computer.
    ...(k === "desktop" ? { returns: ["http://127.0.0.1/callback"], origins: ["tauri://localhost", "http://tauri.localhost"] } : {}),
    ...(k === "phone" ? { id: `com.example.${name.replace(/-/g, "")}`, returns: [`com.example.${name.replace(/-/g, "")}:/callback`], origins: ["https://localhost", "capacitor://localhost"] } : {}),
    ...(k === "station" ? { offers: ["open-door"] } : {}),
  }
  const problems = clientProblems(file, name)
  if (problems.length) return { ok: false, message: problems.join(" ") }
  const starter = STARTERS.includes(k)
  const made = [`clients/${name}/client.json`]
  if (o.dryRun) return { ok: true, message: `Would make clients/${name}/ (${starter ? `the ${k} starter` : "only its file"}).`, made }
  let business = "the business"
  try {
    business = readConfig(root).name
  } catch {}
  const vars = { name, title: file.title, business, version: version(), clientVersion: starter ? clientDependency(root, false) : version(), appId: file.id ?? `com.example.${name}`, scheme: file.id ?? "" }
  let template: ReturnType<typeof starterPackage> | undefined
  try {
    if (starter) template = starterPackage(root)
  } catch (e: any) {
    return { ok: false, message: e.message }
  }
  try {
    const from = template && path.join(template.dir, "starters", k)
    if (from) for (const f of walk(from)) {
      const rel = path.relative(from, f)
      const to = path.join(dir, rel === "gitignore" ? ".gitignore" : rel)
      fs.mkdirSync(path.dirname(to), { recursive: true })
      const binary = /\.(png|ico|icns|jar)$/.test(f)
      if (binary) fs.copyFileSync(f, to)
      else fs.writeFileSync(to, fill(fs.readFileSync(f, "utf8"), vars))
      if (!made.includes(path.relative(root, to))) made.push(path.relative(root, to))
    }
  } finally {
    template?.clean()
  }
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, "client.json"), JSON.stringify(file, null, 2) + "\n")
  // Clients need base:clients (and Live) on.
  const on = enableParts(root, ["clients"])
  // The build file, once for every client.
  const ci = path.join(root, CLIENTS_CI)
  if (!fs.existsSync(ci)) {
    fs.mkdirSync(path.dirname(ci), { recursive: true })
    fs.writeFileSync(ci, clientsWorkflow())
    made.push(CLIENTS_CI)
  }
  return {
    ok: true,
    message: `Made clients/${name}/ (${starter ? `the ${k} starter` : "its file; it has no code"}). ${on.added?.length ? `${on.message} ` : ""}The owner says yes to it on Approvals once dev runs. Next: ${brand.command} client types${starter ? `, then ${brand.command} client dev ${name}` : ""}.`,
    made,
    signsInBy: signsInBy(file),
  }
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "target", "dist", ".gradle", "build"].includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p))
    else out.push(p)
  }
  return out
}

/** For CI: each client, how it builds, and the folders whose change means it builds again. */
export function clientList(root: string) {
  const { clients, problems } = readClients(root)
  const plugins = repoPlugins(root)
  return {
    clients: clients.map((c) => ({
      name: c.name,
      title: c.title,
      kind: c.kind,
      for: c.for,
      signsInBy: signsInBy(c),
      builds: c.kind === "desktop" ? "tauri" : c.kind === "phone" ? "capacitor" : c.kind === "station" ? "node" : "files",
      watches: [`clients/${c.name}/`, "clients/_shared/", ...plugins.filter((p) => !c.reach?.plugins || c.reach.plugins.includes(p.name)).map((p) => `${path.relative(root, p.dir)}/`)],
    })),
    problems,
  }
}

/** A power the client offers: its file, and what its shell needs for it (the phone's permission text, Tauri's allow-list). */
export function clientOffer(root: string, name: string | undefined, power: string | undefined, dryRun = false): R {
  if (!name || !power) return { ok: false, message: `${brand.command} client offer <client> <power> (${Object.keys(POWERS).join(", ")}, or a station's own like open-door).` }
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(power)) return { ok: false, message: `"${power}" is not a power name: lower case with dashes.` }
  const dir = path.join(root, "clients", name)
  let c: ClientFile
  try {
    c = readClient(dir)
  } catch (e: any) {
    return { ok: false, message: e.message }
  }
  if ((c.offers ?? []).includes(power)) return { ok: true, message: `${c.title} offers ${power} already.` }
  if (c.kind !== "station" && !POWERS[power]) return { ok: false, message: `"${power}" is a power only a station names (a file in its orders/). An app offers: ${Object.keys(POWERS).join(", ")}.` }
  const changed = [`clients/${name}/client.json`]
  if (dryRun) return { ok: true, message: `Would add ${power} to what ${c.title} offers.`, changed }
  c.offers = [...(c.offers ?? []), power]
  fs.writeFileSync(path.join(dir, "client.json"), JSON.stringify(c, null, 2) + "\n")
  if (c.kind === "station") {
    const f = path.join(dir, "orders", `${power}.ts`)
    if (!fs.existsSync(f)) {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, `// The "${power}" order: a plugin sends it with ctx.devices.send("<station>", "${power}", input).\nexport default async function (input: unknown) {\n  return { done: true, input }\n}\n`)
      changed.push(`clients/${name}/orders/${power}.ts`)
    }
  }
  // The shell's own list of what it asks the device for (each shell reads it when it builds).
  const powersFile = path.join(dir, "powers.json")
  if (c.kind === "desktop" || c.kind === "phone") {
    fs.writeFileSync(powersFile, JSON.stringify({ offers: c.offers, words: Object.fromEntries(c.offers.map((p) => [p, `${c.title} needs to ${POWERS[p] ?? p}.`])) }, null, 2) + "\n")
    changed.push(`clients/${name}/powers.json`)
  }
  return { ok: true, message: `${c.title} offers ${power} now. It changed what the owner said yes to, so it asks again. A plugin that uses it lists "device:${power}" in its permissions.`, changed }
}

/** Build one client (or each) here, unsigned. */
export async function clientBuild(root: string, name: string | undefined, log: (s: string) => void): Promise<R> {
  const { clients } = readClients(root)
  const pick = name ? clients.filter((c) => c.name === name) : clients
  if (name && !pick.length) return { ok: false, message: `There is no client "${name}".` }
  await clientTypesFor(root, name)
  const built: string[] = []
  for (const c of pick) {
    const dir = path.join(root, "clients", c.name)
    const run = (cmd: string, args: string[], cwd = dir) => {
      log(`$ ${cmd} ${args.join(" ")}   (clients/${c.name})`)
      const npmrc = path.join(root, ".npmrc")
      const env = { ...process.env }
      if (args[0] === "install" || args[0] === "ci") {
        if (fs.existsSync(npmrc)) env.npm_config_userconfig = npmrc
      } else {
        for (const key of ["NODE_AUTH_TOKEN", "NPM_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "npm_config_userconfig", "NPM_CONFIG_USERCONFIG"]) delete env[key]
      }
      execFileSync(cmd, args, { cwd, stdio: ["ignore", "inherit", "inherit"], env })
    }
    if (c.kind === "desktop") {
      if (!fs.existsSync(path.join(dir, "node_modules"))) run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"])
      run("npm", ["run", "build"])
    } else if (c.kind === "phone") {
      if (!fs.existsSync(path.join(dir, "node_modules"))) run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"])
      run("npm", ["run", "build:android"])
    } else if (c.kind === "station") {
      if (!fs.existsSync(path.join(dir, "node_modules"))) run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"])
    } else {
      // No code: its files for whoever hands it out.
      const out = path.join(root, "dist", "clients", c.name)
      fs.mkdirSync(out, { recursive: true })
      fs.copyFileSync(path.join(dir, "client.json"), path.join(out, "client.json"))
      for (const sub of ["skills"]) if (fs.existsSync(path.join(dir, sub))) fs.cpSync(path.join(dir, sub), path.join(out, sub), { recursive: true })
    }
    built.push(c.name)
  }
  return { ok: true, message: built.length ? `Built ${built.join(", ")} (unsigned).` : "No clients to build.", built }
}

/** Run one client against dev on this computer. */
export function clientDev(root: string, name: string | undefined, address: string): R & { child?: ReturnType<typeof spawn> } {
  if (!name) return { ok: false, message: `${brand.command} client dev <name>` }
  let c: ClientFile
  try {
    c = readClient(path.join(root, "clients", name))
  } catch (e: any) {
    return { ok: false, message: e.message }
  }
  const dir = path.join(root, "clients", name)
  if (!fs.existsSync(path.join(dir, "package.json"))) return { ok: false, message: `${c.title} has no code to run: it is only its file.` }
  const child = spawn("npm", ["run", "dev"], { cwd: dir, stdio: "inherit", env: { ...process.env, SINGULAR_ADDRESS: address } })
  return { ok: true, message: `${c.title} runs against ${address}.`, child }
}

/**
 * The build file: lists the clients (singular client list --json) and builds only those whose folder, shared code or
 * reached plugins changed. The workflow retains Linux desktop and Android debug packages for a manual release.
 */
export function clientsWorkflow(): string {
  return `# Builds changed clients and retains the unsigned Linux package and Android debug APK.
# An owner or admin can upload a build to Singular with clients.release and clients.release_done (docs/clients.md).
# Written by ${brand.command} client new.
name: Clients
on:
  push:
    branches: [main]
  workflow_dispatch:
permissions:
  contents: read
  packages: read
jobs:
  plan:
    runs-on: ubuntu-latest
    outputs:
      desktop: \${{ steps.pick.outputs.desktop }}
      phone: \${{ steps.pick.outputs.phone }}
      other: \${{ steps.pick.outputs.other }}
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
          fetch-depth: 2
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci --ignore-scripts --no-audit --no-fund
        env:
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
      - id: pick
        run: |
          changed="$(git diff --name-only HEAD~1 HEAD 2>/dev/null || git ls-files)"
          npx ${brand.command} client list --json > clients.json
          node -e '
            const fs = require("fs")
            const changed = process.argv[1].split("\\n").filter(Boolean)
            const all = JSON.parse(fs.readFileSync("clients.json", "utf8")).clients
            const touched = (c) => process.env.GITHUB_EVENT_NAME === "workflow_dispatch" || changed.some((f) => c.watches.some((w) => f.startsWith(w)))
            const of = (b) => JSON.stringify(all.filter((c) => touched(c) && (b === "other" ? !["tauri", "capacitor"].includes(c.builds) : c.builds === b)).map((c) => c.name))
            fs.appendFileSync(process.env.GITHUB_OUTPUT, "desktop=" + of("tauri") + "\\nphone=" + of("capacitor") + "\\nother=" + of("other") + "\\n")
          ' "$changed"
  desktop:
    needs: plan
    if: needs.plan.outputs.desktop != '[]'
    strategy:
      fail-fast: false
      matrix:
        client: \${{ fromJSON(needs.plan.outputs.desktop) }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - uses: dtolnay/rust-toolchain@stable
      - run: sudo apt-get update && sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
      - run: npm ci --ignore-scripts --no-audit --no-fund
        env:
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
      - name: Install client dependencies
        run: |
          cd "clients/$CLIENT"
          if [ -f package.json ]; then
            if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts; fi
          fi
        env:
          CLIENT: \${{ matrix.client }}
          NPM_CONFIG_USERCONFIG: \${{ github.workspace }}/.npmrc
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
      - run: npx ${brand.command} client build "$CLIENT"
        env:
          CLIENT: \${{ matrix.client }}
          SINGULAR_ADDRESS: \${{ vars.SINGULAR_ADDRESS }}
      - uses: actions/upload-artifact@v4
        with:
          name: \${{ matrix.client }}-linux
          path: clients/\${{ matrix.client }}/src-tauri/target/release/bundle/deb/*.deb
          if-no-files-found: error
  phone:
    needs: plan
    if: needs.plan.outputs.phone != '[]'
    strategy:
      fail-fast: false
      matrix:
        client: \${{ fromJSON(needs.plan.outputs.phone) }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: 21
      - run: npm ci --ignore-scripts --no-audit --no-fund
        env:
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
      - name: Install client dependencies
        run: |
          cd "clients/$CLIENT"
          if [ -f package.json ]; then
            if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts; fi
          fi
        env:
          CLIENT: \${{ matrix.client }}
          NPM_CONFIG_USERCONFIG: \${{ github.workspace }}/.npmrc
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
      - run: npx ${brand.command} client build "$CLIENT"
        env:
          CLIENT: \${{ matrix.client }}
          SINGULAR_ADDRESS: \${{ vars.SINGULAR_ADDRESS }}
      - uses: actions/upload-artifact@v4
        with:
          name: \${{ matrix.client }}-android-debug
          path: clients/\${{ matrix.client }}/android/app/build/outputs/apk/debug/*.apk
          if-no-files-found: error
  other:
    needs: plan
    if: needs.plan.outputs.other != '[]'
    strategy:
      fail-fast: false
      matrix:
        client: \${{ fromJSON(needs.plan.outputs.other) }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci --ignore-scripts --no-audit --no-fund
        env:
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
      - name: Install client dependencies
        run: |
          cd "clients/$CLIENT"
          if [ -f package.json ]; then
            if [ -f package-lock.json ]; then npm ci --ignore-scripts; else npm install --ignore-scripts; fi
          fi
        env:
          CLIENT: \${{ matrix.client }}
          NPM_CONFIG_USERCONFIG: \${{ github.workspace }}/.npmrc
          NODE_AUTH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
      - run: npx ${brand.command} client build "$CLIENT"
        env:
          CLIENT: \${{ matrix.client }}
`
}
