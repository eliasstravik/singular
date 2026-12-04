#!/usr/bin/env node
// npm create @eliasstravik/singular <name>: the same as `singular new <name>`.
import { spawnSync } from "node:child_process"
import { createRequire } from "node:module"
import path from "node:path"

const require = createRequire(import.meta.url)
const pkg = require.resolve("@eliasstravik/singular/package.json")
const bin = path.join(path.dirname(pkg), "bin", "singular.js")
const r = spawnSync(process.execPath, [bin, "new", ...process.argv.slice(2)], { stdio: "inherit" })
process.exitCode = r.status ?? 1
