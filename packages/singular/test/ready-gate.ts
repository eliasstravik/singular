import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import ts from "typescript"

const exec = promisify(execFile)

const checks = {
  "ready-copies.smoke.ts": ["two installed servers share agent sessions, keys and file downloads"],
  "ready-update.smoke.ts": [
    "the SQL policy keeps routine definitions out of plugin queries and migrations",
    "a refused candidate leaves the old app's data and columns usable",
  ],
  "postgres.test.ts": ["the same agent key gets a retryable 503 during a Postgres outage and works again"],
  "client-retries.test.ts": ["five parallel retries take one turn across two client doors, and a wide client cannot grant access"],
  "frames.test.ts": [
    "the plugin pipe accepts split frames and rejects invalid JSON and lengths",
    "a combined tool result is refused before it fills the pipe",
    "a plugin startup exception leaves the healthy plugin working",
    "the Linux plugin worker reports only the permissions its manifest grants",
  ],
  "embedded-timeout.test.ts": [
    "the built-in database stops a late query, rolls that transaction back, and opens again",
    "development uses the system sandbox where it is available",
  ],
  "triggers.test.ts": ["a scheduled job runs while three thousand jobs wait on the ordinary queue"],
  "people.test.ts": [
    "the owner link, the second step, signing in and out",
    "members: invitations, the four roles, and you can only let in people below you",
  ],
  "agent.test.ts": [
    "an agent app signs in once as its person and uses search, execute and show",
    "one consent uses the app as the person, even with old form fields; revoking a link ends it at once",
  ],
  "router.test.ts": [
    "the server: its own names only, HEAD as GET, a JSON 404",
    "failures are told: every request has an id; ready means the database answers; the log's levels; an alert posted to SINGULAR_ALERT_URL",
  ],
  "plugins.test.ts": ["the deployed app and its owner connector cannot change plugin code"],
  "hosting.test.ts": ["the server command issues a working key for an owner-created link"],
  "updater-order.test.ts": ["the updater runs second steps only once the replacement answers, and goes back when it crashes early"],
  "storage.test.ts": ["a version tried beside the running one (the updater's candidate) runs only what adds: a second step waits until it has taken over"],
  "backup-stream.test.ts": [
    "backup archive and database restore use files on disk",
    "the app streams a backup and restores its database and files",
    "an interrupted backup leaves no staging files on restart, and a live backup keeps its files",
  ],
}

const rolloutCheck = {
  "ready-rollout.smoke.ts": ["the updater rolls back a failed replacement image and keeps the old rows"],
}

function fixtures(pkg: string, files: string[]) {
  const tests = path.join(pkg, "runtime", "test")
  fs.mkdirSync(tests)
  for (const name of ["helpers.ts", "s3.ts", "large-backup.smoke.ts", ...files]) {
    const source = fs.readFileSync(path.join(import.meta.dirname, name), "utf8")
    const compiled = ts.transpileModule(source, {
      fileName: name,
      compilerOptions: { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true, rewriteRelativeImportExtensions: true },
    })
    fs.writeFileSync(path.join(tests, name.replace(/\.ts$/, ".js")), compiled.outputText)
  }
  return tests
}

function heavy(tests: string, database?: string): Promise<void> {
  const root = path.resolve(tests, "../../../../..")
  const args = [
    "run", "--rm", "--network", "host", "--memory=2g", "--memory-swap=2g",
    "--user", `${process.getuid!()}:${process.getgid!()}`,
    "--volume", `${root}:${root}`, "--volume", `${process.execPath}:/gate-node:ro`,
    "--env", `SINGULAR_DRILL_DIR=${root}`, "--env", "SINGULAR_GATE_HEAVY=1",
    ...(database ? ["--env", `SINGULAR_TEST_DATABASE_URL=${database}`] : []),
    "--entrypoint", "/gate-node", "postgres:17",
    "--no-wasm-code-gc", path.join(tests, "large-backup.smoke.js"),
  ]
  console.log(`Large backup drill with a hard 2 GiB limit (${database ? "Postgres" : "embedded"})`)
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { stdio: "inherit" })
    child.on("error", reject)
    child.on("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`Large backup drill failed: ${signal ?? code}`)))
  })
}

/** Only test fixtures are copied beside the installed runtime. No checkout code is copied into it. */
export async function runInstalledChecks(pkg: string, env: NodeJS.ProcessEnv) {
  const database = env.SINGULAR_TEST_DATABASE_URL
  assert.ok(database, "Set SINGULAR_TEST_DATABASE_URL to a throwaway Postgres 17 server on 127.0.0.1.")
  assert.equal(new URL(database).hostname, "127.0.0.1", "The gate uses a Postgres server on 127.0.0.1.")
  const selected = env.SINGULAR_GATE_HEAVY === "1" ? { ...checks, ...rolloutCheck } : checks
  const files = Object.keys(selected)
  const dir = fixtures(pkg, files)
  const names = Object.values(selected).flat()
  const pattern = names.map((name) => `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`).join("|")
  const args = [
    "--no-wasm-code-gc", "--import", path.join(pkg, "runtime", "src", "register.js"),
    "--test", "--test-concurrency=1", "--test-timeout=240000", "--test-reporter=tap", "--test-name-pattern", pattern,
    ...files.map((name) => path.join(dir, name.replace(/\.ts$/, ".js"))),
  ]
  const output = await exec(process.execPath, args, {
    // Node's test runner won't spawn tests from a subprocess that inherits its own worker marker.
    cwd: dir,
    env: { ...env, NODE_TEST_CONTEXT: undefined, DATABASE_URL: "", SINGULAR_PLUGIN_WALL: "", SINGULAR_TEST_OUTAGE_SECONDS: "30" },
    maxBuffer: 8 * 1024 ** 2,
  }).catch((error) => {
    if (error.stdout) process.stdout.write(error.stdout)
    if (error.stderr) process.stderr.write(error.stderr)
    throw new Error("An installed-package check failed.")
  })
  const lines = output.stdout.split("\n")
  for (const name of names) {
    assert.ok(lines.some((line) => /^ok \d+ /.test(line) && line.endsWith(` - ${name}`)), `No passing result for: ${name}`)
    console.log(`Passed: ${name}`)
  }
  if (env.SINGULAR_GATE_HEAVY === "1") {
    await heavy(dir)
    await heavy(dir, database)
  }
}
