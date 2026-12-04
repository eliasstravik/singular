// Build the shipped layout without rewriting the checkout or needing a loader at runtime.
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const pkg = import.meta.dirname
const runtime = path.join(pkg, "runtime")
fs.rmSync(runtime, { recursive: true, force: true })
execFileSync(process.execPath, [fileURLToPath(import.meta.resolve("typescript/bin/tsc")), "-p", "tsconfig.pack.json"], { cwd: pkg, stdio: "inherit" })

for (const name of ["bin", "src", "base", "template", "client.schema.json", "messages", "skill", "docs", "plugin.schema.json", "CHANGELOG.md"]) {
  const code = name === "src" || name === "base"
  fs.cpSync(path.join(pkg, name), path.join(runtime, name), {
    recursive: true,
    filter: (file) => !code || !/\.[cm]?tsx?$/.test(file),
  })
}
for (const name of fs.readdirSync(path.join(runtime, "base"))) {
  const file = path.join(runtime, "base", name, "plugin.json")
  if (!fs.existsSync(file)) continue
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"))
  if (typeof manifest.main === "string") manifest.main = manifest.main.replace(/\.ts$/, ".js")
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n")
}
const { version, type } = JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8"))
fs.writeFileSync(path.join(runtime, "package.json"), JSON.stringify({ version, type }) + "\n")
