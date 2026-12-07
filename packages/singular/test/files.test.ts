// Files on the disk or in object storage (the S3 API): the same calls either way, signed addresses for a browser's
// upload and download straight to object storage, and a stand-in on 127.0.0.1 that checks every signature.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { diskStore, filesOrigin, s3PlaceFromEnv, s3Store } from "../src/filestore.ts"
import { s3Env, startS3 } from "./s3.ts"

test("the file store: disk and object storage answer the same, and signed addresses work only as signed", async () => {
  const s3 = await startS3()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-files-"))
  try {
    for (const store of [diskStore(dir), s3Store(s3PlaceFromEnv(s3Env(s3))!)]) {
      const key = "notes/f_abcdefghijklmnopqrstuvwx"
      await store.put(key, Buffer.from("hello"), "text/plain")
      assert.equal((await store.get(key))!.toString(), "hello", store.kind)
      assert.deepEqual(await store.head(key), { size: 5 })
      assert.deepEqual(await store.list("notes/"), [key])
      await store.remove(key)
      assert.equal(await store.get(key), undefined)
      assert.equal(await store.head(key), undefined)
      await assert.rejects(store.put("../etc/passwd", Buffer.from("x")), /not a file's key/)
    }
    assert.equal(s3.refused, 0, "every request the store sent was signed right")
    assert.ok(s3.objects.size === 0)

    // A browser sends a file straight to object storage with a signed address, and fetches it the same way.
    const store = s3Store(s3PlaceFromEnv(s3Env(s3))!)
    const key = "notes/f_signedupload000000000000"
    const up = (await store.uploadUrl(key, "image/png", 300))!
    assert.match(up, /X-Amz-Signature=/)
    assert.equal((await fetch(up, { method: "PUT", body: "PNGDATA", headers: { "content-type": "image/png" } })).status, 200)
    assert.equal(s3.objects.get(`acme/${key}`)!.body.toString(), "PNGDATA", "under the prefix")
    assert.equal((await fetch(up, { method: "PUT", body: "x", headers: { "content-type": "text/html" } })).status, 403, "another type than signed")
    const down = (await store.downloadUrl(key, "Kvitto 1.png", "image/png", 300))!
    const got = await fetch(down)
    assert.equal(got.status, 200)
    assert.equal(await got.text(), "PNGDATA")
    assert.match(got.headers.get("content-disposition")!, /filename\*=UTF-8''Kvitto%201\.png/)
    assert.equal((await fetch(down.replace("notes", "other"))).status, 403, "a changed address")
    assert.equal((await fetch(down.replace(/X-Amz-Expires=\d+/, "X-Amz-Expires=99999"))).status, 403, "a longer life than signed")
    const old = (await store.downloadUrl(key, "a", "image/png", 1))!
    await new Promise((r) => setTimeout(r, 2100))
    assert.equal((await fetch(old)).status, 403, "an expired address")
    // The disk gives none: the app sends and takes files itself there.
    assert.equal(await diskStore(dir).uploadUrl(key, "image/png", 60), undefined)
    assert.throws(() => s3PlaceFromEnv({ SINGULAR_FILES_S3: "s3://b/p" }), /needs SINGULAR_FILES_S3_KEY_ID/)
  } finally {
    await s3.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

const DOCS = {
  "plugin.json": JSON.stringify({ name: "docs", title: "Docs", about: "Files.", places: { users: { tools: ["save"] } } }),
  "views/list.tsx": `export default function L() { return null }\n`,
  "tools/save.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Save a text.", input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, run: (i: { text: string }, ctx) => ctx.files.save(i.text, { name: "note.txt" }) })
`,
  "tools/read.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Read one.", input: { type: "object", properties: { handle: { type: "string" } }, required: ["handle"] }, run: async (i: { handle: string }, ctx) => { const f = await ctx.files.read(i.handle); return f ? { ...f, data: f.data.toString() } : null } })
`,
  "tools/list.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "Every file.", run: (_i, ctx) => ctx.files.list() })
`,
  "tools/up.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "An upload address.", input: { type: "object", properties: { max: { type: "number" } } }, run: (i: { max?: number }, ctx) => ctx.files.uploadLink({ name: "Kvitto.png", type: "image/png", maxBytes: i.max ?? 1000 }) })
`,
  "tools/done.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Keep an upload.", input: { type: "object", properties: { handle: { type: "string" } }, required: ["handle"] }, run: (i: { handle: string }, ctx) => ctx.files.done(i.handle) })
`,
  "tools/link.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "View", about: "A download address.", input: { type: "object", properties: { handle: { type: "string" } }, required: ["handle"] }, run: (i: { handle: string }, ctx) => ctx.files.link(i.handle) })
`,
  "tools/remove.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Delete", about: "Remove one.", input: { type: "object", properties: { handle: { type: "string" } }, required: ["handle"] }, run: (i: { handle: string }, ctx) => ctx.files.remove(i.handle) })
`,
}

for (const where of ["disk", "object storage"] as const) {
  test(`ctx.files on ${where}: save, read, a browser's upload straight to its address, a download address, remove`, async () => {
    const { DEV_OWNER, Loader } = await import("../src/loader.ts")
    const { serve } = await import("../src/dev.ts")
    const { repo, rm } = await import("./helpers.ts")
    const s3 = await startS3()
    const env = s3Env(s3)
    const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
    if (where === "object storage") Object.assign(process.env, env)
    const root = repo({ docs: DOCS })
    const l = new Loader(root, { mode: "dev", log: () => {} })
    try {
      await l.start()
      assert.equal(l.plugin("docs")!.state, "running", l.plugin("docs")!.problem)
      const server = await serve(l, where === "disk" ? 4791 : 4792)
      try {
        const call = (t: string, i: unknown = {}) => l.call(`docs.${t}`, i, DEV_OWNER) as Promise<any>
        const saved = await call("save", { text: "hej" })
        assert.equal((await call("read", { handle: saved.handle })).data, "hej")
        if (where === "object storage") assert.ok(s3.objects.has(`acme/docs/${saved.handle}`), "kept in object storage, under the prefix")

        // A browser's upload: an address, the file sent there with PUT, then done() keeps it.
        const up = await call("up")
        assert.equal(up.method, "PUT")
        if (where === "object storage") assert.ok(up.url.startsWith(s3.url), "straight to object storage")
        else assert.ok(up.url.startsWith(server.address + "/_files/up/"), "to Singular itself")
        assert.equal((await call("list")).length, 1, "a file still on its way is not listed")
        await assert.rejects(call("done", { handle: up.handle }), /not arrived/)
        assert.equal((await fetch(up.url, { method: "PUT", body: "PNG-BYTES", headers: up.headers })).status, 200)
        const kept = await call("done", { handle: up.handle })
        assert.equal(kept.size, 9)
        assert.equal(kept.name, "Kvitto.png")
        assert.equal((await call("list")).length, 2)
        // Too big for what the upload allowed: not kept.
        const small = await call("up", { max: 3 })
        const sent = await fetch(small.url, { method: "PUT", body: "TOO-BIG", headers: small.headers })
        if (where === "disk") assert.equal(sent.status, 413)
        else await assert.rejects(call("done", { handle: small.handle }), /more than the 3/)

        // A download address, good for minutes; a changed one is refused.
        const link = await call("link", { handle: kept.handle })
        const got = await fetch(link)
        assert.equal(got.status, 200)
        assert.equal(await got.text(), "PNG-BYTES")
        assert.match(got.headers.get("content-disposition")!, /Kvitto\.png/)
        // A player seeks: one byte range answers 206 with just those bytes (object storage answers ranges itself).
        if (where === "disk") {
          const part = await fetch(link, { headers: { range: "bytes=4-6" } })
          assert.equal(part.status, 206)
          assert.equal(await part.text(), "BYT")
          assert.equal(part.headers.get("content-range"), "bytes 4-6/9")
          assert.equal(got.headers.get("accept-ranges"), "bytes")
          assert.equal(await (await fetch(link, { headers: { range: "bytes=-3" } })).text(), "TES")
          assert.equal((await fetch(link, { headers: { range: "bytes=20-" } })).status, 416)
        }
        const changed = link.slice(0, -5) + (link.at(-5) === "a" ? "b" : "a") + link.slice(-4)
        assert.equal((await fetch(changed)).status, 403, "a changed address")
        assert.equal(await call("link", { handle: "f_nothere00000000000000000" }), null)

        // A user's own file: in their copy of their data, and gone when they are erased.
        const anna = { id: "u_anna", name: "Anna", role: "Guest", kind: "user" } as any
        const hers = (await l.call("docs.save", { text: "Annas fil" }, anna)) as any
        const storage = l.need<any>("storage")
        assert.deepEqual((await storage.userFiles("u_anna")).map((f: any) => f.data.toString()), ["Annas fil"])
        await storage.erase("u_anna")
        assert.deepEqual(await storage.userFiles("u_anna"), [])
        assert.equal(await call("read", { handle: hers.handle }), null)
        if (where === "object storage") assert.ok(!s3.objects.has(`acme/docs/${hers.handle}`), "erased from object storage too")

        assert.equal(await call("remove", { handle: kept.handle }), true)
        assert.equal((await fetch(link)).status, 404)
        if (where === "object storage") {
          assert.ok(!s3.objects.has(`acme/docs/${kept.handle}`))
          assert.equal(s3.refused, 1, "only the changed address was refused")
        }
      } finally {
        await server.close()
      }
    } finally {
      await l.stop()
      for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]
      else process.env[k] = v
      await s3.close()
      rm(root)
    }
  })
}

test("the files' origin, for the screens' security policy: object storage's endpoint, nothing for the disk", () => {
  assert.equal(filesOrigin({}), undefined)
  assert.equal(filesOrigin({ SINGULAR_FILES_S3: "s3://media/acme?endpoint=https://storage.example.com:9000/x&region=auto" }), "https://storage.example.com:9000")
  assert.equal(filesOrigin({ SINGULAR_FILES_S3: "s3://media" }), "https://s3.amazonaws.com")
  assert.equal(filesOrigin({ SINGULAR_FILES_S3: "s3://media?endpoint=javascript:alert(1)" }), undefined)
})
