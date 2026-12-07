// Singular's side of a plugin's own process (src/worker.ts): start it walled off, import its files there, and answer
// what it asks over the pipe. Only the base pack runs inside Singular itself.
//
// Two walls. On a server (the real mode) the process is cut off by the system itself: bubblewrap, the standard Linux
// sandbox, gives it its own empty network, its own process list, and a file system of only Node, its own folder and the
// framework, read-only. Inside that, and alone in dev, Node's permission switch and src/worker.ts's guards are the
// second layer. Node itself says its permission switch is no wall against code that means harm, which is why a server
// never relies on it alone.
import { type ChildProcess, execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { readFrames, writeFrame } from "./frames.ts"
import { Wire } from "./wire.ts"

const WORKER = path.join(import.meta.dirname, `worker${path.extname(import.meta.filename)}`)
const HOOKS = path.join(import.meta.dirname, "worker-hooks.js")
const PKG = path.resolve(import.meta.dirname, "..")

export type IsolateOpts = {
  name: string
  /** "os": inside the system's own sandbox (a server); "node": Node's permission switch only (dev). */
  wall: "os" | "node"
  /** A wall opened by a permission the plugin's manifest names: its network ("network") stays the machine's. */
  open?: { network?: boolean }
  /** Tests only: leave out the second layer (Node's permission switch and the guards), to show the system's wall alone. */
  secondLayer?: false
  /** Bounds a call to the worker, including a module's initialization. */
  timeout?: number
  dir: string
  root: string
  log: (line: string) => void
  /** A fetch from its code: Singular's own, toward its listed addresses only. */
  fetch: (url: string, init: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array }) => Promise<Response>
  /** It tried a way out that is not Singular's, or to read a setting: written down. */
  tried: (what: string) => Promise<void> | void
  /** Its process stopped when nobody asked it to. */
  exited: (why: string) => void
}

const real = (p: string) => {
  try {
    return fs.realpathSync(p)
  } catch {
    return p
  }
}

/** A plugin process's heap, in MB: past it, the process ends (and Singular starts it again, waiting longer each time). */
export const MEMORY_MB = 512

let probed: { ok: true; bin: string; proc: boolean } | { ok: false; why: string } | undefined

/**
 * Whether the system's sandbox (bubblewrap) runs here, found once: with its own /proc when it may mount one (inside a
 * container that needs the made compose file's settings), else without.
 */
export function sandbox(): { ok: true; bin: string; proc: boolean } | { ok: false; why: string } {
  if (probed) return probed
  const bin = ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"].find((b) => fs.existsSync(b))
  if (process.platform !== "linux" || !bin) {
    probed = { ok: false, why: `A server walls each plugin in the system's own sandbox, bubblewrap, which is not on this machine${process.platform === "linux" ? " (apt install bubblewrap; the made Dockerfile has it)" : ` (it is Linux's; this is ${process.platform})`}. Use a Linux host with user namespaces or migrate this plugin to portable-v1.` }
    return probed
  }
  const tryIt = (proc: boolean) => {
    try {
      execFileSync(bin, ["--unshare-all", "--die-with-parent", "--ro-bind", "/usr", "/usr", "--ro-bind-try", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64", "--ro-bind-try", "/bin", "/bin", "--dev", "/dev", ...(proc ? ["--proc", "/proc"] : []), "--", "/usr/bin/env", "true"], { stdio: "pipe", timeout: 10_000 })
      return true
    } catch (e: any) {
      return String(e?.stderr ?? e?.message ?? e).trim().split("\n").pop() || "it would not start"
    }
  }
  const withProc = tryIt(true)
  if (withProc === true) probed = { ok: true, bin, proc: true }
  else {
    const without = tryIt(false)
    probed = without === true ? { ok: true, bin, proc: false } : { ok: false, why: `The system's sandbox (bubblewrap) would not start here: ${withProc}. In a container it needs the made compose file's seccomp profile; elsewhere, unprivileged user namespaces switched on.` }
  }
  return probed
}

export class Isolate {
  private child: ChildProcess
  private wire: Wire
  private stopping = false

  private constructor(child: ChildProcess, wire: Wire) {
    this.child = child
    this.wire = wire
  }

  static start(o: IsolateOpts): Promise<Isolate> {
    // What it may read: its own folder, the framework, and the repo's packages. Nothing else; no writing at all.
    const reads = new Set([o.dir, real(o.dir), PKG, real(PKG)])
    // The packages it may import: every node_modules folder above it and above the repo, as Node looks for them,
    // and the folders their links point to (a workspace, a store).
    const above = (from: string) => {
      const out: string[] = []
      for (let d = path.resolve(from); ; d = path.dirname(d)) {
        out.push(path.join(d, "node_modules"))
        if (path.dirname(d) === d) return out
      }
    }
    // A link to a link: Node checks each hop, so each is allowed.
    const hops = (p: string) => {
      for (let i = 0; i < 20; i++) {
        reads.add(p)
        let to: string
        try {
          if (!fs.lstatSync(p).isSymbolicLink()) return
          to = path.resolve(path.dirname(p), fs.readlinkSync(p))
        } catch {
          return
        }
        p = to
      }
    }
    for (const nm of new Set([...above(o.dir), ...above(real(o.dir)), ...above(o.root)])) {
      if (!fs.existsSync(nm)) continue
      hops(nm)
      reads.add(real(nm))
      try {
        for (const scope of fs.readdirSync(nm)) {
          const entries = scope.startsWith("@") ? fs.readdirSync(path.join(nm, scope)).map((x) => path.join(scope, x)) : [scope]
          for (const e of entries) reads.add(real(path.join(nm, e)))
        }
      } catch {}
    }
    const nodeArgs = [...(o.secondLayer === false ? [] : ["--permission", ...[...reads].map((r) => `--allow-fs-read=${r}`)]), "--import", HOOKS, "--no-warnings", `--max-old-space-size=${MEMORY_MB}`]
    const workerArgs = o.secondLayer === false ? ["--no-guards"] : []
    let child: ChildProcess
    if (o.wall === "os") {
      const box = sandbox()
      if (!box.ok) throw new Error(box.why)
      const binds = new Set([...reads, path.dirname(path.dirname(real(process.execPath)))])
      const args = [
        "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup-try",
        ...(o.open?.network ? ["--share-net", "--ro-bind-try", "/etc/resolv.conf", "/etc/resolv.conf", "--ro-bind-try", "/etc/hosts", "/etc/hosts", "--ro-bind-try", "/etc/ssl", "/etc/ssl"] : ["--unshare-net"]),
        "--die-with-parent", "--new-session", "--cap-drop", "ALL",
        "--tmpfs", "/tmp",
        "--ro-bind", "/usr", "/usr", "--ro-bind-try", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64", "--ro-bind-try", "/bin", "/bin",
        ...[...binds].filter((b) => fs.existsSync(b)).flatMap((b) => ["--ro-bind", b, b]),
        "--dev", "/dev", ...(box.proc ? ["--proc", "/proc"] : []),
        "--chdir", o.dir, "--", process.execPath,
      ]
      child = spawn(box.bin, [...args, ...nodeArgs, WORKER, ...workerArgs], { cwd: o.dir, env: {}, stdio: ["pipe", "pipe", "pipe"] })
    } else child = spawn(process.execPath, [...nodeArgs, WORKER, ...workerArgs], { cwd: o.dir, env: {}, stdio: ["pipe", "pipe", "pipe"] })
    const input = child.stdin!
    const output = child.stdout!
    const lines = (from: NodeJS.ReadableStream | null) => {
      let buf = ""
      from?.on("data", (d: Buffer) => {
        const parts = d.toString().split("\n")
        for (const [i, part] of parts.entries()) {
          buf += part.slice(0, 2048 - buf.length)
          if (i === parts.length - 1) break
          const l = buf
          buf = ""
          if (l.trim()) {
            o.log(l)
            last.push(l.trim())
            if (last.length > 30) last.shift()
          }
        }
      })
    }
    // Its last words, so a process that stops says why (not only "it stopped").
    const last: string[] = []
    lines(child.stderr)
    const wire = new Wire((m) => writeFrame(input, m), {
      fetch: (url: string, init: any) => o.fetch(String(url), init ?? {}),
      tried: (what: string) => o.tried(String(what).slice(0, 300)),
    }, o.timeout ?? 60_000)
    // Its process keeps Singular running only while a call waits on it: an idle one never holds it open.
    const hold = (on: boolean) => {
      for (const pipe of [input, output] as { ref?: () => void; unref?: () => void }[]) {
        if (on) pipe.ref?.()
        else pipe.unref?.()
      }
    }
    wire.onBusy = hold
    // Something that is not a message of the pipe ends that plugin's process, never Singular: written down first.
    let damaged = false
    const bad = (why: string) => {
      if (damaged) return
      damaged = true
      wire.close(`The plugin stopped after ${why}.`)
      if (child.exitCode === null) child.kill("SIGKILL")
      o.log(`stopped: it sent ${why}`)
      void Promise.resolve().then(() => o.tried(`sending ${why} to Singular`)).catch(() => {})
    }
    wire.onBad = bad
    child.unref()
    ;(child.stdout as any)?.unref?.()
    ;(child.stderr as any)?.unref?.()
    const iso = new Isolate(child, wire)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL")
        reject(new Error("Its own process did not start in 20 seconds."))
      }, 20_000)
      let ready = false
      readFrames(output, (m) => {
        if (!ready && m && typeof m === "object" && "t" in m && m.t === "ready") {
          ready = true
          clearTimeout(timer)
          if (!wire.busy) hold(false)
          resolve(iso)
          return
        }
        if (!ready) return bad("a message before it was ready")
        wire.receive(m).catch(() => bad("a message it could not read"))
      }, bad)
      input.on("error", () => { if (!iso.stopping && child.exitCode === null) bad("a broken pipe") })
      child.on("exit", (code, signal) => {
        clearTimeout(timer)
        const said = (last.findLast((l) => /\b\w*Error\b|\berror\b/i.test(l) && !/^\s*at /.test(l)) ?? last.findLast((l) => !/^(\s*at |[{}\]\[]|Node\.js v)/.test(l)) ?? "").slice(0, 400)
        const why = `${o.name}'s own process stopped (${signal ?? `code ${code}`})${said ? `: ${said}` : "."}`
        wire.close(why)
        if (!iso.stopping) {
          reject(new Error(why))
          o.exited(why)
        }
      })
      child.on("error", (e) => {
        clearTimeout(timer)
        wire.close(e.message)
        reject(e)
      })
    })
  }

  /** Import one of its files there: its default export, with every function in it callable from here. */
  import(file: string): Promise<any> {
    return this.wire.call("import", file)
  }

  /** Draw a Site page there: its bundle is sent only when that process does not have it yet. */
  async draw(key: string, code: () => Promise<string>, args: unknown): Promise<any> {
    const r = await this.wire.call("draw", key, undefined, args)
    if (r && typeof r === "object" && (r as any).again === true) return this.wire.call("draw", key, await code(), args)
    return r
  }

  /** Stop it: calls already running finish first (up to a minute), new ones are refused by whoever replaced it. */
  stop(now = false) {
    this.stopping = true
    const end = () => {
      this.wire.close("It was stopped.")
      if (this.child.exitCode === null) this.child.kill()
    }
    if (now || !this.wire.busy) return end()
    const until = Date.now() + 60_000
    const wait = setInterval(() => {
      if (this.wire.busy && Date.now() < until) return
      clearInterval(wait)
      end()
    }, 50)
    wait.unref()
  }
}
