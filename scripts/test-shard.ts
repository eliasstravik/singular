// Runs one share of the test files, so CI runs the suite in parallel jobs and each stays short.
//
//   node scripts/test-shard.ts 2/4                 run the second of four shares
//   node scripts/test-shard.ts 1/1 --jobs 8        every file, eight at a time
//   node scripts/test-shard.ts 2/4 --times t.json  also write how long each file took (for scripts/test-times.json)
//   node scripts/test-shard.ts --list              print every share with its files and its expected minutes
//
// Files are spread by how long each took last time (scripts/test-times.json, in seconds; a new file counts as 60), the
// longest first onto the share with the least so far. Inside a share the files run side by side, each in its own
// process (--jobs, else TEST_JOBS, else the machine's cores), longest first. Every test has a time limit, so a hung
// test fails in minutes instead of holding the job until GitHub's own limit.
//
// It fails loudly instead of passing on nothing: a share with no files, a file that ran no tests, or shares that do
// not cover every test file exactly once.
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "..")
const TIMES: Record<string, number> = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/test-times.json"), "utf8"))
/** A single test (one test() call) that runs longer than this fails. */
export const TEST_TIMEOUT_MS = 240_000
/** A whole file that runs longer than this is stopped and fails (a child that outlives its tests holds the job). */
export const FILE_TIMEOUT_MS = 600_000
/** Files that share a fixed resource (a port, a process name) and must not run beside each other. */
export const ALONE = new Set<string>(JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/test-alone.json"), "utf8")))

export function testFiles(root = ROOT): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, e.name)
      if (e.isDirectory() && e.name !== "node_modules") walk(rel)
      else if (e.name.endsWith(".test.ts")) out.push(rel)
    }
  }
  if (fs.existsSync(path.join(root, "test"))) walk("test")
  for (const p of fs.readdirSync(path.join(root, "packages"))) if (fs.existsSync(path.join(root, "packages", p, "test"))) walk(`packages/${p}/test`)
  return out.sort()
}

export function shares(n: number, files = testFiles(), times = TIMES): { files: string[]; seconds: number }[] {
  const out = Array.from({ length: n }, () => ({ files: [] as string[], seconds: 0 }))
  const sorted = files.map((f) => ({ f, s: times[f] ?? 60 })).sort((a, b) => b.s - a.s || a.f.localeCompare(b.f))
  for (const { f, s } of sorted) {
    const least = out.reduce((a, b) => (b.seconds < a.seconds ? b : a))
    least.files.push(f)
    least.seconds += s
  }
  // Every file in exactly one share: a file left out would pass by never running.
  const seen = out.flatMap((s) => s.files)
  if (seen.length !== files.length || new Set(seen).size !== files.length) throw new Error(`The shares cover ${new Set(seen).size} of ${files.length} test files.`)
  return out
}

/** The count line of node's test reporter: how many tests a file ran. */
export function testsRan(output: string): number | undefined {
  const m = /^ℹ tests (\d+)$/m.exec(output.replace(/\x1b\[[0-9;]*m/g, ""))
  return m ? Number(m[1]) : undefined
}

type Result = { file: string; ok: boolean; seconds: number; why?: string }

function runFile(file: string): Promise<Result> {
  const start = Date.now()
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-wasm-code-gc", "--import", "./packages/singular/src/register.js", "--test", "--test-concurrency=1", `--test-timeout=${TEST_TIMEOUT_MS}`, "--test-reporter=spec", file], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] })
    let out = ""
    let late = false
    const limit = setTimeout(() => {
      late = true
      child.kill("SIGKILL")
    }, FILE_TIMEOUT_MS)
    child.stdout.on("data", (d) => (out += d))
    child.stderr.on("data", (d) => (out += d))
    child.on("close", (code) => {
      clearTimeout(limit)
      const seconds = (Date.now() - start) / 1000
      const ran = testsRan(out)
      const ok = code === 0 && !!ran && !late
      process.stdout.write(`\n━━ ${file} · ${ok ? "passed" : "FAILED"} · ${seconds.toFixed(1)} s\n${out}`)
      resolve({ file, ok, seconds, ...(ok ? {} : { why: late ? `stopped after ${FILE_TIMEOUT_MS / 60_000} minutes` : code !== 0 ? `exit ${code}` : "it ran no tests" }) })
    })
  })
}

/** Runs the files, `jobs` at a time, longest first; a file in ALONE runs with nothing beside it. */
export async function runFiles(files: string[], jobs: number, run = runFile): Promise<Result[]> {
  const queue = [...files].sort((a, b) => (TIMES[b] ?? 60) - (TIMES[a] ?? 60))
  const results: Result[] = []
  let busy = 0
  let alone = false
  await new Promise<void>((done) => {
    const next = () => {
      if (!queue.length && !busy) return done()
      while (queue.length && !alone && busy < jobs) {
        const i = busy === 0 ? 0 : queue.findIndex((f) => !ALONE.has(f))
        if (i < 0) break
        const f = queue.splice(i, 1)[0]!
        if (ALONE.has(f)) alone = true
        busy++
        run(f).then((r) => {
          results.push(r)
          busy--
          if (ALONE.has(f)) alone = false
          next()
        })
      }
    }
    next()
  })
  return results
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const flag = (name: string) => {
    const i = args.indexOf(name)
    return i >= 0 ? args.splice(i, 2)[1] : undefined
  }
  const jobs = Number(flag("--jobs") ?? process.env.TEST_JOBS ?? os.availableParallelism())
  const timesOut = flag("--times")
  const arg = args[0] ?? ""
  if (arg === "--list") {
    const n = Number(args[1] ?? 4)
    shares(n).forEach((s, i) => console.log(`${i + 1}/${n}  ~${Math.round(s.seconds / 60)} min  ${s.files.join(" ")}`))
    process.exit(0)
  }
  const m = /^(\d+)\/(\d+)$/.exec(arg)
  if (!m || Number(m[1]) < 1 || Number(m[1]) > Number(m[2]) || !(jobs >= 1)) {
    console.error("Say which share to run, like: node scripts/test-shard.ts 1/4 [--jobs 4]")
    process.exit(2)
  }
  const files = shares(Number(m[2]))[Number(m[1]) - 1]!.files
  if (!files.length) {
    console.error(`Share ${arg} has no test files: there are fewer files than shares, or none were found.`)
    process.exit(1)
  }
  console.log(`Share ${arg}, ${jobs} at a time: ${files.join(", ")}`)
  const started = Date.now()
  const results = await runFiles(files, jobs)
  const failed = results.filter((r) => !r.ok)
  console.log(`\n━━ Share ${arg}: ${results.length - failed.length} of ${results.length} files passed in ${((Date.now() - started) / 1000).toFixed(0)} s`)
  for (const r of [...results].sort((a, b) => b.seconds - a.seconds)) console.log(`  ${r.ok ? "✔" : "✖"} ${r.seconds.toFixed(1).padStart(6)} s  ${r.file}${r.why ? `  (${r.why})` : ""}`)
  if (timesOut) fs.writeFileSync(timesOut, JSON.stringify(Object.fromEntries(results.map((r) => [r.file, Math.round(r.seconds)])), null, 2) + "\n")
  process.exit(failed.length ? 1 : 0)
}
