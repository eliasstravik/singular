import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { randomBytes } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { setTimeout as pause } from "node:timers/promises"
import { promisify } from "node:util"
import { composeFile, SECCOMP, updaterScript } from "../src/deploy.ts"
import { snapshot } from "../src/runtime.ts"
import { manifest, notes, write } from "./helpers.ts"

const exec = promisify(execFile)

test("the updater rolls back a failed replacement image and keeps the old rows", async () => {
  const packedRepo = path.resolve(import.meta.dirname, "../../../../..")
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "singular-rollout-"))
  const build = path.join(home, "build")
  const backups = path.join(home, "backups")
  const project = "singular-rollout-" + randomBytes(5).toString("hex")
  const old = project + ":old"
  const next = project + ":next"
  const docker = async (...args: string[]) => (await exec("docker", args, { maxBuffer: 8 * 1024 ** 2 })).stdout.trim()
  const dc = (...args: string[]) => docker("compose", "-p", project, "--env-file", path.join(home, ".env"), "-f", path.join(home, "compose.yaml"), "-f", path.join(home, "machine.yaml"), ...args)
  const sql = (statement: string) => dc("exec", "-T", "postgres", "psql", "-v", "ON_ERROR_STOP=1", "-U", "singular", "-d", "singular", "-qAt", "-c", statement)
  const healthy = async () => {
    const probe = "Promise.all(['http://127.0.0.1:3000/_singular/ready','http://vault:4300/health'].map(url=>fetch(url))).then(rs=>process.exit(rs.every(r=>r.ok)?0:1),()=>process.exit(1))"
    for (let i = 0; i < 50; i++) {
      const status = await dc("exec", "-T", "singular", "node", "-e", probe).then(() => true, () => false)
      if (status) return
      await pause(500)
    }
    assert.fail(await dc("logs", "--tail", "40", "singular", "vault"))
  }
  let registry: string | undefined
  let remote: string | undefined
  try {
    for (const dir of ["build", "data", "vault", "backups"]) fs.mkdirSync(path.join(home, dir))
    fs.writeFileSync(path.join(home, "vault", "backup.passphrase"), "Throwaway rollout drill passphrase\n", { mode: 0o600 })
    fs.writeFileSync(path.join(home, "seccomp.json"), SECCOMP)
    fs.writeFileSync(path.join(home, "compose.yaml"), composeFile())
    // Exercise the generated Compose stack without starting its web proxy or opening a host port to the app.
    fs.writeFileSync(path.join(home, "machine.yaml"), `services:
  singular:
    restart: "no"
    environment:
      SINGULAR_LISTEN: 127.0.0.1
  vault:
    networks: !override [inside]
    environment:
      SINGULAR_VAULT_LISTEN: vault
  postgres:
    command: ["postgres", "-c", "listen_addresses=postgres,localhost"]
`)
    fs.writeFileSync(path.join(home, "updater.sh"), updaterScript(), { mode: 0o700 })
    fs.writeFileSync(path.join(home, "updater.env"), `PROJECT=${project}\nCANDIDATE_TRIES=12\n`)
    registry = await docker("run", "--rm", "-d", "-p", "127.0.0.1::5000", "registry:2")
    const registryAddress = await docker("port", registry, "5000/tcp")
    assert.match(registryAddress, /^127\.0\.0\.1:\d+$/)
    const source = registryAddress + "/" + project
    remote = source + ":main"
    fs.writeFileSync(path.join(home, ".env"), [
      `SINGULAR_HOME=${home}`, `SINGULAR_BACKUPS=${backups}`, `SINGULAR_PROJECT=${project}`,
      `SINGULAR_UID=${process.getuid!() || 1000}`, `SINGULAR_GID=${process.getgid!() || 1000}`,
      "SINGULAR_ADDRESS=http://127.0.0.1:3000", "SINGULAR_RUNS_ON=machine", "SINGULAR_TIME_ZONE=UTC",
      `SINGULAR_IMAGE=${old}`, `SINGULAR_IMAGE_BEFORE=${old}`, `SINGULAR_IMAGE_FROM=${source}`,
      "SINGULAR_VAULT_TOKEN=local-rollout-fixture", "SINGULAR_VAULT_ALLOW=", "POSTGRES_PASSWORD=local-rollout-fixture",
    ].join("\n") + "\n")

    // Use the exact install from the registry smoke test. The fixture image adds the Postgres backup tools.
    const app = path.join(build, "app")
    fs.mkdirSync(app)
    fs.cpSync(path.join(packedRepo, "node_modules"), path.join(app, "node_modules"), {
      recursive: true,
      filter: (file) => file !== import.meta.dirname,
      verbatimSymlinks: true,
    })
    fs.copyFileSync(process.execPath, path.join(build, "node"))
    const config = JSON.parse(fs.readFileSync(path.join(packedRepo, "singular.json"), "utf8"))
    const spec = "./plugins/notes"
    // This drill tests updater rollback on the packed install. Its only application code is the reviewed
    // fixture below. No other extensions from the parent test or Linux namespace support are required.
    fs.copyFileSync(path.join(packedRepo, "package-lock.json"), path.join(app, "package-lock.json"))
    write(app, "plugins/notes", { ...notes(), "plugin.json": manifest("notes", { runtime: "application-v1" }) })
    const policy = () => JSON.stringify({ name: config.name, plugins: [...config.plugins.filter((p: string) => p.startsWith("base:")), spec], runtimes: { [spec]: snapshot(path.join(app, spec), app, "application-v1", undefined, true).revision } })
    fs.writeFileSync(path.join(app, "singular.json"), policy())
    write(build, "", {
      Dockerfile: `FROM postgres:17
COPY node /usr/local/bin/node
COPY app /app/repo
WORKDIR /app/repo
ENV PATH="/app/repo/node_modules/.bin:$PATH"
ENTRYPOINT []
CMD ["singular", "start"]
`,
    })
    await docker("build", "--network", "none", "-t", old, build)
    await dc("up", "-d", "singular", "vault")
    await healthy()
    assert.equal(await sql("insert into plugin_notes.notes (text) values ('Before the update') returning text"), "Before the update")
    const oldImage = await docker("image", "inspect", "-f", "{{.Id}}", old)

    const migration = "-- second step\nupdate notes set text = 'Changed by replacement';\n"
    write(app, "plugins/notes/migrations", { "002-change.sql": migration })
    write(build, "next", {
      Dockerfile: `FROM ${old}
COPY migration.sql /app/repo/plugins/notes/migrations/002-change.sql
COPY singular.json /app/repo/singular.json
COPY --chmod=755 start /fixture-start
ENTRYPOINT ["/fixture-start"]
CMD ["singular", "start"]
`,
      "migration.sql": migration,
      "singular.json": policy(),
      start: `#!/bin/sh
if [ "$SINGULAR_ROLE" != vault ] && [ "$SINGULAR_DEFER_MIGRATIONS" = 1 ]; then
  echo 'Fixture refused to start after the switch'
  exit 32
fi
exec "$@"
`,
    })
    await docker("build", "--network", "none", "-t", next, path.join(build, "next"))
    await docker("tag", next, remote)
    await docker("push", remote)
    await exec(path.join(home, "updater.sh"))
    const log = fs.readFileSync(path.join(home, "updater.log"), "utf8")
    assert.match(log, /refused .*started beside the old one but not on its own/, log)
    assert.match(log, /locked and kept|Backed up to/, log)
    assert.ok(fs.readdirSync(backups).some((file) => file.endsWith(".backup")))
    assert.equal(await docker("inspect", "-f", "{{.Image}}", `${project}-singular-1`), oldImage)
    await healthy()
    assert.equal(await sql("select text from plugin_notes.notes"), "Before the update")
    await sql("insert into plugin_notes.notes (text) values ('After rollback')")
    assert.equal(await sql("select text from plugin_notes.notes order by id"), "Before the update\nAfter rollback")
    console.log("The candidate passed its first health check. When the replacement failed to start, the updater restored the old image, kept the original row and accepted a new one.")
  } catch (error) {
    if (fs.existsSync(path.join(home, "updater.log"))) console.log(fs.readFileSync(path.join(home, "updater.log"), "utf8"))
    throw error
  } finally {
    await dc("down", "-v", "--remove-orphans").catch(() => undefined)
    if (registry) await docker("stop", registry).catch(() => undefined)
    const tags = await docker("images", "--format", "{{.Repository}}:{{.Tag}}", project).catch(() => "")
    await docker("image", "rm", ...tags.split("\n").filter(Boolean), ...(remote ? [remote] : [])).catch(() => undefined)
    fs.rmSync(home, { recursive: true, force: true })
  }
})
