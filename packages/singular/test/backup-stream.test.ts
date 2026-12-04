import assert from "node:assert/strict"
import { once } from "node:events"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { PGlite } from "@electric-sql/pglite"
import type { StorageApi } from "../base/storage/index.ts"
import { Loader } from "../src/loader.ts"
import { notes, repo, rm } from "./helpers.ts"
import { open, pack, restoreDb, restoreScratch, seal, unpack } from "../src/backup.ts"

test("backup archive and database restore use files on disk", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "singular-backup-"))
  try {
    const files = path.join(dir, "files")
    await fs.mkdir(files)
    await fs.writeFile(path.join(files, "receipt"), "A receipt")
    const db = new PGlite(path.join(dir, "before"))
    const original = path.join(dir, "original")
    try {
      await db.exec("create table notes (text text); insert into notes values ('before the backup');")
      await fs.writeFile(original, (await db.dumpDataDir("none")).stream() as any)
    } finally {
      await db.close()
    }

    const archive = path.join(dir, "archive")
    const sealed = path.join(dir, "archive.backup")
    const plain = path.join(dir, "unlocked")
    await pack(archive, { name: "test", kind: "embedded", roles: [], at: new Date().toISOString(), version: "0" }, original, files)
    await seal(archive, sealed, "test backup passphrase")
    await assert.rejects(open(sealed, plain, "incorrect"), /passphrase is wrong/)
    await open(sealed, plain, "test backup passphrase")
    const database = path.join(dir, "database")
    const restoredFiles = path.join(dir, "restored-files")
    const { meta, databaseBytes } = await unpack(plain, { database, files: restoredFiles })
    assert.equal(databaseBytes, (await fs.stat(original)).size)
    assert.equal(await fs.readFile(path.join(restoredFiles, "receipt"), "utf8"), "A receipt")
    assert.deepEqual(await restoreScratch(meta, database, { dataDir: dir }), { tables: 1 })
    await restoreDb(meta, database, { dataDir: dir })
    const restored = new PGlite(path.join(dir, "db"))
    try {
      assert.deepEqual((await restored.query("select * from notes")).rows, [{ text: "before the backup" }])
    } finally {
      await restored.close()
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test("the app streams a backup and restores its database and files", async () => {
  const prepared = process.env.LARGE_BACKUP_REPO
  const root = prepared ?? repo({ notes: notes() })
  const dest = await fs.mkdtemp(path.join(os.tmpdir(), "singular-restored-"))
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  try {
    const peak = (phase: string) => {
      if (process.env.LARGE_BACKUP_DRILL) console.log(`${phase} peak: ${process.resourceUsage().maxRSS} KiB`)
    }
    assert.equal((await loader.start()).ok, true)
    peak("App start")
    const storage = loader.need<StorageApi>("storage")!
    const database = path.join(dest, "database")
    const plain = path.join(dest, "plain")
    const encrypted = path.join(dest, "locked")
    const opened = path.join(dest, "opened")
    const extract = path.join(dest, "found")
    const files = path.join(dest, "source")
    const size = process.env.LARGE_BACKUP_DRILL ? 2 * 1024 ** 3 : 4096
    await fs.mkdir(files)
    await fs.writeFile(path.join(files, "receipt"), "Receipt")
    await fs.truncate(path.join(files, "receipt"), size)
    const snapshot = await storage.dump(database)
    await loader.stop()
    peak("Database snapshot")
    await pack(plain, { name: "test", kind: snapshot.kind, roles: snapshot.roles, at: new Date().toISOString(), version: "0" }, database, files)
    peak("Plain archive")
    await seal(plain, encrypted, "test backup passphrase")
    peak("Lock")
    await open(encrypted, opened, "test backup passphrase")
    peak("Unlock")
    const extracted = path.join(dest, "restored-database")
    const { meta } = await unpack(opened, { database: extracted, files: extract })
    assert.equal((await fs.stat(path.join(extract, "receipt"))).size, size)
    const receipt = await fs.open(path.join(extract, "receipt"))
    try {
      assert.equal((await receipt.read(Buffer.alloc(7), 0, 7, 0)).buffer.toString(), "Receipt")
    } finally {
      await receipt.close()
    }
    peak("Extraction")
    await restoreDb(meta, extracted, { dataDir: dest })
    const restored = new PGlite(path.join(dest, "db"))
    try {
      assert.deepEqual((await restored.query("select text from plugin_notes.notes")).rows, [{ text: "Order more flour" }])
    } finally {
      await restored.close()
    }
    console.log(`Locked, opened and restored the database and a ${size}-byte file.`)
  } finally {
    await loader.stop()
    if (!prepared) rm(root)
    await fs.rm(dest, { recursive: true, force: true })
  }
})

test("an interrupted backup leaves no staging files on restart, and a live backup keeps its files", { skip: process.platform !== "linux" }, async () => {
  const { spawn } = await import("node:child_process")
  const { cleanBackupStage, withBackupStage } = await import("../src/backup-stage.ts")
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "singular-interrupted-"))
  const stage = path.join(dir, ".backup-work")
  const stageModule = new URL(`../src/backup-stage.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`, import.meta.url)
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    import { withBackupStage } from ${JSON.stringify(stageModule.href)};
    await withBackupStage(process.argv[1], async (stage) => {
      writeFileSync(join(stage, "partial"), "an unfinished backup");
      process.stdout.write("staging\\n");
      process.stdin.resume();
      await new Promise(() => {});
    });
  `, dir], { stdio: ["pipe", "pipe", "inherit"] })
  const finished = once(child, "exit")
  try {
    const [ready] = await Promise.race([once(child.stdout!, "data"), finished])
    assert.equal(String(ready).trim(), "staging")
    cleanBackupStage(dir)
    assert.equal(await fs.readFile(path.join(stage, "partial"), "utf8"), "an unfinished backup")
    await assert.rejects(withBackupStage(dir, async () => {}), /already running/)
    child.kill("SIGKILL")
    await finished
    cleanBackupStage(dir)
    await assert.rejects(fs.stat(stage), { code: "ENOENT" })
    await withBackupStage(dir, async (fresh) => {
      assert.deepEqual(await fs.readdir(fresh), [])
      await fs.writeFile(path.join(fresh, "ready"), "next backup")
    })
    await assert.rejects(fs.stat(stage), { code: "ENOENT" })
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill()
    await finished
    await fs.rm(dir, { recursive: true, force: true })
  }
})

test("back-to-back backup requests wait for staging cleanup", async () => {
  const { withBackupStage } = await import("../src/backup-stage.ts")
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "singular-adjacent-"))
  const releaseDelay = Promise.withResolvers<void>()
  try {
    const first = withBackupStage(dir, async (stage) => {
      await fs.writeFile(path.join(stage, "running"), "previous response")
      await releaseDelay.promise
    })
    const second = withBackupStage(dir, async (stage) => {
      assert.deepEqual(await fs.readdir(stage), [])
    })
    const done = Promise.all([first, second])
    setTimeout(releaseDelay.resolve, 30)
    await done
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
