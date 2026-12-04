// A stand-in for GitHub's private package registry, on 127.0.0.1: it answers npm the way a registry does (a
// package's document and its tarballs) and only with the right token, as a private package does. Nothing is
// published anywhere: the tarballs are packed here, from the source.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { PKG } from "./helpers.ts"

export const REGISTRY_TOKEN = "stand-in-registry-token"

export type StandInRegistry = { url: string; dir: string; asked: string[]; close: () => Promise<void> }

/**
 * Pack the framework from the source at each version given (its package.json's version changed in a copy), with a
 * changelog entry per version, and serve them. The newest is "latest".
 */
export async function registry(versions: string[], opts: { changelog?: (v: string) => string; whole?: boolean; starters?: boolean } = {}): Promise<StandInRegistry> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singular-registry-"))
  const name = JSON.parse(fs.readFileSync(path.join(PKG, "package.json"), "utf8")).name as string
  const files: Record<string, { file: string; integrity: string; shasum: string; manifest: Record<string, unknown> }> = {}
  for (const v of versions) {
    const pkg = JSON.parse(fs.readFileSync(path.join(PKG, "package.json"), "utf8"))
    const copy = path.join(dir, `src-${v}`)
    if (opts.whole) {
      if (v !== pkg.version || opts.changelog) throw new Error("A full pack uses the checkout's package and changelog as they are.")
    } else {
      // Version fixtures for update tests need only a package document and a changelog.
      pkg.version = v
      pkg.files = ["CHANGELOG.md", "README.md"]
      delete pkg.dependencies
      delete pkg.bin
      delete pkg.devDependencies
      delete pkg.scripts
      fs.mkdirSync(copy, { recursive: true })
      fs.writeFileSync(path.join(copy, "package.json"), JSON.stringify(pkg, null, 2))
      const older = versions.filter((x) => versions.indexOf(x) <= versions.indexOf(v)).reverse()
      fs.writeFileSync(path.join(copy, "CHANGELOG.md"), `# Changelog\n\n${older.map((x) => opts.changelog?.(x) ?? `## [${x}] - 2026-12-02\n\n### Changed\n\n- What ${x} changed.\n`).join("\n")}`)
      fs.writeFileSync(path.join(copy, "README.md"), "Singular\n")
    }
    const out = execFileSync("npm", ["pack", "--silent", "--pack-destination", dir], { cwd: opts.whole ? PKG : copy, encoding: "utf8" }).trim().split("\n").at(-1)!
    const file = path.join(dir, out)
    const buf = fs.readFileSync(file)
    files[v] = { file, integrity: `sha512-${createHash("sha512").update(buf).digest("base64")}`, shasum: createHash("sha1").update(buf).digest("hex"), manifest: pkg }
  }
  const packages = new Map([[name, { versions, files }]])
  if (opts.starters) {
    const cwd = path.join(PKG, "..", "create-singular-app")
    const manifest = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8"))
    const packed = JSON.parse(execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", dir], { cwd, encoding: "utf8" }))[0]
    const file = path.join(dir, packed.filename)
    packages.set(manifest.name, { versions: [manifest.version], files: { [manifest.version]: { file, integrity: packed.integrity, shasum: packed.shasum, manifest } } })
  }
  const asked: string[] = []
  const server = http.createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`)
    if (req.headers.authorization !== `Bearer ${REGISTRY_TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" })
      return res.end(JSON.stringify({ error: "authentication required" }))
    }
    const at = decodeURIComponent(new URL(req.url!, "http://r").pathname)
    const base = `http://127.0.0.1:${(server.address() as any).port}`
    for (const [name, { versions, files }] of packages) {
      if (at === `/${name}`) {
        const doc = {
          name,
          "dist-tags": { latest: versions.at(-1) },
          // Each version's whole package.json, as a registry gives it: npm links its command and installs its dependencies from it.
          versions: Object.fromEntries(versions.map((v) => [v, { ...files[v]!.manifest, name, version: v, dist: { tarball: `${base}/${name}/-/${path.basename(files[v]!.file)}`, integrity: files[v]!.integrity, shasum: files[v]!.shasum } }])),
        }
        res.writeHead(200, { "content-type": "application/json" })
        return res.end(JSON.stringify(doc))
      }
      const hit = Object.values(files).find((f) => at === `/${name}/-/${path.basename(f.file)}`)
      if (hit) {
        res.writeHead(200, { "content-type": "application/octet-stream" })
        return res.end(fs.readFileSync(hit.file))
      }
    }
    res.writeHead(404, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: "not found" }))
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  return {
    url: `http://127.0.0.1:${(server.address() as any).port}`,
    dir,
    asked,
    close: async () => {
      server.closeAllConnections?.()
      await new Promise<void>((r) => server.close(() => r()))
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}
