// The code host: where plugins made outside come from, by owner/repo. Read without an account (public repos), with
// plain git. A pack is one repo holding several plugin folders and a pack.json that lists them.
import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { promisify } from "node:util"
import { brand } from "./brand.ts"

const run = promisify(execFile)

export type Spec = { repo: string; owner: string; name: string; folder: string; ref: string }

export class HostError extends Error {}

/** "owner/repo[/folder][@ref]", also with the host in front ("github.com/owner/repo", "https://github.com/…"). */
export function parseSpec(given: unknown): Spec {
  let s = String(given ?? "").trim()
  s = s.replace(/^https?:\/\//, "").replace(new RegExp(`^${brand.host.replace(/\./g, "\\.")}/`), "").replace(/\.git(?=$|[/@])/, "")
  let ref = ""
  const at = s.lastIndexOf("@")
  if (at > 0) {
    ref = s.slice(at + 1)
    s = s.slice(0, at)
  }
  s = s.replace(/^\/+|\/+$/g, "").replace(/\/tree\/[^/]+/, "")
  const parts = s.split("/").filter(Boolean)
  const ok = (x: string) => /^[A-Za-z0-9_.-]+$/.test(x) && x !== "." && x !== ".."
  if (parts.length < 2 || !parts.every(ok)) throw new HostError(`Name a plugin by its repo: owner/repo, owner/repo/folder, or either with @branch or @tag. Not "${given}".`)
  if (ref && !/^[A-Za-z0-9_./-]+$/.test(ref)) throw new HostError(`"${ref}" is not a branch, tag or commit.`)
  const [owner, name, ...folder] = parts
  return { owner: owner!, name: name!, repo: `${owner}/${name}`, folder: folder.join("/"), ref }
}

export const shown = (s: Pick<Spec, "repo" | "folder">) => `${brand.host}/${s.repo}${s.folder ? `/${s.folder}` : ""}`

/** Where repos are fetched from. Tests (and a business that mirrors its code host) set SINGULAR_CODE_HOST. */
export function hostUrl(): string {
  return (process.env.SINGULAR_CODE_HOST || `https://${brand.host}`).replace(/\/+$/, "")
}

/** Fetch one commit of a repo into the cache (once per commit): its files, without history. */
export async function fetchRepo(spec: Spec, cacheDir: string): Promise<{ dir: string; commit: string }> {
  fs.mkdirSync(cacheDir, { recursive: true })
  const work = fs.mkdtempSync(path.join(cacheDir, "fetch-"))
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "true" }
  const git = (args: string[]) => run("git", args, { cwd: work, env, timeout: 60_000, maxBuffer: 1 << 20 })
  try {
    await git(["init", "-q"])
    try {
      await git(["fetch", "-q", "--depth", "1", `${hostUrl()}/${spec.repo}.git`, spec.ref || "HEAD"])
    } catch (e: any) {
      const why = String(e.stderr ?? e.message)
      if (/could not read Username|Authentication|not found|does not exist|Repository not found/i.test(why)) throw new HostError(`${shown(spec)} could not be read: it is not there, or it is private. Only public repos can be added by their address for now.`)
      if (/couldn't find remote ref|not our ref/i.test(why)) throw new HostError(`${spec.repo} has no branch or tag "${spec.ref}".`)
      throw new HostError(`${brand.host} could not be reached: ${why.split("\n").find((l) => l.trim()) ?? "no answer"}`)
    }
    const commit = (await git(["rev-parse", "FETCH_HEAD"])).stdout.trim()
    const dir = path.join(cacheDir, spec.owner, spec.name, commit)
    if (!fs.existsSync(dir)) {
      await git(["-c", "advice.detachedHead=false", "checkout", "-q", "FETCH_HEAD"])
      fs.rmSync(path.join(work, ".git"), { recursive: true, force: true })
      fs.mkdirSync(path.dirname(dir), { recursive: true })
      fs.renameSync(work, dir)
    }
    return { dir, commit }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

export type Found = { folder: string; dir: string }

/** The plugin folders a fetched repo holds for this spec: the folder named, a pack's list, or the top. */
export function pluginsIn(dir: string, spec: Spec): { pack?: { title: string; about: string }; plugins: Found[] } {
  const at = (f: string) => ({ folder: f, dir: path.join(dir, f) })
  if (spec.folder) {
    if (fs.existsSync(path.join(dir, spec.folder, "pack.json"))) return packIn(path.join(dir, spec.folder), spec.folder)
    if (!fs.existsSync(path.join(dir, spec.folder, "plugin.json"))) throw new HostError(`${shown(spec)} has no plugin.json.`)
    return { plugins: [at(spec.folder)] }
  }
  if (fs.existsSync(path.join(dir, "pack.json"))) return packIn(dir, "")
  if (fs.existsSync(path.join(dir, "plugin.json"))) return { plugins: [at("")] }
  throw new HostError(`${shown(spec)} has no plugin.json or pack.json at its top. Name the plugin's folder: ${spec.repo}/<folder>.`)
}

function packIn(dir: string, prefix: string) {
  let p: any
  try {
    p = JSON.parse(fs.readFileSync(path.join(dir, "pack.json"), "utf8"))
  } catch (e: any) {
    throw new HostError(`pack.json is not valid JSON: ${e.message}`)
  }
  const list = Array.isArray(p?.plugins) ? p.plugins : []
  if (!list.length || list.some((f: unknown) => typeof f !== "string" || !/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/.test(f) || f.split("/").includes(".."))) throw new HostError(`pack.json lists its plugins' folders: { "title": "…", "about": "…", "plugins": ["leads", "outreach"] }.`)
  const plugins = list.map((f: string) => ({ folder: prefix ? `${prefix}/${f}` : f, dir: path.join(dir, f) }))
  for (const x of plugins) if (!fs.existsSync(path.join(x.dir, "plugin.json"))) throw new HostError(`pack.json lists ${x.folder}, which has no plugin.json.`)
  return { pack: { title: String(p.title ?? ""), about: String(p.about ?? "") }, plugins }
}

/** Copy a plugin's folder, without .git and node_modules. */
export function copyDir(from: string, to: string) {
  fs.rmSync(to, { recursive: true, force: true })
  fs.cpSync(from, to, { recursive: true, filter: (src) => !["/.git", "/node_modules"].some((x) => src.endsWith(x)) })
}
