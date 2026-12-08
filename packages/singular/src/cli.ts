// The singular command. --help lists the options for the selected command.
import path from "node:path"
import { parseArgs } from "node:util"
import { brand } from "./brand.ts"

const HELP = `${brand.command} <command>

  new <name>                 start a business's repo ("." for the folder you are in)
    --with users,live        also the people the business serves (Users, with Live) or pages that update
                             by themselves (Live); both are off unless asked for
  enable <part>              users, live, clients, services or skills: added to a repo made without them
  app new <kind> <name>      make a desktop, phone or station app from its starter
  client new <kind> <name>   a client: desktop, phone or station from its starter; a connector or system
                             as only its file (--for members, --plugins a,b)
  client list                the clients, how each signs in and builds (--json is what CI reads)
  client types [name]        each client's singular.d.ts, from the plugins' own tool files
  client offer <name> <power>  a device power the client offers (camera, bluetooth…, or a station's own)
  client build [name]        build it here, unsigned
  client dev <name>          run it against dev on this computer
  skills sync                pointer skills for an agent app (--to, ~/.claude/skills by default), one per
                             skill the Singular serves, so they start by themselves; again to refresh
                             (--at <address>: one this computer signed in to, or an exe.dev
                             integration's address that holds a pass; --prefix, --server)
  skills read <name>         one skill's whole text (--at <address>)
  login <address>            sign this computer in to a ${brand.name} with a code; then call --at works from anywhere
  logout <address>           forget that sign-in and end it there
  dev                        run it on this computer, with test data; a saved plugin reloads
    --address <https://…>    where people reach dev from another device (your own private network):
                             every link it hands out uses it; kept for next time ("off" forgets it)
  plugin new <name>          scaffold a portable form and tools
  plugin pin <folder>        print a reviewed application folder digest
  check [plugin…]            every plugin's manifest against its code, then its own checks
  call <plugin.tool> [json]  run one tool as you; with no tool, list them
    --at <address>           on a ${brand.name} this computer signed in to (login), as an agent
  add <owner/repo[/folder][@ref]>  add a plugin made outside, pinned in ${brand.lock}; its checks run first
  remove <plugin> [--data]   take a plugin out of the repo (--data also deletes its data and files)
  mcp                        the agent connection on standard input and output, as you: through the
                             dev running for this repo, or it starts dev itself (one copy, one data)
  deploy                     make the real one: this machine or another over SSH (asks
                             where, who can reach it, the backup folder and passphrase, the time zone)
  owner new <name>           a new owner's ${brand.name} in one go, on Railway: a repo from the template
                             (with Skills) on GitHub, a Railway project (Postgres, the vault and
                             ${brand.name}, each with its own disk), the owner's skills repo (made private
                             when it is not there) and general skills repos as skill sources, and the
                             first sign-in link; asks for what is missing, prints no key
    --repo <owner/name>      the new repo on GitHub (your GitHub account's <name> by default)
    --workspace <name|id>    the Railway workspace it goes in
    --skills <owner/name>    the owner's own skills repo (<repo>-skills by default)
    --shared-skills <a/b,…>  general skills repos every owner gets (owner/name[/folder][@ref])
    --title, --time-zone, the backup passphrase on standard input (--passphrase-stdin)
  backup [--check]           a backup of the real one now: database and files, locked (and copied off the
                             machine when SINGULAR_BACKUP_S3 is set); --check: the restore check instead
  restore <file>             put a backup back (the real one stops for it, then starts again)
  migrate                    the host's step before a new version takes over: migrations on the real
                             database, and every plugin must load (DATABASE_URL)
  update [version|next]      the newest ${brand.name} from the npm registry into package.json,
                             installed and committed, with its changelog entries; next: the build
                             of main's newest merge (published at once, no release to wait for)
  owner-link                 on the real one's machine: a new one-time owner link
  revoke                     wipe every stored sign-in from the vault (the real one's, else dev's),
                             and print where to change each key at its service
  vault rotate               a new unlock key for the vault (the real one's, else dev's): every stored
                             sign-in is locked again with it
  rollback [--resume]        the real one back on the version before the last update, at once; the newer one is
                             held until --resume (the backup taken just before it is kept for a restore)
  safe [--off]               start with only the base pack, to get back in after a bad plugin
  key new <link> --name <n> [--days <n>]   a key for a script or device, tied to one agent link
                             made ahead (its id); shown once, ends after 90 days unless --days
  key vm <vm> [--days <n>]   a pass for one exe.dev VM: a link and a key named after it, and the exe.dev
                             command that keeps the key off the VM; shown once, ends after 365 days
  key list                   the keys and agent apps signed in as you, with their links
  key revoke <id>            end one key at once
  audit                      who and what can reach what: people, agent links, accounts and their hosts,
                             plugins, triggers and webhooks, with what is worth a second look

  deploy takes, for an agent to answer without questions:
    --where this|ssh:<user@host>   --reach private[:<address>[:<port>]]|public[:<domain>]
    --backups <folder>   --time-zone <Area/City>   the passphrase on standard input (--passphrase-stdin)
    --address <https://…>  for a private one behind the private network's own https: the address people use
    --image <registry/name>  where CI pushes the box (its :main is followed); from the repo's GitHub address if left out
    --database postgres|embedded  Postgres in its own box (the default), or the small shape: the embedded database
    --copies <n>   copies of Singular's box side by side on one Postgres (the web proxy spreads requests; default 1)
    Several on one machine: each takes its own port (--reach private:127.0.0.1:4102); a held one is refused.

  --json      answer in JSON
  --dry-run   say what would change on commands that support previews
  -v, --version   ${brand.name}'s version`

/** Every flag the command takes, and whether a value follows it. One list: the reader and the help agree. */
export const FLAGS: Record<string, boolean> = {
  json: false, "dry-run": false, version: false, help: false,
  "no-install": false, title: true,
  port: true, address: true, off: false, data: false,
  where: true, reach: true, backups: true, "time-zone": true, "passphrase-stdin": false, image: true, database: true, copies: true,
  name: true, days: true, check: false, "second-step": false, with: true, "before-update": false, resume: false,
  at: true, for: true, plugins: true, to: true, prefix: true, server: true,
  repo: true, workspace: true, skills: true, "shared-skills": true,
}
export { HELP }

export const COMMAND_FLAGS: Record<string, readonly string[]> = {
  new: ["no-install", "title", "with", "dry-run"],
  "plugin new": [], "plugin pin": [],
  enable: ["dry-run"], dev: ["port", "address"], check: [],
  call: ["at", "dry-run"],
  client: [], "client new": ["for", "plugins", "title", "dry-run"], "client list": [], "client types": [],
  "client offer": ["dry-run"], "client build": [], "client dev": ["port"],
  "app new": ["for", "plugins", "title", "dry-run"],
  login: [], logout: [], add: ["dry-run"], remove: ["data", "dry-run"], mcp: ["port"],
  deploy: ["where", "reach", "backups", "time-zone", "passphrase-stdin", "address", "image", "database", "copies", "dry-run"],
  backup: ["check", "before-update"], restore: ["check", "passphrase-stdin"],
  update: ["no-install", "dry-run"], rollback: ["resume", "dry-run"], "owner-link": [], revoke: ["dry-run"],
  safe: ["off", "port", "address"], start: [], migrate: ["second-step"], vault: [], "vault rotate": ["dry-run"],
  key: [], "key new": ["name", "days"], "key vm": ["days"], "key list": [], "key revoke": [], audit: [],
  owner: [], "owner new": ["title", "repo", "workspace", "skills", "shared-skills", "time-zone", "passphrase-stdin", "dry-run"],
  skills: [], "skills sync": ["at", "to", "prefix", "server", "dry-run"], "skills read": ["at"],
}

function commandHelp(command: string) {
  const word = command.split(" ")[0]!
  const details = HELP.split("\n")
  const lines: string[] = []
  for (const [i, line] of details.entries()) {
    if (!line.startsWith(`  ${command} `) && line !== `  ${command}`) continue
    lines.push(line)
    for (let j = i + 1; details[j]?.startsWith("    "); j++) lines.push(details[j]!)
  }
  const options = COMMAND_FLAGS[command] ?? COMMAND_FLAGS[word] ?? []
  return [`${brand.command} ${command}`, ...lines, "", ...[...options, "json", "help", "version"].map((flag) => `  --${flag}${FLAGS[flag] ? " <value>" : ""}`)].join("\n")
}

type Out = { json: boolean; print: (text: string) => void; data: (value: unknown) => void }

export async function main(argv: string[], io: { cwd?: string; write?: (s: string) => void } = {}): Promise<number> {
  const write = io.write ?? ((s: string) => void process.stdout.write(s))
  const cwd = io.cwd ?? process.cwd()
  // Node's own argument reader, from the one list of flags; a flag it does not know is kept, to be refused below.
  const options = Object.fromEntries(Object.entries(FLAGS).map(([k, v]) => [k, { type: v ? "string" : "boolean", ...(k === "version" ? { short: "v" } : {}) }] as const))
  const parse = (args: string[]) => parseArgs({ args, options, allowPositionals: true, strict: false, tokens: true })
  let parsed: ReturnType<typeof parse>
  try {
    parsed = parse(argv)
    if (parsed.positionals[0] === "key" && parsed.positionals[1] === "revoke") {
      // The sign-in engine uses 16 random bytes encoded as base64url for key IDs. A leading dash looks like an option.
      const revoke = parsed.tokens.filter((token) => token.kind === "positional")[1]!
      const operand = parsed.tokens.find((token) => {
        if (token.index <= revoke.index) return false
        return token.kind === "positional" || (token.kind === "option" && /^-[A-Za-z0-9_-]{21}$/.test(argv[token.index]!))
      })
      if (operand?.kind === "option") {
        parsed = parse(argv.toSpliced(operand.index, 1))
        parsed.positionals.splice(2, 0, argv[operand.index]!)
      }
    }
  } catch (e: any) {
    write(`✗ ${e?.message ?? e}\n`)
    return 1
  }
  const json = parsed.values.json === true
  const dryRun = parsed.values["dry-run"] === true
  const flags = new Map<string, string>()
  for (const [k, v] of Object.entries(parsed.values)) if (k !== "json" && k !== "dry-run" && v !== undefined && v !== false) flags.set(k, v === true ? "" : String(v))
  const args = parsed.positionals
  const out: Out = {
    json,
    print: (t) => {
      if (!json) write(t + "\n")
    },
    data: (v) => write(JSON.stringify(v, null, json ? undefined : 2) + "\n"),
  }
  const fail = (message: string, extra: Record<string, unknown> = {}) => {
    if (json) out.data({ ok: false, message, ...extra })
    else write(`✗ ${message}\n`)
    return 1
  }
  const [cmd, ...rest] = args
  const target = cmd === "help" ? rest[0] : cmd
  const sub = cmd === "help" ? rest[1] : rest[0]
  const combined = sub ? `${target} ${sub}` : ""
  const command = Object.hasOwn(COMMAND_FLAGS, combined) ? combined : target
  if (flags.has("version")) {
    const { version } = await import("./new.ts")
    return json ? (out.data({ version: version() }), 0) : (write(version() + "\n"), 0)
  }
  if (!cmd || cmd === "help" || flags.has("help")) {
    write((command && Object.hasOwn(COMMAND_FLAGS, command) ? commandHelp(command) : HELP) + "\n")
    return cmd || flags.has("help") ? 0 : 1
  }
  const allowed = command && Object.hasOwn(COMMAND_FLAGS, command) ? COMMAND_FLAGS[command] : undefined
  const odd = [...flags.keys()].filter((f) => !allowed?.includes(f))
  if (odd.length) return fail(`${odd.map((f) => "--" + f).join(", ")}: not something ${brand.command} ${cmd} takes. Run ${brand.command} ${command ?? cmd} --help for its options.`)
  if (dryRun && (!allowed?.includes("dry-run") || (cmd === "call" && flags.has("at")))) return fail(`${brand.command} ${command} does not take --dry-run for this operation. Run ${brand.command} ${command} --help for its options.`)
  const port = flags.get("port")
  if (flags.has("port") && (!port || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) return fail(`--port must be a whole number from 1 to 65535. For example, run ${brand.command} ${command} --port 4100.`)

  switch (cmd) {
    case "plugin": {
      const root = await repoRoot(cwd)
      if (!root || rest.length !== 2) return fail("In a Singular repo use plugin new <name> or plugin pin <folder>.")
      try {
        if (rest[0] === "pin") {
          const { snapshot } = await import("./runtime.ts")
          const { revision } = snapshot(path.resolve(cwd, rest[1]!), root, "application-v1", undefined, true)
          if (json) out.data({ revision })
          else out.print(revision)
        } else if (rest[0] === "new") {
          const { newPortablePlugin } = await import("./plugin-new.ts")
          const plugin = newPortablePlugin(root, rest[1]!)
          if (json) out.data({ plugin, runtime: "portable-v1" })
          else out.print(`Created ${plugin} with portable-v1.`)
        } else return fail("Use plugin new <name> or plugin pin <folder>.")
        return 0
      } catch (e: any) { return fail(e.message) }
    }
    case "new": {
      const { newRepo } = await import("./new.ts")
      try {
        const r = newRepo(rest[0], { cwd, dryRun, install: !flags.has("no-install"), title: flags.get("title") || undefined, with: flags.get("with")?.split(",").map((w) => w.trim()).filter(Boolean) })
        if (json) out.data(r)
        else if (r.ok) write(`✓ ${r.message}\n$ ${r.next}\n`)
        else write(`✗ ${r.message}\n`)
        return r.ok ? 0 : 1
      } catch (e: any) {
        return fail(`Could not make the project: ${e?.message ?? e}. Check that the folder is writable and run ${brand.command} new again.`)
      }
    }
    case "enable": {
      const root = await repoRoot(cwd)
      if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
      const { enableParts } = await import("./new.ts")
      const r = enableParts(root, rest, dryRun)
      if (json) out.data(r)
      else write(`${r.ok ? "✓" : "✗"} ${r.message}\n`)
      return r.ok ? 0 : 1
    }
    case "dev":
      return dev(cwd, out, flags, fail)
    case "check": {
      const root = await repoRoot(cwd)
      if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
      const { checkRepo } = await import("./inspect.ts")
      const r = await checkRepo(root, rest)
      if (json) out.data(r)
      else if (r.fatal) write(`✗ ${r.fatal}\n`)
      else {
        for (const p of r.plugins) {
          const own = p.checks ? ` · its own checks ${p.checks.ok ? "passed" : "failed"} (${p.checks.files} file${p.checks.files === 1 ? "" : "s"})` : ""
          write(`${p.ok ? "✓" : "✗"} ${p.name}${p.problems.length ? "" : " · manifest matches its code"}${own}\n`)
          for (const line of p.problems) write(`    ${line}\n`)
          if (p.missing.length) write(`    It names what is not here yet (it still loads): ${p.missing.join(", ")}\n`)
          for (const n of p.notes ?? []) write(`    Note: ${n}\n`)
          if (p.checks && !p.checks.ok) write(indent(p.checks.output.trim(), "    ") + "\n")
        }
        write(r.ok ? `✓ All ${r.plugins.length} plugins pass.\n` : `✗ ${r.plugins.filter((p) => !p.ok).length} of ${r.plugins.length} plugins fail. Fix the files listed above, then run ${brand.command} check again.\n`)
      }
      return r.ok ? 0 : 1
    }
    case "call":
      if (flags.has("at")) return callAtCmd(flags.get("at")!, rest, out, fail)
      return call(cwd, rest, out, dryRun, fail)
    case "client":
      return clientCmd(cwd, rest, out, flags, dryRun, fail)
    case "app": {
      const { STARTERS } = await import("./clients.ts")
      if (rest[0] !== "new" || !STARTERS.some((kind) => kind === rest[1])) return fail(`Pick a supported app: ${brand.command} app new <${STARTERS.join("|")}> <name>. For a system or connector, use ${brand.command} client new.`)
      return clientCmd(cwd, rest, out, flags, dryRun, fail)
    }
    case "login":
    case "logout":
      return loginCmd(cmd, rest, out, fail)
    case "skills":
      return skillsCmd(cwd, rest, out, flags, dryRun, fail)
    case "add":
    case "remove":
      return change(cmd, cwd, rest, out, dryRun, flags.has("data"), fail)
    case "mcp":
      return mcp(cwd, flags.get("port") ? Number(flags.get("port")) : undefined, fail)
    case "deploy":
      return deployCmd(cwd, out, flags, dryRun, fail)
    case "owner":
      if (rest[0] !== "new") return fail(`Use ${brand.command} owner new <name>. ${brand.command} owner-link is a new one-time owner link.`)
      return ownerNewCmd(cwd, rest[1], out, flags, dryRun, fail)
    case "backup":
    case "owner-link":
    case "restore":
    case "update":
    case "safe":
    case "rollback":
    case "revoke":
      return machineCmd(cmd, cwd, rest, out, flags, dryRun, fail)
    case "start":
      return startCmd(cwd, out, fail)
    case "migrate":
      return migrateCmd(cwd, out, fail, flags.has("second-step"))
    case "vault":
      if (rest[0] === "rotate") return machineCmd("vault-rotate", cwd, rest.slice(1), out, flags, dryRun, fail)
      return vaultCmd(out, fail)
    case "key":
      return keyCmd(cwd, rest, out, flags, fail)
    case "audit": {
      const root = await repoRoot(cwd)
      if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
      // The real one when there is one (in its box); else this repo's dev copy.
      const real = await (await import("./machine.ts")).auditDeployed(root)
      let report: any
      if (real) {
        if (!real.ok) return fail(real.message)
        const { ok: _ok, message: _m, ...rest } = real
        report = rest
      } else {
        const answer = await ask(root, { machine: "audit" })
        if ("fatal" in answer && answer.fatal) return fail(answer.fatal as string)
        if (!answer.ok) return fail(`${answer.error}: ${answer.message}`)
        report = answer.result
      }
      if (out.json) out.data({ ok: true, ...report })
      else for (const l of (await import("./audit.ts")).auditText(report)) out.print(l)
      return 0
    }
    default:
      return fail(`"${cmd}" is not a ${brand.command} command (it has: new, enable, dev, check, call, client, login, logout, add, remove, mcp, deploy, backup, restore, migrate, update, rollback, owner-link, revoke, vault, safe, key, audit).  ${brand.command} help lists each.`)
  }
}

async function repoRoot(cwd: string): Promise<string | undefined> {
  const { findRoot } = await import("./check.ts")
  try {
    return findRoot(cwd)
  } catch {
    return undefined
  }
}

async function dev(cwd: string, out: Out, flags: Map<string, string>, fail: (m: string) => number): Promise<number> {
  const root = await repoRoot(cwd)
  if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
  const { startDev, setOutsideAddress } = await import("./dev.ts")
  if (flags.has("address")) {
    try {
      setOutsideAddress(root, flags.get("address")!)
    } catch (e: any) {
      return fail(e.message)
    }
  }
  const line = (p: { name: string; state: string; problem?: string; missing: string[] }) =>
    p.state === "running" ? `✓ ${p.name}${p.missing.length ? ` · names what is not here yet: ${p.missing.join(", ")}` : ""}` : `✗ ${p.name} · ${p.problem}`
  let s: Awaited<ReturnType<typeof startDev>>
  try {
    s = await startDev(root, {
      safe: flags.has("safe"),
      port: flags.get("port") ? Number(flags.get("port")) : undefined,
      log: (e) => {
        if (out.json) return out.data(e)
        if (e.event === "reloaded") {
          const p = e.plugin as any
          out.print(`${line(p)} · ${e.added ? "added" : `reloaded in ${e.ms} ms`}`)
        } else if (e.event === "restarted") {
          if (e.fatal) out.print(`✗ ${e.fatal}`)
          else for (const p of e.plugins as any[]) out.print(line(p))
        } else if (e.event === "restarting") out.print(`… ${e.why}: starting again`)
        else if (e.event === "log") out.print(String(e.line))
      },
    })
  } catch (e: any) {
    return fail(e.message)
  }
  const plugins = s.loader.plugins()
  if (out.json) out.data({ event: "ready", name: s.loader.config.name, mode: "dev", address: s.address, local: s.local, as: "owner", plugins })
  else {
    const where = s.address === s.local ? `${s.address} (this computer only)` : `${s.local} on this computer · links say ${s.address}`
    out.print(`✓ ${s.loader.config.name} · dev${s.loader.safe ? " · the safe start: only the base pack" : ""} · ${where} · test data · you are the owner`)
    for (const p of plugins) out.print(line(p))
    if (!plugins.some((p) => p.from === "repo")) out.print(`No plugins of your own yet: ask your agent for one. It goes in plugins/<name>/.`)
    out.print(`Watching ${path.relative(process.cwd(), root) || "this repo"}: a saved file reloads its plugin. Ctrl-C stops.`)
  }
  await new Promise<void>((resolve) => {
    const done = () => resolve()
    process.once("SIGINT", done)
    process.once("SIGTERM", done)
  })
  await s.stop()
  return 0
}

async function call(cwd: string, rest: string[], out: Out, dryRun: boolean, fail: (m: string, extra?: Record<string, unknown>) => number): Promise<number> {
  const root = await repoRoot(cwd)
  if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
  const [tool, raw] = rest
  let input: unknown = undefined
  if (raw !== undefined) {
    try {
      input = JSON.parse(raw)
    } catch {
      return fail(`The input must be JSON, like '{"text":"Hi"}'.`, { error: "bad_input" })
    }
  }
  const body = { tool: tool ?? "", input, dryRun, list: !tool }
  const answer = await ask(root, body)
  if ("fatal" in answer) return fail(answer.fatal as string)
  if (out.json) out.data(answer)
  else if (answer.tools) {
    const tools = answer.tools as { name: string; does: string; about: string }[]
    if (!tools.length) out.print("No tools here yet.")
    for (const t of tools) out.print(`${t.name.padEnd(28)} ${t.does.padEnd(7)} ${t.about}`)
  } else if (answer.ok) out.data(answer.result)
  else out.print(`✗ ${answer.error}: ${answer.message}`)
  return answer.ok ? 0 : 1
}

/** singular client …: a client's folder, its types, its powers, its build. */
async function clientCmd(cwd: string, rest: string[], out: Out, flags: Map<string, string>, dryRun: boolean, fail: (m: string, extra?: Record<string, unknown>) => number): Promise<number> {
  const root = await repoRoot(cwd)
  if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
  const m = await import("./client-new.ts")
  const [what, a, b] = rest
  const done = (r: { ok: boolean; message: string; [k: string]: unknown }) => {
    if (out.json) out.data(r)
    else out.print(`${r.ok ? "✓" : "✗"} ${r.message}`)
    return r.ok ? 0 : 1
  }
  switch (what) {
    case "new":
      return done(m.clientNew(root, a, b, { for: flags.get("for"), plugins: flags.get("plugins")?.split(",").map((x) => x.trim()).filter(Boolean), title: flags.get("title"), dryRun }))
    case "list": {
      const r = m.clientList(root)
      if (out.json) return out.data({ ok: true, ...r }), 0
      if (!r.clients.length) out.print(`No clients yet: ${brand.command} client new <kind> <name>.`)
      for (const c of r.clients) out.print(`${c.name.padEnd(24)} ${c.kind.padEnd(12)} for ${c.for.padEnd(8)} signs in by ${c.signsInBy}`)
      for (const p of r.problems) out.print(`✗ ${p.problem}`)
      return r.problems.length ? 1 : 0
    }
    case "types": {
      const r = await m.clientTypesFor(root, a)
      return done({ ok: true, message: r.changed.length ? `Wrote ${r.changed.join(", ")}.` : `Each client's types are up to date (${r.clients.length}).`, ...r })
    }
    case "offer":
      return done(m.clientOffer(root, a, b, dryRun))
    case "build":
      try {
        return done(await m.clientBuild(root, a, (l) => out.print(l)))
      } catch (e: any) {
        return fail(`The build failed: ${e?.message ?? e}`)
      }
    case "dev": {
      const port = Number(flags.get("port") ?? 4100)
      const r = m.clientDev(root, a, `http://127.0.0.1:${port}`)
      if (!r.ok || !r.child) return done(r)
      out.print(`✓ ${r.message} (stop with Ctrl-C; dev itself runs with ${brand.command} dev)`)
      return new Promise((res) => r.child!.on("exit", (code) => res(code ?? 0)))
    }
    default:
      return fail(`${brand.command} client new|list|types|offer|build|dev (${brand.command} help says each).`)
  }
}

/** singular login|logout <address>: this computer's sign-in to a Singular elsewhere. */
async function loginCmd(cmd: "login" | "logout", rest: string[], out: Out, fail: (m: string, extra?: Record<string, unknown>) => number): Promise<number> {
  const m = await import("./login.ts")
  const [address] = rest
  if (!address) return fail(`${brand.command} ${cmd} <address>, like https://acme.com.`)
  try {
    if (cmd === "logout") {
      const r = await m.logout(address)
      if (out.json) out.data({ ok: true, ...r })
      else out.print(r.was ? `✓ Signed out of ${r.address}.` : `This computer was not signed in to ${r.address}.`)
      return 0
    }
    const r = await m.login(address, {
      show: (code, url) => {
        if (out.json) out.data({ code, url })
        else out.print(`Open ${url} and check the code is ${code}. Waiting…`)
      },
    })
    if (out.json) out.data({ ok: true, ...r })
    else out.print(`✓ Signed in to ${r.address}. Now: ${brand.command} call --at ${r.address} <plugin.tool> '{…}'`)
    return 0
  } catch (e: any) {
    return fail(e?.message ?? String(e))
  }
}

/** singular skills sync|read: the skills a Singular serves, as pointer skills on this computer, or one whole. */
async function skillsCmd(cwd: string, rest: string[], out: Out, flags: Map<string, string>, dryRun: boolean, fail: (m: string, extra?: Record<string, unknown>) => number): Promise<number> {
  const [what, name] = rest
  if (what !== "sync" && what !== "read") return fail(`Use ${brand.command} skills sync [--to <folder>] [--at <address>], or ${brand.command} skills read <name> [--at <address>].`)
  if (what === "read" && !name) return fail(`Name the skill: ${brand.command} skills read <name>.`)
  const input = what === "read" ? { read: name } : {}
  let r: Record<string, any>
  const given = flags.get("at")
  const at = given && (/^https?:\/\//.test(given) ? given : `https://${given}`)
  if (at) {
    // Signed in here (login): as the person. Else through its /mcp as it is, for an exe.dev integration that adds the pass.
    const login = await import("./login.ts")
    let address: string
    try {
      address = login.addressOf(at)
    } catch (e: any) {
      return fail(e.message)
    }
    const known = login.logins().some((l) => l.address === address)
    try {
      r = known ? await login.callAt(at, "agent.skills", input) : await (await import("./skills-sync.ts")).skillsOverMcp(at.replace(/\/+$/, ""), input)
    } catch (e: any) {
      return fail(`Could not reach ${at}: ${e?.message ?? e}`)
    }
    // The pointers say the address that works from this computer.
    if (r.ok && what === "sync") r.result = { ...r.result, address: known ? address : at.replace(/\/+$/, "").replace(/\/mcp(\/l\/[^/]+)?$/, "") }
  } else {
    const root = await repoRoot(cwd)
    if (!root) return fail(`There is no ${brand.config} here or above: run it in the repo, or give --at <address> (after ${brand.command} login <address>).`)
    r = (await ask(root, { tool: "agent.skills", input, dryRun: false, list: false })) as Record<string, any>
    if ("fatal" in r) return fail(r.fatal as string)
  }
  if (!r.ok) return fail(`${r.error}: ${r.message}`, { error: r.error })
  if (what === "read") {
    if (out.json) out.data(r.result)
    else out.print(r.result?.text ?? "")
    return 0
  }
  const { defaultTo, syncPointers } = await import("./skills-sync.ts")
  try {
    const s = syncPointers(r.result, { to: flags.get("to") || defaultTo(), prefix: flags.get("prefix"), server: flags.get("server"), dryRun })
    if (out.json) out.data(s)
    else out.print(`✓ ${s.message}`)
    return 0
  } catch (e: any) {
    return fail(e?.message ?? String(e))
  }
}

/** singular call --at <address> <plugin.tool> [json]. */
async function callAtCmd(at: string, rest: string[], out: Out, fail: (m: string, extra?: Record<string, unknown>) => number): Promise<number> {
  const [tool, raw] = rest
  if (!tool) return fail(`${brand.command} call --at ${at} <plugin.tool> '{…}'`)
  let input: unknown
  if (raw !== undefined)
    try {
      input = JSON.parse(raw)
    } catch {
      return fail(`The input must be JSON, like '{"text":"Hi"}'.`, { error: "bad_input" })
    }
  try {
    const r = await (await import("./login.ts")).callAt(at, tool, input)
    if (out.json) out.data(r)
    else if (r.ok) out.data(r.result)
    else out.print(`✗ ${r.error}: ${r.message}`)
    return r.ok ? 0 : 1
  } catch (e: any) {
    return fail(e?.message ?? String(e))
  }
}

/** singular key new|list|revoke: keys for scripts and devices, each tied to one agent link. */
async function keyCmd(cwd: string, rest: string[], out: Out, flags: Map<string, string>, fail: (m: string, extra?: Record<string, unknown>) => number): Promise<number> {
  const root = await repoRoot(cwd)
  if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
  const [what, arg] = rest
  let body: { tool: string; input: unknown }
  if (what === "new") {
    if (!arg) return fail(`A key is always tied to an agent link made ahead: ${brand.command} key new <link id> --name <what uses it>. Make the link with agent.make_link.`)
    body = { tool: "agent.make_key", input: { link: arg, name: flags.get("name") ?? "", ...(flags.get("days") ? { days: Number(flags.get("days")) } : {}) } }
  } else if (what === "vm") {
    if (!arg) return fail(`Say which VM, by its exe.dev name: ${brand.command} key vm <vm> [--days 365].`)
    body = { tool: "agent.make_pass", input: { vm: arg, ...(flags.get("days") ? { days: Number(flags.get("days")) } : {}) } }
  } else if (what === "list") body = { tool: "agent.connections", input: {} }
  else if (what === "revoke") {
    if (!arg) return fail(`Say which key: ${brand.command} key revoke <id> (key list shows them).`)
    body = { tool: "agent.revoke", input: { connection: arg } }
  } else return fail(`${brand.command} key new <link id> --name <n>, key vm <vm>, key list, or key revoke <id>.`)
  const { inBox, inDeployed } = await import("./machine.ts")
  const { readDeployed } = await import("./deploy.ts")
  const deployed = inBox() ? undefined : readDeployed(root)
  const remoteArgs = what === "revoke" && arg
    ? ["key", "revoke", "--", arg]
    : ["key", ...rest, ...(flags.has("name") ? ["--name", flags.get("name")!] : []), ...(flags.has("days") ? ["--days", flags.get("days")!] : [])]
  const result = deployed ? await inDeployed(deployed, remoteArgs) : undefined
  if (result?.ok === false) return fail(result.message)
  const answer = result ? { ok: true, result } : await ask(root, body, inBox())
  if ("fatal" in answer) return fail(answer.fatal as string)
  if (!answer.ok) return fail(`${answer.error}: ${answer.message}`, { error: answer.error })
  const r = answer.result as any
  if (out.json) out.data(r)
  else if (what === "new") {
    out.print(`✓ The key "${flags.get("name")}", through the link "${r.link}", ends ${r.endsAt.slice(0, 10)}. Shown once:`)
    out.print(`  ${r.key}`)
    out.print(`Send it as Authorization: Bearer <key> to ${r.address}`)
  } else if (what === "vm") {
    out.print(`✓ A pass for the VM "${arg}" (its own agent link), ends ${r.endsAt.slice(0, 10)}. Shown once.`)
    out.print(`1. On a computer that reaches exe.dev over ssh, keep it in exe.dev (the VM never holds it):`)
    out.print(`  ${r.exe}`)
    out.print(`2. On the VM:`)
    out.print(`  ${r.claude}`)
    out.print(`To end it: ${brand.command} key revoke ${r.keyId}, or revoke the link "${arg}" in Settings, You.`)
  } else if (what === "list") {
    for (const c of r.connected) out.print(`${c.id.padEnd(14)} ${c.app} · ${c.link} · ${c.reaches}`)
    if (!r.connected.length) out.print("No keys or agent apps yet.")
  } else out.print(`✓ Ended ${arg}.`)
  return 0
}

type Answer = { ok: boolean; result?: unknown; error?: string; message?: string; detail?: unknown; tools?: unknown; waiting?: unknown; fatal?: string }

/** Ask the running copy, or open a dev copy for commands that can run offline. */
async function ask(root: string, body: Parameters<typeof import("./dev.ts").commandCall>[1], needsRunning = false): Promise<Answer> {
  const { findRunning, commandCall } = await import("./dev.ts")
  const running = findRunning(root)
  let answer: Answer
  if (running) {
    // The running copy holds the database: ask it.
    try {
      const r = await fetch(`http://127.0.0.1:${running.port}/_${brand.command}/call`, { method: "POST", headers: { "x-key": running.key, "content-type": "application/json" }, body: JSON.stringify(body) })
      answer = (await r.json()) as any
    } catch (e: any) {
      return { ok: false, fatal: `The copy running here (process ${running.pid}) did not answer: ${e.message}` }
    }
  } else {
    if (needsRunning) return { ok: false, fatal: `${brand.name} is not running on this server.` }
    const { Loader } = await import("./loader.ts")
    const loader = new Loader(root, { mode: "dev", log: () => {} })
    try {
      const r = await loader.start()
      if (!r.ok) return { ok: false, fatal: r.fatal! }
      answer = await commandCall(loader, body)
    } catch (e: any) {
      answer = e?.name === "Refusal" ? { ok: false, error: e.code, message: e.message, detail: e.detail } : { ok: false, error: "failed", message: String(e?.message ?? e) }
    } finally {
      await loader.stop()
    }
  }
  return answer
}

/** singular add and remove: the Plugins plugin's own tools, as the person on the machine. */
async function change(cmd: "add" | "remove", cwd: string, rest: string[], out: Out, dryRun: boolean, data: boolean, fail: (m: string, extra?: Record<string, unknown>) => number): Promise<number> {
  const root = await repoRoot(cwd)
  if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
  const [what] = rest
  if (!what) return fail(cmd === "add" ? `Say what to add: ${brand.command} add owner/repo (or owner/repo/folder, with @branch or @tag).` : `Say which plugin to remove: ${brand.command} remove <plugin>.`)
  const body =
    cmd === "add"
      ? dryRun
        ? { tool: "plugins.look", input: { repo: what } }
        : { tool: "plugins.add", input: { repo: what } }
      : { tool: "plugins.remove", input: { plugin: what, data }, dryRun }
  const answer = await ask(root, body)
  if ("fatal" in answer && answer.fatal) return fail(answer.fatal)
  if (out.json) {
    out.data(answer)
    return answer.ok ? 0 : 1
  }
  if (!answer.ok) {
    out.print(`✗ ${answer.error}: ${answer.message}`)
    for (const l of ((answer.detail as any)?.lines ?? []) as string[]) out.print(`    ${l}`)
    return 1
  }
  const r = answer.result as any
  if (cmd === "add" && dryRun) {
    out.print(`Would add from ${r.from}, pinned to ${String(r.commit).slice(0, 7)}${r.pack ? ` (the pack ${r.pack.title || r.repo})` : ""}:`)
    for (const p of r.plugins) out.print(`  ${p.name.padEnd(20)} ${p.title}: ${p.about} · ${p.parts} · reaches ${p.reaches}${p.here === "taken" ? " · a plugin here has this name already" : p.here === "update" ? " · here already: would update it" : ""}`)
  } else if (r?.wouldRun) out.print(`Would remove ${what}${data ? ", with its data and files" : "; its data would stay"}. Nothing changed.`)
  else {
    out.print(`✓ ${r.message}`)
    for (const p of r.added ?? []) out.print(`  ${p.state === "running" ? "✓" : "✗"} ${p.name}${p.problem ? ` · ${p.problem}` : ""}`)
  }
  return 0
}

/**
 * The agent connection on standard input and output (the MCP SDK's stdio transport), as the person on the machine.
 * There is one copy of a repo's Singular at a time, so every connection sees the same data and drafts: messages go,
 * both ways, to the dev running for this repo (the SDK's Streamable HTTP, on 127.0.0.1 with its key); when none runs,
 * this command starts dev itself (watching the repo, as dev does) and keeps it until its agent app ends the connection.
 */
async function mcp(cwd: string, port: number | undefined, fail: (m: string) => number): Promise<number> {
  const root = await repoRoot(cwd)
  if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
  const { findRunning, startDev } = await import("./dev.ts")
  const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js")
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js")
  let own: Awaited<ReturnType<typeof startDev>> | undefined
  let running = findRunning(root)
  if (!running || running.pid === process.pid) {
    try {
      own = await startDev(root, { by: "mcp", port, log: (e) => (e.event === "log" ? process.stderr.write(String(e.line) + "\n") : undefined) })
    } catch (e: any) {
      return fail(`${brand.name} did not start here: ${e?.message ?? e}`)
    }
    process.stderr.write(`${brand.name} dev, started by the agent connection: ${own.address}\n`)
    running = findRunning(root)!
  }
  const local = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${running.port}/_${brand.command}/mcp`), { requestInit: { headers: { "x-key": running.key } } })
  const stdio = new StdioServerTransport()
  // Both ways: the agent app's messages to Singular, Singular's (answers, and its own questions) back. When the app
  // closes its side, every request it sent is still answered first.
  const open = new Set<unknown>()
  let settle = () => {}
  const ended = new Promise<void>((resolve) => {
    stdio.onclose = () => resolve()
    process.stdin.once("end", () => resolve())
  })
  stdio.onmessage = (m: any) => {
    if (m?.method && m.id !== undefined) open.add(m.id)
    void local.send(m).catch((e: any) => {
      if (m?.method && m.id !== undefined) void back({ jsonrpc: "2.0", id: m.id, error: { code: -32603, message: `${brand.name} did not answer: ${e?.message ?? e}` } })
    })
  }
  const back = async (m: any) => {
    await stdio.send(m).catch(() => {})
    if (!m?.method && m?.id !== undefined && open.delete(m.id) && !open.size) settle()
  }
  local.onmessage = (m: any) => void back(m)
  const done = ended.then(() => (open.size ? new Promise<void>((r) => (settle = r)) : undefined))
  // Stopped by its agent app: let go of the data cleanly first.
  const bye = () => void (own?.stop() ?? Promise.resolve()).finally(() => process.exit(0))
  process.once("SIGTERM", bye)
  process.once("SIGINT", bye)
  await local.start()
  await stdio.start()
  await done
  process.off("SIGTERM", bye)
  process.off("SIGINT", bye)
  await local.close().catch(() => {})
  await own?.stop()
  return 0
}

/** Read one line; hidden for a passphrase. Undefined when nobody is at a terminal. */
async function prompt(question: string, opts: { hidden?: boolean; fallback?: string } = {}): Promise<string | undefined> {
  if (!process.stdin.isTTY) return undefined
  const { createInterface } = await import("node:readline")
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
  if (opts.hidden) (rl as any)._writeToOutput = (s: string) => void (s.includes(question) ? process.stdout.write(s) : s === "\r\n" || s === "\n" ? process.stdout.write("\n") : null)
  const answer = await new Promise<string>((resolve) => rl.question(question + (opts.fallback ? ` (${opts.fallback}) ` : " "), resolve))
  rl.close()
  return answer.trim() || opts.fallback
}

async function stdinText(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(c as Buffer)
  return Buffer.concat(chunks).toString("utf8").split(/\r?\n/)[0] ?? ""
}

async function ownerNewCmd(cwd: string, name: string | undefined, out: Out, flags: Map<string, string>, dryRun: boolean, fail: (m: string, extra?: Record<string, unknown>) => number): Promise<number> {
  const o = await import("./owner-new.ts")
  const { titleOf } = await import("./new.ts")
  const ask = !out.json && !flags.has("passphrase-stdin")
  if (!name && ask) name = await prompt("The new repo's name, lower case letters, digits and dashes (like acme):")
  if (!name || !/^[a-z][a-z0-9-]*$/.test(name)) return fail(`Say what to call it, in lower case letters, digits and dashes: ${brand.command} owner new acme.`)
  const login = flags.has("repo") ? undefined : await o.githubLogin(o.realRun)
  const pick = async (flag: string, question: string, fallback?: string) => flags.get(flag) || (ask ? await prompt(question, fallback ? { fallback } : {}) : fallback)
  const title = (await pick("title", "The owner's name, as the app shows it:", titleOf(name)))!
  const repo = await pick("repo", "The new repo on GitHub (owner/name):", login ? `${login}/${name}` : undefined)
  const workspace = await pick("workspace", "The Railway workspace it goes in (its name or id):")
  const skills = await pick("skills", "The owner's own skills repo (owner/name; made private when it is not there):", repo ? `${repo}-skills` : undefined)
  const shared = flags.has("shared-skills") ? flags.get("shared-skills")! : ask ? ((await prompt("General skills repos every owner gets (owner/name, comma-separated; none: leave empty):")) ?? "") : ""
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  const timeZone = (await pick("time-zone", "The owner's time zone:", zone))!
  const passphrase = dryRun ? "-".repeat(12) : process.env.SINGULAR_BACKUP_PASSPHRASE || (flags.has("passphrase-stdin") ? await stdinText() : ask ? await prompt("A passphrase that locks every backup (at least 12 characters; keep it in the owner's password manager):", { hidden: true }) : undefined)
  const answers = { name, title, repo: repo ?? "", workspace: workspace ?? "", skills: skills ?? "", shared: shared.split(",").map((s) => s.trim()).filter(Boolean), timeZone, passphrase: passphrase ?? "" }
  const bad = o.checkAnswers(answers)
  if (bad.length) return fail(`owner new needs: ${bad.join("; ")}.`, { error: "bad_input", missing: bad })
  const r = await o.ownerNew(answers, { cwd, dryRun, say: (l) => out.print(l) })
  if (out.json) {
    out.data(r)
    return r.ok ? 0 : 1
  }
  if (!r.ok) return fail(r.message)
  out.print(`\n✓ ${r.message}`)
  if (r.ownerLink) out.print(`Owner link (works once, for 30 minutes; the owner opens it to become the owner):\n  ${r.ownerLink}`)
  if (r.mcp) out.print(`Agents connect to: ${r.mcp}`)
  if (r.skillSources) out.print(`Skill sources: ${r.skillSources.split(",").join(", ")}`)
  for (const n of r.next ?? []) out.print(`· ${n}`)
  return 0
}

async function deployCmd(cwd: string, out: Out, flags: Map<string, string>, dryRun: boolean, fail: (m: string, extra?: Record<string, unknown>) => number): Promise<number> {
  const root = await repoRoot(cwd)
  if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
  const { deploy, DeployError, privateAddress } = await import("./deploy.ts")
  const ask = !out.json && !dryRun
  const missing: string[] = []
  // Where.
  const whereText = flags.get("where") || (ask ? await prompt("Where should the real one run? this (this machine), or ssh:<user@host> (another machine you can reach):", { fallback: "this" }) : undefined)
  if (!whereText) missing.push("--where this|ssh:<user@host>")
  // Who can reach it.
  const priv = privateAddress()
  const reachText = flags.get("reach") || (ask ? await prompt(`Who can reach it? private (${priv ?? "this machine's private address"}, browsers on your own network) or public:<domain> (gets a certificate by itself). Chat apps on a phone, the installed app and nudges need public:`, { fallback: "private" }) : undefined)
  if (!reachText) missing.push("--reach private|public:<domain>")
  const backups = flags.get("backups") || (ask ? await prompt("Which folder do backups go to? Best on another disk:", { fallback: "~/" + brand.command + "-backups" }) : undefined)
  if (!backups) missing.push("--backups <folder>")
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  const timeZone = flags.get("time-zone") || (ask ? await prompt("The business's time zone:", { fallback: zone }) : zone)!
  const passphrase = dryRun ? undefined : process.env.SINGULAR_BACKUP_PASSPHRASE || (flags.has("passphrase-stdin") ? await stdinText() : ask ? await prompt("A passphrase that locks every backup (at least 12 characters; keep it safe):", { hidden: true }) : undefined)
  if (!passphrase && !dryRun) missing.push("the backup passphrase on standard input with --passphrase-stdin")
  if (missing.length) return fail(`deploy needs to know: ${missing.join("; ")}.`, { error: "bad_input", missing })
  let where: import("./deploy.ts").Where
  if (whereText === "this") where = { kind: "this" }
  else if (whereText!.startsWith("ssh:") && whereText!.length > 4) where = { kind: "ssh", target: whereText!.slice(4) }
  else return fail(`--where is this or ssh:<user@host>: not "${whereText}".`)
  let reach: import("./deploy.ts").Reach
  if (reachText!.startsWith("public:")) reach = { kind: "public", domain: reachText!.slice(7) }
  else if (reachText === "private" || reachText!.startsWith("private:")) {
    const [, addr, port] = reachText!.split(":")
    const address = addr || (where.kind === "this" ? priv : undefined)
    if (!address) return fail(`Say the machine's private address: --reach private:<address>.`)
    if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) return fail("The private port must be a whole number from 1 to 65535.")
    reach = { kind: "private", address, port: Number(port || 80), ...(flags.get("address") ? { https: flags.get("address")! } : {}) }
  } else return fail(`--reach is private, private:<address>[:<port>] or public:<domain>: not "${reachText}".`)
  try {
    const database = flags.get("database") ?? "postgres"
    if (database !== "postgres" && database !== "embedded") return fail(`--database is postgres or embedded: not "${database}".`)
    const copies = Number(flags.get("copies") ?? 1)
    if (!Number.isInteger(copies) || copies < 1 || copies > 8) return fail(`--copies is how many copies of Singular's box run side by side, 1 to 8: not "${flags.get("copies")}".`)
    if (copies > 1 && database !== "postgres") return fail("Two or more copies share one database: --database postgres (the embedded one is one copy's own).")
    const r = await deploy(root, { where, reach, backups: backups!, timeZone, passphrase: passphrase ?? "", ...(flags.get("image") ? { image: flags.get("image")! } : {}), database, copies }, { dryRun, log: (l) => out.print(l) })
    if (out.json) out.data(r)
    else {
      if (r.dryRun) {
        out.print(r.message)
        for (const s of r.steps) out.print(`  · ${s.step}`)
      } else {
        out.print(`\n✓ ${r.message}`)
        if (r.ownerLink) out.print(`Owner link (works once, for 30 minutes; open it to become the owner):\n  ${r.ownerLink}`)
      }
      for (const n of r.notes) out.print(`· ${n}`)
    }
    return 0
  } catch (e: any) {
    return fail(e instanceof DeployError ? e.message : `deploy failed: ${e?.message ?? e}`)
  }
}

async function machineCmd(cmd: string, cwd: string, rest: string[], out: Out, flags: Map<string, string>, dryRun: boolean, fail: (m: string, extra?: Record<string, unknown>) => number): Promise<number> {
  const m = await import("./machine.ts")
  const root = m.inBox() ? cwd : await repoRoot(cwd)
  if (!root) return fail(`There is no ${brand.config} here or above. Start a repo with: ${brand.command} new <name>`)
  let r: import("./machine.ts").MachineAnswer
  if (cmd === "backup") r = await m.backupCommand(root, { check: flags.has("check"), beforeUpdate: flags.has("before-update") })
  else if (cmd === "owner-link") r = await m.ownerLinkCommand(root)
  else if (cmd === "restore") r = await m.restoreCommand(root, rest[0], flags.has("passphrase-stdin") ? await stdinText() : undefined, { check: flags.has("check") })
  else if (cmd === "update") r = await m.updateCommand(root, rest[0], { dryRun, install: !flags.has("no-install") })
  else if (cmd === "revoke") r = await m.revokeCommand(root, { dryRun })
  else if (cmd === "rollback") r = await m.rollbackCommand(root, { resume: flags.has("resume"), dryRun })
  else if (cmd === "vault-rotate") r = await m.rotateCommand(root, { dryRun })
  else {
    const { readDeployed } = await import("./deploy.ts")
    const d = readDeployed(root)
    if (d) r = await m.safeDeployed(d, !flags.has("off"))
    else if (flags.has("off")) r = { ok: true, message: `In dev the safe start ends when it stops: ${brand.command} dev starts with every plugin.` }
    else return dev(cwd, out, new Map([...flags, ["safe", ""]]), fail)
  }
  if (out.json) out.data(r)
  else {
    out.print(`${r.ok ? "✓" : "✗"} ${r.message}`)
    if (cmd === "owner-link" && r.ok) out.print(`  ${r.link}`)
    if (cmd === "revoke" && r.ok) for (const a of (r.accounts ?? []) as { title: string; where: string; forWhom: string }[]) out.print(`  ${a.title} (for ${a.forWhom}): ${a.where}`)
  }
  return r.ok ? 0 : 1
}

/**
 * singular migrate: the host's step before a new version takes over. Every plugin's migrations run on the real
 * database and every plugin must load; anything else fails it, and the host keeps the old version running.
 */
async function migrateCmd(cwd: string, out: Out, fail: (m: string) => number, second: boolean): Promise<number> {
  const root = await repoRoot(cwd)
  if (!root) return fail(`There is no ${brand.config} here or above.`)
  if (!process.env.DATABASE_URL) return fail("migrate runs on the real database: DATABASE_URL is not set.")
  const fs = await import("node:fs")
  const os = await import("node:os")
  const { Loader } = await import("./loader.ts")
  process.env.SINGULAR_CANDIDATE = "1"
  if (second) process.env.SINGULAR_APPLY_SECOND_STEP = "1"
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `${brand.command}-migrate-`))
  const loader = new Loader(root, { mode: "real", dataDir, log: (l) => out.print(`  ${l}`) })
  try {
    const r = await loader.start()
    if (!r.ok) return fail(`It does not start: ${r.fatal}`)
    const failed = loader.plugins().filter((p) => p.state === "failed")
    if (out.json) out.data({ ok: !failed.length, plugins: loader.plugins().map(({ name, state, problem }) => ({ name, state, ...(problem ? { problem } : {}) })) })
    for (const p of failed) out.print(`✗ ${p.name}: ${p.problem}`)
    if (failed.length) return out.json ? 1 : fail(`${failed.length} plugin${failed.length === 1 ? "" : "s"} did not load: the old version keeps running.`)
    out.print(`✓ ${second ? "All" : "First-step"} migrations ran and all ${loader.plugins().length} plugins load.`)
    return 0
  } finally {
    await loader.stop()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
}

async function startCmd(cwd: string, out: Out, fail: (m: string) => number): Promise<number> {
  const { startCommand } = await import("./machine.ts")
  let s: Awaited<ReturnType<typeof startCommand>>
  const log = (await import("./logline.ts")).realLog((l) => out.print(l), brand.command)
  // The last line of defence: a promise nobody waited on is an error line and an alert, and the app keeps running;
  // an exception nobody caught is the same, then the box stops and its restart policy starts it again.
  const { alertOut } = await import("./alert.ts")
  process.on("unhandledRejection", (e: any) => {
    log(`a promise failed with nobody waiting on it: ${e?.stack ?? e}`, "error")
    void alertOut({ title: "A promise failed with nobody waiting on it", detail: String(e?.message ?? e), source: brand.command })
  })
  process.on("uncaughtException", (e: any) => {
    log(`stopped by an error nobody caught: ${e?.stack ?? e}`, "error")
    void alertOut({ title: "Stopped by an error nobody caught", detail: String(e?.message ?? e), source: brand.command }).finally(() => process.exit(1))
    setTimeout(() => process.exit(1), 5000).unref()
  })
  try {
    s = await startCommand(cwd, log)
  } catch (e: any) {
    return fail(e.message)
  }
  out.print(`✓ ${brand.name} runs${process.env.SINGULAR_SAFE ? " in the safe start: only the base pack" : ""} · ${s.address}`)
  await new Promise<void>((resolve) => {
    process.once("SIGINT", () => resolve())
    process.once("SIGTERM", () => resolve())
  })
  // The requests under way get 20 seconds to finish (the box's stop waits 30 before it kills).
  await s.stop(20_000)
  return 0
}

async function vaultCmd(out: Out, fail: (m: string) => number): Promise<number> {
  const { vaultCommand } = await import("./machine.ts")
  let v: Awaited<ReturnType<typeof vaultCommand>>
  try {
    v = await vaultCommand((await import("./logline.ts")).realLog((l) => out.print(l), "vault"))
  } catch (e: any) {
    return fail(e.message)
  }
  await new Promise<void>((resolve) => {
    process.once("SIGINT", () => resolve())
    process.once("SIGTERM", () => resolve())
  })
  await v.close()
  return 0
}

function indent(text: string, pad: string) {
  return text
    .split("\n")
    .map((l) => pad + l)
    .join("\n")
}
