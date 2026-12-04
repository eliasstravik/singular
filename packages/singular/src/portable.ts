// The parent owns time, process slots, framing and every capability. A dead worker cannot change backend.
import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { readFrames, writeFrame } from "./frames.ts"
import { PORTABLE } from "./portable-limits.ts"
import { DOES, type Schema, type ToolCtx, type ToolDef } from "./types.ts"

let children = 0
let pending = 0
type Operation = (name: string, value: unknown) => Promise<unknown>
const worker = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./portable-worker.ts" : "./portable-worker.js", import.meta.url))

export async function runPortable(source: string, input: unknown, operation: Operation, probe = false): Promise<unknown> {
  const request = { source, input, probe }
  if (Buffer.byteLength(source) > PORTABLE.source || Buffer.byteLength(JSON.stringify(request)) > PORTABLE.message || Buffer.byteLength(JSON.stringify(input ?? null)) > PORTABLE.value) throw new Error("Portable input too large.")
  if (children >= PORTABLE.children) throw new Error("All portable workers are busy. Try again.")
  const child = spawn("/usr/bin/prlimit", [`--as=${PORTABLE.addressSpace}`, "--core=0", "--", process.execPath, "--disable-wasm-trap-handler", "--max-old-space-size=32", worker], {
    cwd: "/", env: {}, stdio: ["pipe", "pipe", "ignore"],
  })
  children++
  return new Promise((resolve, reject) => {
    let ended = false
    let outcome: { error?: Error; value?: unknown } | undefined
    let busy = false
    let calls = 0
    const finish = (error?: Error, value?: unknown) => {
      if (ended) return
      ended = true
      outcome = { error, value }
      clearTimeout(deadline)
      clearInterval(memory)
      child.stdin.destroy()
      child.stdout.destroy()
      child.kill("SIGKILL")
    }
    const deadline = setTimeout(() => finish(new Error("Portable deadline exceeded.")), PORTABLE.ms)
    const memory = setInterval(() => {
      if (!child.pid) return
      try {
        const rss = /^VmRSS:\s+(\d+) kB$/m.exec(fs.readFileSync(`/proc/${child.pid}/status`, "utf8"))
        if (!rss) return finish(new Error("Cannot supervise the portable process."))
        if (Number(rss[1]) * 1024 > PORTABLE.rss) finish(new Error("Portable process memory limit reached."))
      } catch {
        finish(new Error("Cannot supervise the portable process."))
      }
    }, 25)
    child.on("error", () => finish(new Error("Portable worker could not start. Install util-linux (prlimit) and Node 24.")))
    child.once("close", () => {
      children--
      finish(new Error("Portable worker stopped before answering."))
      if (outcome?.error) reject(outcome.error)
      else resolve(outcome?.value)
    })
    child.stdin.on("error", () => finish(new Error("Portable worker disconnected.")))
    child.stdout.on("error", () => finish(new Error("Portable worker output failed.")))
    async function receive(msg: any) {
      if (ended) return
      try {
        if (msg.type === "error") throw new Error(String(msg.error).slice(0, 500))
        if (busy) throw new Error("Portable worker still has pending host work.")
        if (msg.type === "done") return finish(undefined, msg.value)
        if (msg.type !== "call" || probe || typeof msg.op !== "string" || ++calls > PORTABLE.calls || pending >= PORTABLE.pending) throw new Error("Portable host operation refused.")
        busy = true
        pending++
        let value: unknown
        try {
          value = await operation(msg.op, msg.value)
        } finally {
          // A timeout ends the guest. The host slot stays occupied until the actual operation settles.
          pending--
          busy = false
        }
        if (!ended) writeFrame(child.stdin, { ok: true, value: value ?? null }, PORTABLE.message)
      } catch (e) {
        finish(e instanceof Error ? e : new Error("Invalid portable message."))
      }
    }
    readFrames(child.stdout, (msg) => void receive(msg), (why) => finish(new Error(why)), PORTABLE.message)
    writeFrame(child.stdin, request, PORTABLE.message)
  })
}

const grants = ["records.append", "records.team"] as const
function operations(ctx: ToolCtx, allowed: string[], does: string): Operation {
  return async (op, value) => {
    if (!allowed.includes(op)) throw new Error("Operation not granted to this tool.")
    // Every SQL string and parameter's shape belongs to the host. The plugin and person come from Loader.call.
    if (op === "records.append" && does === "Edit") {
      if (typeof value !== "string" || !value.trim() || Buffer.byteLength(value) > 1024) throw new Error("Send one line of text, up to 1024 bytes.")
      if (ctx.via !== "public" && ctx.person.role === "Guest") throw new Error("A guest cannot change team records.")
      return ctx.db.one("insert into portable_records (text, author) values ($1, $2) returning id", [value, ctx.person.id])
    }
    if (op === "records.team" && ctx.via !== "public" && (ctx.person.kind ?? "member") === "member" && ctx.person.role !== "Guest") {
      return ctx.db.query("select id, text, author from portable_records order by id desc limit 10")
    }
    throw new Error("This caller cannot use that portable operation.")
  }
}

export async function portableTools(dir: string): Promise<Map<string, { file: string; def: ToolDef }>> {
  const tools = new Map<string, { file: string; def: ToolDef }>()
  const folder = path.join(dir, "portable")
  const names = fs.readdirSync(folder)
  if (!names.length || names.length > 64 || names.some((n) => !/^[a-z][a-z0-9_-]*\.(js|json)$/.test(n) || !names.includes(n.replace(/\.(js|json)$/, n.endsWith(".js") ? ".json" : ".js")))) throw new Error("portable/ needs a matching .json and .js for each tool (up to 32 tools).")
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    const file = path.join(folder, name)
    const meta = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!meta || Object.keys(meta).some((k) => !["does", "about", "grants", "fields", "asks"].includes(k)) || !DOES.includes(meta.does) || typeof meta.about !== "string" || !meta.about.trim() || !Array.isArray(meta.grants) || meta.grants.some((g: any) => !grants.includes(g)) || (meta.grants.includes("records.append") && meta.does !== "Edit")) throw new Error(`${name} needs does, about and supported grants. records.append requires Edit.`)
    if (meta.asks !== undefined && typeof meta.asks !== "boolean") throw new Error(`${name}: asks must be a boolean.`)
    const fields = meta.fields ?? {}
    if (typeof fields !== "object" || Array.isArray(fields) || Object.keys(fields).length > 32) throw new Error(`${name}: fields must be a small object.`)
    const properties: Record<string, Schema> = Object.create(null)
    for (const [field, type] of Object.entries(fields)) {
      if (!/^[a-z][a-z0-9_]{0,39}$/.test(field) || Object.hasOwn(Object.prototype, field) || !(type === "string" || type === "number" || type === "boolean")) throw new Error(`${name}: fields name string, number or boolean inputs.`)
      properties[field] = { type }
    }
    const source = fs.readFileSync(file.replace(/\.json$/, ".js"), "utf8")
    if (await runPortable(source, null, async () => { throw new Error("No grants during validation.") }, true) !== true) throw new Error(`${name} must supply a JavaScript function expression.`)
    tools.set(name.slice(0, -5), { file, def: { does: meta.does, about: meta.about, input: { type: "object", properties }, ...(meta.asks ? { asks: true } : {}), run: (input, ctx) => runPortable(source, input, operations(ctx, meta.grants, meta.does)) } })
  }
  return tools
}
