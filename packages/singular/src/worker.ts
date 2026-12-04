// A plugin's own process. Its code (tools/, triggers/) runs here and nowhere else, with no settings (no vault token,
// no database address), reading only its own folder and the framework, starting no programs and writing no files.
// Everything else it reaches through the pipe to Singular, which knows for certain which plugin asks: its tables, its
// files, its accounts (the vault adds the key), events, and the internet, only toward the addresses in its plugin.json.
import dgram from "node:dgram"
import dns from "node:dns"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import tls from "node:tls"
import { syncBuiltinESMExports } from "node:module"
import { Readable, Writable } from "node:stream"
import { pathToFileURL } from "node:url"
import { readFrames, writeFrame } from "./frames.ts"
import { Wire } from "./wire.ts"
import { FORBIDDEN } from "./worker-hooks.js"

// The sandbox preserves standard streams. Reserve stdout for frames and send ordinary plugin output to stderr.
const stdout = process.stdout.write.bind(process.stdout)
const output = process.stdout instanceof net.Socket
  ? new Writable({ write: (chunk, _encoding, done) => stdout(chunk, done) })
  : fs.createWriteStream("", { fd: 1 })
process.stdout.write = process.stderr.write.bind(process.stderr)
output.on("error", () => process.exit(1))
const wire = new Wire((m) => writeFrame(output, m), {
  import: async (file: string) => {
    try {
      return (await import(pathToFileURL(file).href)).default
    } catch (e: any) {
      // Say what it could not read: a file outside what it may read.
      if (e?.code === "ERR_ACCESS_DENIED" && e.resource) e.message = `${e.message} (${e.resource})`
      throw e
    }
  },
  ping: () => "pong",
  // A Site page drawn on the server: its bundle (the page, the kit and React together) runs here, in the plugin's own
  // process, like its tools. Kept by its hash, so a page is read once per change.
  draw: async (key: string, code: string | undefined, args: unknown) => {
    let m = drawn.get(key)
    if (!m) {
      if (code === undefined) return { again: true }
      m = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`)
      drawn.set(key, m)
      if (drawn.size > 200) drawn.delete(drawn.keys().next().value!)
    }
    return m.draw(args)
  },
})
const drawn = new Map<string, any>()
wire.onBad = (why) => {
  console.error(`Plugin pipe: ${why}`)
  process.exit(1)
}
// Some seccomp profiles prevent Node from identifying an inherited socket, even though its fd is usable.
const input = process.stdin instanceof net.Socket ? process.stdin : new Readable({
  read(size) {
    const stream = this
    const chunk = Buffer.allocUnsafe(Math.min(size, 64 * 1024))
    const read = () => fs.read(0, chunk, 0, chunk.length, null, (err, got) => {
      if (err?.code === "EAGAIN") setTimeout(read, 10)
      else if (err) stream.destroy(err)
      else stream.push(got ? chunk.subarray(0, got) : null)
    })
    read()
  },
})
readFrames(input, (m) => void wire.receive(m).catch(() => wire.onBad?.("an invalid message")), wire.onBad)
input.once("end", () => process.exit(0))

/** The second layer: guards on Node's own ways out (a test may start it without them, to try the system's wall alone). */
const guards = !process.argv.includes("--no-guards")

/** A way out that is not Singular's: refused, and Singular writes down that it was tried. */
const refuse = (what: string) => {
  void wire.call("tried", what).catch(() => {})
  const e: any = new Error(`Not allowed: a plugin reaches the internet only through fetch, toward the addresses in its plugin.json ("reaches"). It tried: ${what}.`)
  e.code = "not_allowed"
  return e
}
const block = (o: any, k: string, what: string) => {
  try {
    Object.defineProperty(o, k, { value: (...args: any[]) => {
      const to = typeof args[0] === "object" && args[0] ? `${args[0].host ?? args[0].hostname ?? ""}:${args[0].port ?? ""}` : String(args[0] ?? "")
      throw refuse(`${what} ${to}`)
    }, configurable: false, writable: false })
  } catch {}
}
if (guards) {
  const lookups = ["lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny", "resolveTxt", "resolveMx", "resolveSrv", "resolveCname", "resolveNs", "resolveNaptr", "resolvePtr", "resolveSoa", "resolveCaa", "reverse"]
  for (const [o, ks, what] of [
    [net, ["connect", "createConnection", "createServer"], "opening a raw connection to"],
    [net.Socket.prototype, ["connect"], "opening a raw connection to"],
    [net.Server.prototype, ["listen"], "listening on"],
    [tls, ["connect", "createServer"], "opening a raw connection to"],
    [http, ["request", "get", "createServer"], "making an http request to"],
    [https, ["request", "get", "createServer"], "making an https request to"],
    [dgram, ["createSocket"], "sending a datagram to"],
    [dgram.Socket.prototype, ["send", "bind", "connect"], "sending a datagram to"],
    [dns, lookups, "looking up the name"],
    [dns.promises, lookups, "looking up the name"],
    [dns.Resolver.prototype, lookups, "looking up the name"],
    [dns.promises.Resolver.prototype, lookups, "looking up the name"],
  ] as const)
    for (const k of ks) block(o, k, what)
  // Only its own process: no signal to any other.
  const kill = process.kill.bind(process)
  const rawKill = (process as any)._kill.bind(process)
  Object.defineProperty(process, "_kill", { value: (pid: number, sig: number) => {
    if (Number(pid) !== process.pid) throw refuse(`signalling another process (${pid})`)
    return rawKill(pid, sig)
  }, configurable: false, writable: false })
  Object.defineProperty(process, "kill", { value: (pid: number, sig?: string | number) => {
    if (Number(pid) !== process.pid) throw refuse(`signalling another process (${pid})`)
    return kill(pid, sig)
  }, configurable: false, writable: false })
  // Modules that write files, reach the engine or debug other code: not through import (worker-hooks.js), and not
  // through the back door either.
  const getBuiltin = process.getBuiltinModule.bind(process)
  Object.defineProperty(process, "getBuiltinModule", { value: (id: string) => {
    if (FORBIDDEN.has(String(id).replace(/^node:/, ""))) throw refuse(`loading ${id}`)
    return getBuiltin(id)
  }, configurable: false, writable: false })
  for (const k of ["binding", "_linkedBinding", "dlopen", "_debugProcess", "_debugEnd"]) {
    try {
      Object.defineProperty(process, k, { value: () => { throw refuse(`process.${k}`) }, configurable: false, writable: false })
    } catch {}
  }
  // The modules' named exports read the patched ones too.
  syncBuiltinESMExports()
}

// fetch: Singular's own, which allows only the plugin's listed addresses.
const own = (input: any, init: any = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url ?? input)
  const body = init.body === undefined || init.body === null ? undefined : typeof init.body === "string" ? init.body : Buffer.from(init.body as any)
  const headers = init.headers ? Object.fromEntries(new Headers(init.headers)) : undefined
  return wire.call("fetch", url, { method: init.method, headers, body })
}
Object.defineProperty(globalThis, "fetch", { value: own, configurable: false, writable: false })
for (const k of ["WebSocket", "EventSource"]) {
  try {
    Object.defineProperty(globalThis, k, { value: class { constructor(u: unknown) { throw refuse(`opening a ${k} to ${u}`) } }, configurable: false, writable: false })
  } catch {}
}

// No settings at all: a look for Singular's own is written down.
process.env = new Proxy({} as Record<string, string>, {
  get(_t, k) {
    if (typeof k === "string" && /^(SINGULAR|DATABASE|PG|VAULT)/i.test(k)) void wire.call("tried", `reading the setting ${k}`).catch(() => {})
    return undefined
  },
  set: () => true,
})

writeFrame(output, { t: "ready" })
