#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

const cwd = process.cwd()
const require = createRequire(path.join(cwd, "package.json"))
let framework
try {
  framework = require.resolve("@eliasstravik/singular/package.json")
} catch {
  console.error("Run this from an installed Singular project. Run npm install in your project first.")
  process.exit(1)
}
const bin = path.join(path.dirname(framework), "bin", "singular.js")
const command = spawnSync(process.execPath, [bin, "app", "new", ...process.argv.slice(2)], { cwd, stdio: "inherit", env: { ...process.env, SINGULAR_APP_STARTERS: fileURLToPath(new URL("../", import.meta.url)) } })
process.exitCode = command.status ?? 1
