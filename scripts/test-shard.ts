// Runs one share of the test files, so CI runs the suite in parallel jobs and each stays short.
//
//   node scripts/test-shard.ts 2/4      run the second of four shares
//   node scripts/test-shard.ts --list   print every share with its files and its expected minutes
//
// Files are spread by how long each took last time (scripts/test-times.json, in seconds; a new file counts as 60), the
// longest first onto the share with the least so far. Every test has a time limit, so a hung test fails in minutes
// instead of holding the job until GitHub's own limit.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dirname, "..")
const TIMES: Record<string, number> = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/test-times.json"), "utf8"))
/** A single test (one test() call) that runs longer than this fails. */
export const TEST_TIMEOUT_MS = 240_000

export function testFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, e.name)
      if (e.isDirectory() && e.name !== "node_modules") walk(rel)
      else if (e.name.endsWith(".test.ts")) out.push(rel)
    }
  }
  walk("test")
  for (const p of fs.readdirSync(path.join(ROOT, "packages"))) if (fs.existsSync(path.join(ROOT, "packages", p, "test"))) walk(`packages/${p}/test`)
  return out.sort()
}

export function shares(n: number): { files: string[]; seconds: number }[] {
  const out = Array.from({ length: n }, () => ({ files: [] as string[], seconds: 0 }))
  const files = testFiles().map((f) => ({ f, s: TIMES[f] ?? 60 })).sort((a, b) => b.s - a.s || a.f.localeCompare(b.f))
  for (const { f, s } of files) {
    const least = out.reduce((a, b) => (b.seconds < a.seconds ? b : a))
    least.files.push(f)
    least.seconds += s
  }
  return out
}

if (import.meta.main) {
  const arg = process.argv[2] ?? ""
  if (arg === "--list") {
    const n = Number(process.argv[3] ?? 4)
    shares(n).forEach((s, i) => console.log(`${i + 1}/${n}  ~${Math.round(s.seconds / 60)} min  ${s.files.join(" ")}`))
    process.exit(0)
  }
  const m = /^(\d+)\/(\d+)$/.exec(arg)
  if (!m || Number(m[1]) < 1 || Number(m[1]) > Number(m[2])) {
    console.error("Say which share to run, like: node scripts/test-shard.ts 1/4")
    process.exit(2)
  }
  const files = shares(Number(m[2]))[Number(m[1]) - 1]!.files
  console.log(`Share ${arg}: ${files.join(", ")}`)
  const r = spawnSync(process.execPath, ["--no-wasm-code-gc", "--import", "./packages/singular/src/register.js", "--test", "--test-concurrency=1", `--test-timeout=${TEST_TIMEOUT_MS}`, ...files], { cwd: ROOT, stdio: "inherit" })
  process.exit(r.status ?? 1)
}
