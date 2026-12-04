import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { test } from "node:test"
import { promisify } from "node:util"
import pg from "pg"
import { refuse } from "../base/storage/sql.ts"
import { BIN, freshDb, manifest, notes, repo, rm, VIEW } from "./helpers.ts"

const exec = promisify(execFile)

test("the SQL policy keeps routine definitions out of plugin queries and migrations", () => {
  const definition = "create function answer() returns int language sql as 'select 1'"
  for (const use of ["query", "migration"] as const) {
    assert.match(refuse(definition, use) ?? "", /may not make functions or procedures/)
  }
  assert.equal(refuse("select 1", "query"), undefined)
})

test("a refused candidate leaves the old app's data and columns usable", async () => {
  const db = await freshDb()
  const original = repo({ notes: notes() })
  const candidate = repo({
    notes: {
      ...notes(),
      "migrations/002-change.sql": "-- second step\nupdate notes set text = 'Changed by candidate';\nalter table notes drop column text;\n",
    },
    reports: {
      "plugin.json": manifest("reports"),
      "views/list.tsx": VIEW,
      "tools/daily.ts": 'throw new Error("Report setup is incomplete")',
    },
  })
  const env = { ...process.env, NODE_OPTIONS: "", DATABASE_URL: db.url }
  const migrate = (cwd: string) => exec(process.execPath, [BIN, "migrate", "--json"], { cwd, env })
  const sql = new pg.Client({ connectionString: db.url })
  try {
    await migrate(original)
    await sql.connect()
    const role = await sql.query(`select
      rolsuper or rolcreaterole or rolcreatedb or rolbypassrls as broad,
      has_table_privilege(rolname, 'singular_storage.files', 'SELECT') as reads_storage
      from pg_roles where rolname = 'plugin_notes'`)
    assert.deepEqual(role.rows, [{ broad: false, reads_storage: false }])
    await sql.query("insert into plugin_notes.notes (text) values ('Before the update')")
    await assert.rejects(migrate(candidate), (error: Error & { stdout?: string; code?: number }) => {
      assert.equal(error.code, 1)
      assert.match(error.stdout ?? "", /"name":"reports","state":"failed"/)
      assert.match(error.stdout ?? "", /Report setup is incomplete/)
      return true
    })
    await sql.query("insert into plugin_notes.notes (text) values ('After the refusal')")
    assert.deepEqual((await sql.query("select text from plugin_notes.notes order by id")).rows, [
      { text: "Before the update" }, { text: "After the refusal" },
    ])
    await migrate(original)
  } finally {
    await sql.end()
    await db.drop()
    rm(original)
    rm(candidate)
  }
})
