// A release: the version raised by 0.0.1 everywhere, the changelog's entry written from what was merged since the last
// tag. Only the release workflow (.github/workflows/release.yml) runs it; a task never does. See AGENTS.md, Releases.
//
//   node scripts/release.ts next [--root <repo>]    say the last version, the next one and whether anything to ship changed
//   node scripts/release.ts bump [--root <repo>]    raise the version everywhere and write the changelog's entry
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

/** The four packages on the registry, all at one version. */
export const PACKAGES = ["singular", "client", "create-singular-app", "create-singular"] as const
/** A change under one of these ships: a release follows (tests ship nothing; a changelog note alone waits for one). */
export const SHIPS = (file: string) =>
  (/^packages\/(singular|client|create-singular-app|create-singular)\//.test(file) &&
    !/^packages\/[^/]+\/test\//.test(file) &&
    file !== "packages/singular/CHANGELOG.md") ||
  file === "plugin.json"

/** 0.1.21 → 0.1.22, never a minor or a major. */
export function raise(version: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!m) throw new Error(`Not a plain version: ${version}`)
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`
}

const git = (root: string, ...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
const read = (root: string, f: string) => fs.readFileSync(path.join(root, f), "utf8")
const write = (root: string, f: string, t: string) => fs.writeFileSync(path.join(root, f), t)

export function plan(root: string) {
  const last = JSON.parse(read(root, "packages/singular/package.json")).version as string
  const tag = `v${last}`
  const tagged = git(root, "tag", "--list", tag) === tag
  // Without the last version's tag (it was never released), everything since the newest release tag counts.
  const since = tagged ? tag : git(root, "describe", "--tags", "--abbrev=0", "--match", "v[0-9]*")
  const files = git(root, "diff", "--name-only", `${since}..HEAD`).split("\n").filter(Boolean)
  // Squash merges: one commit on main per pull request, its subject the pull request's title and "(#n)".
  const titles = git(root, "log", "--first-parent", "--format=%s", `${since}..HEAD`)
    .split("\n")
    .filter((s) => s && !/^Release \d+\.\d+\.\d+/.test(s))
    .reverse()
  return { last, next: tagged ? raise(last) : last, since, ships: files.some(SHIPS), titles }
}

/** The changelog: Unreleased becomes the new version's entry, its first lines what was merged. */
export function entry(changelog: string, version: string, date: string, titles: string[]): string {
  const head = "## [Unreleased]"
  const at = changelog.indexOf(head)
  if (at < 0) throw new Error("The changelog has no ## [Unreleased]")
  const rest = changelog.slice(at + head.length)
  const end = rest.search(/^## \[/m)
  const notes = (end < 0 ? rest : rest.slice(0, end)).trim()
  const lines = titles.map((t) => `- ${t}`)
  const body = [lines.join("\n"), notes].filter(Boolean).join("\n\n") || "- Maintenance."
  return `${changelog.slice(0, at)}${head}\n\n## [${version}] - ${date}\n\n${body}\n\n${end < 0 ? "" : rest.slice(end)}`.replace(/\n+$/, "\n")
}

export function bump(root: string, date = new Date().toISOString().slice(0, 10)) {
  const { last, next, titles } = plan(root)
  const swap = (f: string, from: string, to: string) => {
    const t = read(root, f)
    if (!t.includes(from)) throw new Error(`${f} has no ${from}`)
    write(root, f, t.replace(from, to))
  }
  if (next === last) throw new Error(`${last} was never released: nothing to raise`)
  for (const p of PACKAGES) swap(`packages/${p}/package.json`, `"version": "${last}"`, `"version": "${next}"`)
  swap("packages/create-singular/package.json", `"@eliasstravik/singular": "${last}"`, `"@eliasstravik/singular": "${next}"`)
  for (const f of ["plugin.json", ".claude-plugin/plugin.json", ".codex-plugin/plugin.json"]) swap(f, `"version": "${last}"`, `"version": "${next}"`)
  const lock = JSON.parse(read(root, "package-lock.json"))
  for (const p of PACKAGES) lock.packages[`packages/${p}`].version = next
  lock.packages["packages/create-singular"].dependencies["@eliasstravik/singular"] = next
  write(root, "package-lock.json", `${JSON.stringify(lock, null, 2)}\n`)
  const log = "packages/singular/CHANGELOG.md"
  write(root, log, entry(read(root, log), next, date, titles))
  return { last, next, titles }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const at = args.indexOf("--root")
  const root = path.resolve(at >= 0 ? args[at + 1]! : path.join(path.dirname(fileURLToPath(import.meta.url)), ".."))
  if (args[0] === "next") console.log(JSON.stringify(plan(root)))
  else if (args[0] === "bump") {
    const { last, next, titles } = bump(root)
    console.log(`✓ ${last} → ${next}${titles.length ? `: ${titles.join("; ")}` : ""}`)
  } else {
    console.error("Usage: node scripts/release.ts next|bump [--root <repo>]")
    process.exit(2)
  }
}
