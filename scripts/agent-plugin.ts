// The agent plugin: written once in the shared format (Agent Plugins 1.0: plugin.json, mcp.json and skills/ at the
// repo's root), and repacked here for the agent apps that use their own (.claude-plugin/, .codex-plugin/, .mcp.json).
//
//   node --import ./packages/singular/src/register.js scripts/agent-plugin.ts           write the repacked files
//   … scripts/agent-plugin.ts --check                                                   say whether they match
//   … scripts/agent-plugin.ts --address https://acme.example --out <folder>            a copy for one business,
//       its connection pointed at that Singular's own address, for a team to set as installed for everyone
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
export const SPEC = "https://agent-plugins.org/schemas/1.0.0"

type Shared = { name: string; version: string; description: string; author?: { name: string }; license?: string; keywords?: string[] }

const read = (f: string) => JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8"))

/** The connection: a coding agent in a business's repo starts `singular mcp` there (never fetched from the registry). */
export function sharedMcp(address?: string) {
  return {
    $schema: `${SPEC}/mcp.schema.json`,
    mcpServers: { singular: address ? { type: "streamable-http", url: `${address.replace(/\/$/, "")}/agent` } : { type: "stdio", command: "npx", args: ["--no-install", "singular", "mcp"] } },
  }
}

/** Every file the plugin is made of, from the shared manifest. */
/** The one skill: written in the framework's package (each Singular serves it from its own version), copied here. */
export const SKILL_SOURCE = "packages/singular/skill/SKILL.md"

export function repack(shared: Shared, address?: string): Record<string, unknown> {
  const mcp = sharedMcp(address)
  const servers = Object.fromEntries(Object.entries(mcp.mcpServers).map(([k, v]: [string, any]) => [k, v.type === "streamable-http" ? { type: "http", url: v.url } : { type: "stdio", command: v.command, args: v.args }]))
  const about = {
    displayName: "Singular",
    shortDescription: "A business's own app, in a repo it owns",
    longDescription: "Start a Singular repo for a business, run it on this computer with test data, build what it needs as plugins, put it live, and use it from the chat.",
  }
  return {
    "skills/singular/SKILL.md": fs.readFileSync(path.join(ROOT, SKILL_SOURCE), "utf8"),
    "mcp.json": mcp,
    ".mcp.json": { mcpServers: servers },
    ".claude-plugin/plugin.json": { name: shared.name, version: shared.version, description: shared.description, author: shared.author, license: shared.license, keywords: shared.keywords },
    ".codex-plugin/plugin.json": {
      name: shared.name,
      version: shared.version,
      description: shared.description,
      author: shared.author,
      license: shared.license,
      skills: "./skills/",
      mcpServers: "./.mcp.json",
      interface: { ...about, developerName: "Singular", category: "Productivity", capabilities: ["Read", "Write"], defaultPrompt: ["Set up Singular for my company", "Build a Singular plugin for planning social media posts"] },
    },
  }
}

const text = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v, null, 2) + "\n")

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const shared = read("plugin.json") as Shared
  const at = args.indexOf("--address")
  if (at >= 0) {
    const address = args[at + 1]!
    const out = path.resolve(args[args.indexOf("--out") + 1] ?? "singular-agent-plugin")
    const files: Record<string, string> = Object.fromEntries(Object.entries(repack(shared, address)).map(([f, v]) => [f, text(v)]))
    files["plugin.json"] = text(shared)
    for (const f of ["commands/setup.md"]) files[f] = fs.readFileSync(path.join(ROOT, f), "utf8")
    for (const [f, t] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true })
      fs.writeFileSync(path.join(out, f), t)
    }
    console.log(`✓ the agent plugin for ${address}, in ${out}`)
  } else {
    const stale: string[] = []
    for (const [f, v] of Object.entries(repack(shared))) {
      const file = path.join(ROOT, f)
      const want = text(v)
      if (fs.existsSync(file) && fs.readFileSync(file, "utf8") === want) continue
      if (args.includes("--check")) stale.push(f)
      else fs.writeFileSync(file, want)
    }
    if (stale.length) {
      console.error(`✗ out of date: ${stale.join(", ")}. Run node --import ./packages/singular/src/register.js scripts/agent-plugin.ts`)
      process.exit(1)
    }
    console.log(args.includes("--check") ? "✓ the repacked files match plugin.json" : "✓ repacked from plugin.json")
  }
}
