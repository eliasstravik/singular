#!/usr/bin/env node
// The singular command. Nothing is imported before these two lines run, so an old Node gets words, not a stack.
const [major] = process.versions.node.split(".").map(Number)
if (major < 24) {
  console.error(`✗ Singular needs Node 24 or later; this is Node ${process.versions.node}. Install it from https://nodejs.org (or with your version manager: nvm install 24), then run this again.`)
  process.exit(1)
}
// A V8 bug in Node 24 (nodejs/node#66366) can free WebAssembly code twice when the garbage collector drops it, and
// abort the process. The embedded database and the agents' sandbox are WebAssembly: keep their code.
;(await import("node:v8")).setFlagsFromString("--no-wasm-code-gc")
const { existsSync } = await import("node:fs")
const fromSource = existsSync(new URL("../src/cli.ts", import.meta.url))
const fromRuntime = existsSync(new URL("../src/cli.js", import.meta.url))
const src = fromSource || fromRuntime ? "../src" : "../runtime/src"
await import(`${src}/register.js`)
const { main } = await import(`${src}/cli.${fromSource ? "ts" : "js"}`)
process.exitCode = await main(process.argv.slice(2))
