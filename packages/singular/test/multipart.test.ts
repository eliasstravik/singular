import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { AwsClient } from "aws4fetch"
import { uploadFile } from "../src/filestore.ts"

test("backups above the single PUT limit upload in bounded parts and abort on a failed completion", async (t) => {
  const size = 5 * 1024 ** 3 + 1
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "singular-multipart-"))
  try {
    const file = path.join(dir, "big")
    await fs.writeFile(file, "")
    await fs.truncate(file, size)
    const aws = new AwsClient({ accessKeyId: "test-key", secretAccessKey: "test-signature", service: "s3", region: "us-east-1" })
    let fail = false
    let aborted = 0
    const lengths: number[] = []
    t.mock.method(globalThis, "fetch", async (input: Request, init?: RequestInit) => {
      const url = new URL(input.url)
      if (input.method === "DELETE") {
        assert.equal(url.searchParams.get("uploadId"), "first&second")
        aborted++
        return new Response(null, { status: 204 })
      }
      if (url.searchParams.has("uploads")) return new Response("<UploadId>first&amp;second</UploadId>")
      assert.equal(url.searchParams.get("uploadId"), "first&second")
      if (input.method === "PUT") {
        assert.equal(Number(url.searchParams.get("partNumber")), lengths.length + 1)
        lengths.push(Number(input.headers.get("content-length")))
        await (init?.body as ReadableStream | undefined)?.cancel()
        return new Response(null, { headers: { etag: '"tag"' } })
      }
      const xml = await input.text()
      assert.equal((xml.match(/<PartNumber>/g) ?? []).length, lengths.length)
      return new Response(fail ? "<Error>Failed</Error>" : "<CompleteMultipartUploadResult/>")
    })
    const url = "https://s3.example.test/bucket/backup"
    const done = await uploadFile(aws, url, file)
    assert.equal(done.ok, true)
    assert.equal(lengths.reduce((a, b) => a + b, 0), size)
    assert.equal(Math.max(...lengths), 64 * 1024 ** 2)
    assert.equal(aborted, 0)
    lengths.length = 0
    fail = true
    await assert.rejects(uploadFile(aws, url, file), /failed to finish/)
    assert.equal(aborted, 1)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
