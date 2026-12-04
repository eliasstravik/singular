// The web app's source, as one hash: the build writes it beside what it built, and a test checks they still match.
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"

const here = path.dirname(new URL(import.meta.url).pathname)
export function sourceHash() {
  const files = []
  const walk = (d) => {
    for (const n of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const f = path.join(d, n.name)
      if (n.isDirectory()) walk(f)
      else files.push(f)
    }
  }
  walk(path.join(here, "src"))
  walk(path.join(here, "..", "messages"))
  files.push(path.join(here, "index.html"), path.join(here, "vite.config.ts"), path.join(here, "notices.mjs"), path.join(here, "server-kit.mjs"), path.join(here, "..", "src", "i18n-core.ts"))
  const h = createHash("sha256")
  for (const f of files) h.update(path.relative(here, f) + "\n").update(fs.readFileSync(f))
  return h.digest("hex")
}

if (process.argv[2] === "write") fs.writeFileSync(path.join(here, "..", "base", "ui", "dist", "source.sha256"), sourceHash() + "\n")
