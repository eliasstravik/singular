// npm install's last step in Singular's own checkout: point git at the committed hooks in .githooks/ (pre-push: lint
// and types on what changed, in a few seconds). Only when this folder is the checkout being installed: as a package
// inside another repo's node_modules (npx github:…), it leaves that repo's git alone.
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

const here = process.cwd()
try {
  if (process.env.INIT_CWD && path.resolve(process.env.INIT_CWD) !== here) process.exit(0)
  const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  if (fs.realpathSync(top) !== fs.realpathSync(here) || !fs.existsSync(path.join(here, ".githooks"))) process.exit(0)
  execFileSync("git", ["config", "core.hooksPath", ".githooks"], { cwd: here, stdio: "ignore" })
} catch {
  // No git, or not a checkout: nothing to set up.
}
