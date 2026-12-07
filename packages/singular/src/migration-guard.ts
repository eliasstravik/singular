// A migration runs once: storage refuses, at start, one whose file changed after it ran. That refusal on the live box
// is too late (the new version never becomes ready), so `singular check` finds it first: every migration file that is
// on the base the change goes into (the pull request's base, or main as it was before a push) must still be here,
// byte for byte. A new file after them is the way to change something.
import { execFileSync } from "node:child_process"
import path from "node:path"

/**
 * The commit to compare with: SINGULAR_CHECK_BASE (the checks workflow sets it to the pull request's base, or main
 * before the push), else the pull request's base branch on GitHub, else the remote's default branch. None: no guard.
 */
export function checkBase(root: string, env: NodeJS.ProcessEnv = process.env): { ref: string; named: boolean } | undefined {
  const given = env.SINGULAR_CHECK_BASE?.trim()
  if (given && !/^0+$/.test(given)) return { ref: given, named: true }
  // Guessed bases are used only when they are already here: nothing is fetched for them.
  for (const ref of [env.GITHUB_BASE_REF ? `origin/${env.GITHUB_BASE_REF}` : "", "origin/HEAD"]) if (ref && has(root, ref)) return { ref, named: false }
  return undefined
}

/** Whether a commit is here. */
const has = (root: string, ref: string) => git(root, ["cat-file", "-e", `${ref}^{commit}`]) !== undefined

function git(root: string, args: string[]): string | undefined {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }).trim()
  } catch {
    return undefined
  }
}

/**
 * The lines to fail on for one plugin folder: each migration on the base that was changed or removed here. Nothing
 * when no base is named; a named base that cannot be read is a line too.
 */
export function changedMigrations(root: string, pluginDir: string, given: { ref: string; named: boolean } | undefined): string[] {
  if (!given) return []
  let base = given.ref
  const rel = path.relative(root, pluginDir).split(path.sep).join("/")
  if (!rel || rel.startsWith("..")) return []
  // A shallow clone (CI's checkout) has only its own commit: fetch the base's one commit when it is missing.
  if (!has(root, base)) {
    if (!given.named) return []
    const remoteRef = base.startsWith("origin/") ? base.slice("origin/".length) : base
    // A base that was named but cannot be read fails loudly: a guard that skips itself quietly guards nothing.
    const lost = [`Its migrations could not be compared with ${short(base)}: that commit is not here and could not be fetched. Fetch it (git fetch origin), or leave SINGULAR_CHECK_BASE unset.`]
    if (git(root, ["fetch", "-q", "--no-tags", "--depth=1", "origin", remoteRef]) === undefined) return lost
    if (!has(root, base)) {
      if (!has(root, "FETCH_HEAD")) return lost
      base = "FETCH_HEAD"
    }
  }
  const listed = git(root, ["ls-tree", "-r", base, "--", `${rel}/migrations/`])
  if (!listed) return []
  const out: string[] = []
  for (const line of listed.split("\n")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(line)
    if (!m || !m[2]!.endsWith(".sql")) continue
    const file = m[2]!
    const name = file.slice(rel.length + 1)
    const now = git(root, ["hash-object", "--", file])
    if (!now) out.push(`${name} is on ${short(base)} but was removed here. A migration that ran stays: put the change in a new file after it.`)
    else if (now !== m[1]) out.push(`${name} changed since ${short(base)}, where it may have run already. A migration runs once: put it back as it was and the change in a new file after it.`)
  }
  return out
}

const short = (ref: string) => (/^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref)
