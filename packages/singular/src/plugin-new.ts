import fs from "node:fs"
import path from "node:path"
import { configPath, readConfig } from "./config.ts"
import { NAME, RESERVED } from "./manifest.ts"

export function newPortablePlugin(root: string, name: string) {
  if (!NAME.test(name) || RESERVED.includes(name)) throw new Error("Use a new lower-case plugin name.")
  const config = readConfig(root)
  const parent = path.join(root, "plugins")
  fs.mkdirSync(parent, { recursive: true })
  const dest = path.join(parent, name)
  const spec = "./plugins/" + name
  if (fs.existsSync(dest) || config.plugins.includes(spec)) throw new Error(`${name} already exists.`)
  const stage = fs.mkdtempSync(path.join(parent, ".new-"))
  try {
    fs.mkdirSync(path.join(stage, "portable"))
    const json = (file: string, value: unknown) => fs.writeFileSync(path.join(stage, file), JSON.stringify(value, null, 2) + "\n")
    json("plugin.json", { name, title: name, about: "Collect a note for the team.", runtime: "portable-v1", places: { public: { tools: ["submit"] } } })
    json("page.json", { title: "Send a note", label: "Your note", submit: "Send", sent: "Your note was saved.", tool: "submit" })
    json("portable/submit.json", { does: "Edit", about: "Save a note for the team.", fields: { text: "string" }, grants: ["records.append"] })
    fs.writeFileSync(path.join(stage, "portable/submit.js"), '(input, call) => call("records.append", input.text)\n')
    json("portable/list.json", { does: "View", about: "Read the latest team notes.", grants: ["records.team"] })
    fs.writeFileSync(path.join(stage, "portable/list.js"), '(_input, call) => call("records.team")\n')
    fs.chmodSync(stage, 0o755)
    fs.renameSync(stage, dest)
    const latest = readConfig(root)
    if (!latest.plugins.includes(spec)) latest.plugins.push(spec)
    // Adopt the deployment policy without changing the execution mode of a pre-contract plugin.
    latest.runtimes ??= Object.fromEntries(latest.plugins.filter((p) => p !== spec && !p.startsWith("base:")).map((p) => [p, "node-v1"]))
    latest.runtimes[spec] = "portable-v1"
    fs.writeFileSync(configPath(root), JSON.stringify(latest, null, 2) + "\n")
    return spec
  } finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}
