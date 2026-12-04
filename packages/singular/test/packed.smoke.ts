// Run the tarball npm installs, without the source checkout's module loader or links.
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { createServer } from "node:net"
import { once } from "node:events"
import { test } from "node:test"
import { setTimeout as pause } from "node:timers/promises"
import { promisify } from "node:util"
import { version } from "../src/new.ts"
import { BIN, notes, write } from "./helpers.ts"
import { runInstalledChecks } from "./ready-gate.ts"
import { registry, REGISTRY_TOKEN } from "./registry.ts"

const run = promisify(execFile)
const gate = process.env.SINGULAR_GATE === "1"

test("a fresh npm install starts dev and can read and write a row", { timeout: gate ? (process.env.SINGULAR_GATE_HEAVY === "1" ? 3_000_000 : 1_200_000) : 180_000 }, async () => {
  const mirror = await registry([version()], { whole: true, starters: true })
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("SINGULAR_") && name !== "DATABASE_URL"))
  const env = {
    ...inherited,
    NODE_OPTIONS: "",
    SINGULAR_REGISTRY: mirror.url,
    SINGULAR_TEST_DATABASE_URL: process.env.SINGULAR_TEST_DATABASE_URL,
    SINGULAR_GATE_HEAVY: process.env.SINGULAR_GATE_HEAVY,
    NODE_AUTH_TOKEN: REGISTRY_TOKEN,
  }
  let dev: ReturnType<typeof spawn> | undefined
  try {
    await run(process.execPath, [BIN, "new", "fresh-shop"], { cwd: mirror.dir, env })
    const root = path.join(mirror.dir, "fresh-shop")
    const npm = { cwd: root, env }
    const bin = path.join(root, "node_modules/.bin/singular")
    const config = path.join(root, "singular.json")
    const installed = JSON.parse(fs.readFileSync(config, "utf8"))
    const pkg = path.join(root, "node_modules/@eliasstravik/singular")
    const schema = JSON.parse(fs.readFileSync(path.join(pkg, "plugin.schema.json"), "utf8"))
    assert.ok(schema.properties.name)
    assert.ok(fs.existsSync(path.join(pkg, "docs/start.md")))
    assert.ok(fs.existsSync(path.join(pkg, "messages/en.json")))
    const socket = createServer().listen(0, "127.0.0.1")
    await once(socket, "listening")
    const address = socket.address()
    assert.ok(address && typeof address !== "string")
    await new Promise<void>((resolve) => socket.close(() => resolve()))
    const start = async () => {
      let log = ""
      dev = spawn(process.execPath, [bin, "dev", "--port", String(address.port)], npm)
      for (const stream of [dev.stdout, dev.stderr]) stream?.on("data", (b) => { log += b })
      for (let i = 0; i < 400; i++) {
        if (dev.exitCode !== null || dev.signalCode) break
        if (log.includes("Watching this repo") && (await fetch(`http://127.0.0.1:${address.port}/_singular/status`).catch(() => undefined))?.ok) return
        await pause(50)
      }
      assert.fail(`Installed dev did not become ready:\n${log}`)
    }
    await start()
    const stopped = once(dev!, "exit")
    dev!.kill()
    await stopped
    await run(process.execPath, [bin, "plugin", "new", "feedback"], npm)
    const modes = JSON.parse(fs.readFileSync(config, "utf8"))
    write(root, "plugins/notes", notes())
    fs.writeFileSync(config, JSON.stringify({ ...modes, runtimes: { ...modes.runtimes, "./plugins/notes": "node-v1" }, plugins: [...modes.plugins, "./plugins/notes"] }))
    await start()
    await run(process.execPath, [bin, "call", "notes.add", '{"text":"Packed and ready"}'], npm)
    await run(process.execPath, [bin, "call", "feedback.submit", '{"text":"Packed portable note"}'], npm)
    assert.match((await run(process.execPath, [bin, "call", "feedback.list"], npm)).stdout, /Packed portable note/)
    const listed = await run(process.execPath, [bin, "call", "notes.list"], npm)
    assert.match(listed.stdout, /Packed and ready/)
    assert.equal(installed.plugins[0], "base:storage")
    const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"))
    assert.ok(lock.packages["node_modules/@eliasstravik/singular"].resolved.startsWith(`${mirror.url}/`))
    assert.ok(mirror.asked.some((request) => decodeURIComponent(request) === "GET /@eliasstravik/singular") || mirror.asked.some((request) => request.endsWith(".tgz")))
    const beforeStarter = once(dev!, "exit")
    dev!.kill()
    await beforeStarter
    const starter = await run(process.execPath, [bin, "app", "new", "station", "front-desk"], npm)
    assert.match(starter.stdout, /the station starter/)
    assert.ok(fs.existsSync(path.join(root, "clients/front-desk/main.ts")))
    assert.ok(mirror.asked.some((request) => decodeURIComponent(request).includes("/@eliasstravik/create-singular-app")))
    if (gate) await runInstalledChecks(pkg, env)
  } finally {
    if (dev && dev.exitCode === null && !dev.signalCode) {
      const stopped = once(dev, "exit")
      dev.kill()
      await stopped
    }
    await mirror.close()
  }
})
