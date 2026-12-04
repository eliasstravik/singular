// Own rows: the database itself holds "a user reaches only their own rows" (Postgres row-level security written by
// Storage from a plugin's "tables"), through real tools, on the embedded database and, when
// SINGULAR_TEST_DATABASE_URL is set, on a Postgres server. Also the burst: 2,000 bookings at once for 28 free spots.
import assert from "node:assert/strict"
import fs from "node:fs"
import { test } from "node:test"
import { DEV_OWNER, Loader } from "../src/loader.ts"
import type { Person } from "../src/types.ts"
import { freshDb, manifest, repo, rm, VIEW } from "./helpers.ts"

const anna: Person = { id: "u_anna", name: "Anna", role: "Guest", kind: "user" }
const bo: Person = { id: "u_bo", name: "Bo", role: "Guest", kind: "user" }
const staffer: Person = { id: "m_staff", name: "Sam", role: "Member" }

const sql = (does = "View") => `import { tool } from "@eliasstravik/singular"
export default tool({ does: "${does}", about: "Run SQL.", input: { type: "object", properties: { sql: { type: "string" }, params: { type: "array" } }, required: ["sql"] },
  run: (i: { sql: string; params?: unknown[] }, ctx) => ctx.db.query(i.sql, i.params ?? []) })
`

/** A bookings plugin as the design writes it: classes anyone may read, bookings owned by a user, notes for staff only. */
export const bookings = (): Record<string, string> => ({
  "plugin.json": manifest("bookings", {
    places: { users: { tools: ["mine", "book", "sql"] } },
    tables: { bookings: { users: "own", onErase: "delete" }, classes: { users: "read" }, notes: { members: "own" } },
  }),
  "views/list.tsx": VIEW,
  "migrations/001-bookings.sql": `create table classes (id bigint generated always as identity primary key, name text not null, spots int not null, taken int not null default 0);
create table bookings (id bigint generated always as identity primary key, user_id text not null, class bigint not null references classes (id), at timestamptz not null default now());
create table staff_notes (id bigint generated always as identity primary key, text text not null);
create table notes (id bigint generated always as identity primary key, member_id text not null, text text not null);
`,
  "tools/sql.ts": sql("Edit"),
  "tools/mine.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "The signed-in user's bookings: no WHERE on the user, the database adds it.", run: (_i, ctx) => ctx.db.query("select user_id from bookings order by id") })
`,
  "tools/book.ts": `import { tool, Refusal } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Book a class.", input: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
  run: ({ id }: { id: number }, ctx) => ctx.db.tx(async (db) => {
    const spot = await db.asPlugin.one("update classes set taken = taken + 1 where id = $1 and taken < spots returning id", [id])
    if (!spot) throw new Refusal("declined", "That class is full.")
    return db.one("insert into bookings (user_id, class) values ($1, $2) returning id", [ctx.person.id, id])
  }) })
`,
})

async function sevenChecks(l: Loader) {
  const run = (who: Person, q: string, params: unknown[] = []) => l.call("bookings.sql", { sql: q, params }, who) as Promise<any[]>
  await run(staffer, "insert into classes (name, spots) values ('Yoga', 30)")
  await run(staffer, "insert into bookings (user_id, class) values ('u_anna', 1), ('u_bo', 1)")
  await run(staffer, "insert into staff_notes (text) values ('private')")

  // 1. A bare select returns only the user's own row: the tool has no WHERE on the user.
  assert.deepEqual(await l.call("bookings.mine", {}, anna), [{ user_id: "u_anna" }])
  // 2. Writing a row for someone else is refused by the database.
  await assert.rejects(run(anna, "insert into bookings (user_id, class) values ('u_bo', 1)"), /row-level security/)
  // 3. Deleting another user's row removes nothing.
  assert.deepEqual(await run(anna, "delete from bookings where user_id = 'u_bo' returning id"), [])
  // 4. A table the manifest does not name is closed.
  await assert.rejects(run(anna, "select * from staff_notes"), /permission denied for table staff_notes/)
  // 5. A read-only table can be read, not changed.
  assert.equal((await run(anna, "select name from classes"))[0].name, "Yoga")
  await assert.rejects(run(anna, "update classes set spots = 1000"), /permission denied for table classes/)
  // 6. Switching to another user's identity is refused.
  await assert.rejects(run(anna, "select set_config('singular.users', 'u_bo', true)"), /not allowed|permission denied/)
  await assert.rejects(run(anna, "set local singular.users = 'u_bo'"), /not allowed/)
  await assert.rejects(run(anna, "alter table bookings disable row level security"), /written by the base|not allowed|must be owner/)
  // 7. A member (the team's tool) still sees every row.
  assert.equal((await run(staffer, "select * from bookings")).length, 2)
  assert.equal((await run(DEV_OWNER, "select * from bookings")).length, 2)
  // One rule for everyone: notes are a member's own; the owner and admins see all.
  await run(staffer, "insert into notes (member_id, text) values ('m_staff', 'mine')")
  await run(DEV_OWNER, "insert into notes (member_id, text) values ('owner', 'the owner''s')")
  assert.deepEqual((await run(staffer, "select text from notes")).map((r) => r.text), ["mine"])
  await assert.rejects(run(staffer, "insert into notes (member_id, text) values ('owner', 'sneaky')"), /row-level security/)
  assert.equal((await run(DEV_OWNER, "select text from notes")).length, 2)
  // A user's files are their own.
}

/** 2,000 bookings at once for 28 free spots, through the real tool: exactly 28 get one. */
async function burst(l: Loader) {
  const run = (who: Person, q: string) => l.call("bookings.sql", { sql: q }, who) as Promise<any[]>
  const [c] = await run(staffer, "insert into classes (name, spots, taken) values ('Spin', 30, 2) returning id")
  const t = Date.now()
  const users = Array.from({ length: 2000 }, (_, i): Person => ({ id: `u_${i}`, name: `U${i}`, role: "Guest", kind: "user" }))
  const results = await Promise.allSettled(users.map((u) => l.call("bookings.book", { id: c.id }, u)))
  const ms = Date.now() - t
  const ok = results.filter((r) => r.status === "fulfilled").length
  const full = results.filter((r) => r.status === "rejected" && /full/.test(String((r as any).reason?.message))).length
  const other = results.filter((r) => r.status === "rejected" && !/full/.test(String((r as any).reason?.message)))
  assert.equal(other.length, 0, String((other[0] as any)?.reason))
  assert.equal(ok, 28)
  assert.equal(full, 1972)
  const [cls] = await run(staffer, `select taken from classes where id = ${c.id}`)
  assert.equal(cls.taken, 30)
  const [n] = await run(staffer, `select count(*)::int as n from bookings where class = ${c.id}`)
  assert.equal(n.n, 28)
  return ms
}

test("own rows on the embedded database: the seven checks, through real tools", async () => {
  const root = repo({ bookings: bookings() })
  const l = new Loader(root, { mode: "dev", log: () => {} })
  await l.start()
  try {
    assert.equal(l.plugin("bookings")!.state, "running", l.plugin("bookings")!.problem)
    await sevenChecks(l)
    const ms = await burst(l)
    console.log(`embedded: 2000 bookings for 28 spots through the tool in ${ms} ms`)
  } finally {
    await l.stop()
    rm(root)
  }
})

test("a rule naming a missing column or table stops the plugin with a plain line; an owned table must say onErase", async () => {
  const b = bookings()
  const root = repo({ bookings: { ...b, "plugin.json": manifest("bookings", { tables: { bookings: { users: "own", owner: "member", onErase: "delete" } } }) } })
  const l = new Loader(root, { mode: "dev", log: () => {} })
  await l.start()
  try {
    assert.match(l.plugin("bookings")!.problem!, /The table "bookings" has no column "member"/)
    fs.writeFileSync(`${root}/plugins/bookings/plugin.json`, manifest("bookings", { tables: { bookings: { users: "own" } } }))
    assert.match((await l.reload("bookings"))!.problem!, /onErase/)
    fs.writeFileSync(`${root}/plugins/bookings/plugin.json`, manifest("bookings", { tables: { nothere: { users: "read" } } }))
    assert.match((await l.reload("bookings"))!.problem!, /no such table/)
  } finally {
    await l.stop()
    rm(root)
  }
})

test("own rows on a Postgres server: the seven checks and the burst", { skip: process.env.SINGULAR_TEST_DATABASE_URL ? false : "SINGULAR_TEST_DATABASE_URL is not set" }, async () => {
  const db = await freshDb()
  const root = repo({ bookings: bookings() })
  const old = { url: process.env.DATABASE_URL, pool: process.env.SINGULAR_DB_POOL }
  process.env.DATABASE_URL = db.url
  process.env.SINGULAR_DB_POOL = "40"
  const l = new Loader(root, { mode: "real", dataDir: fs.mkdtempSync(root + "-data-"), log: () => {} })
  try {
    await l.start()
    assert.equal(l.plugin("bookings")!.state, "running", l.plugin("bookings")!.problem)
    await sevenChecks(l)
    const ms = await burst(l)
    console.log(`postgres: 2000 bookings for 28 spots through the tool in ${ms} ms (pool 40)`)
  } finally {
    await l.stop()
    if (old.url === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = old.url
    if (old.pool === undefined) delete process.env.SINGULAR_DB_POOL
    else process.env.SINGULAR_DB_POOL = old.pool
    await db.drop()
    rm(root)
  }
})

test("team rows by place: a member of Södermalm sees only its rows, through a tool and through raw SQL; an admin sees all", async () => {
  const { serve } = await import("../src/dev.ts")
  const { Browser } = await import("./helpers.ts")
  const { codeAt, stepNow } = await import("../base/members/secrets.ts")
  const PW = "correct horse battery"
  const root = repo(
    {
      shops: {
        "plugin.json": manifest("shops", { tables: { sales: { members: "place" } } }),
        "views/list.tsx": VIEW,
        "migrations/001-sales.sql": "create table sales (id bigint generated always as identity primary key, place_id text not null, amount int not null);\n",
        "tools/sql.ts": sql("Edit"),
        "tools/list.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Every sale this person may see: no WHERE on the place, the database adds it.", run: (_i, ctx) => ctx.db.query("select place_id, amount from sales order by id") })
`,
      },
    },
    { people: true },
  )
  const l = new Loader(root, { mode: "real", log: () => {} })
  await l.start()
  const server = await serve(l, 4771)
  try {
    assert.equal(l.plugin("shops")!.state, "running", l.plugin("shops")!.problem)
    const people = l.need<any>("people")
    const owner = new Browser(server.address)
    await owner.go((await people.ownerLink()).link, { email: "elias@acme.example", password: PW })
    const key = /Or type this key: ([A-Z2-7 ]+)</.exec((await owner.go("/sign-in/setup")).text)![1]!.replace(/ /g, "")
    await owner.go("/sign-in/setup", { code: codeAt(key, stepNow()) })
    const { result: inv } = await owner.call("members.invite", { email: "kaj@acme.example", role: "Member" })
    const kaj = new Browser(server.address)
    assert.equal((await kaj.go(inv.link, { name: "Kaj", password: PW })).status, 303)
    assert.ok((await owner.call("members.share_general", { plugin: "shops", general: "business" })).ok)
    const soder = (await owner.call("members.group_make", { name: "Södermalm", members: ["kaj@acme.example"], place: true })).result
    assert.equal(soder.place, true)
    const kungs = (await owner.call("members.group_make", { name: "Kungsholmen", place: true })).result
    const sql1 = (b: InstanceType<typeof Browser>, q: string, params: unknown[] = []) => b.call("shops.sql", { sql: q, params })
    assert.ok((await sql1(owner, "insert into sales (place_id, amount) values ($1, 100), ($2, 200)", [soder.id, kungs.id])).ok)

    // Through a tool: only Södermalm's row. Through raw SQL as the plugin: the same; writing to another place is refused.
    assert.deepEqual((await kaj.call("shops.list", {})).result, [{ place_id: soder.id, amount: 100 }])
    assert.deepEqual((await sql1(kaj, "select amount from sales")).result, [{ amount: 100 }])
    assert.match(String((await sql1(kaj, "insert into sales (place_id, amount) values ($1, 5)", [kungs.id])).message), /row-level security/)
    assert.deepEqual((await sql1(kaj, "update sales set amount = 0 where place_id = $1 returning id", [kungs.id])).result, [])
    // The owner (and admins) see every place.
    assert.equal((await owner.call("shops.list", {})).result.length, 2)
    // A group that is no longer a place gives no rows.
    assert.ok((await owner.call("members.group_place", { group: "Södermalm", on: false })).ok)
    assert.deepEqual((await kaj.call("shops.list", {})).result, [])
  } finally {
    await server.close()
    await l.stop()
    rm(root)
  }
})
