import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)

function dependency(file) {
  const clean = file.split("?")[0].replace(/^\0/, "")
  for (let dir = path.dirname(clean); dir.includes(`${path.sep}node_modules${path.sep}`); dir = path.dirname(dir)) {
    const manifest = path.join(dir, "package.json")
    if (!fs.existsSync(manifest)) continue
    const { name, version, license } = JSON.parse(fs.readFileSync(manifest, "utf8"))
    if (name && version) return { dir, name, version, license }
  }
}

/** Notices for the actual modules in the browser bundle, plus the CSS and assets that Vite's plugins extract. */
export function notices() {
  const extra = ["tailwindcss", "@fontsource-variable/geist", "@fontsource-variable/geist-mono"]
  return {
    name: "singular-third-party-notices",
    apply: "build",
    generateBundle(_options, bundle) {
      const ids = [...extra.map((name) => require.resolve(name + "/package.json"))]
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === "chunk") ids.push(...Object.keys(chunk.modules))
      }
      const packages = new Map()
      for (const id of ids) {
        const pkg = dependency(id)
        if (pkg) packages.set(`${pkg.name}@${pkg.version}`, pkg)
      }
      const sections = []
      for (const [label, { dir, license }] of [...packages.entries()].sort(([a], [b]) => a.localeCompare(b, "en"))) {
        const files = fs.readdirSync(dir).filter((file) => /^(license|licence|notice|copying|ofl)(?:[._-].+)?$/i.test(file) && fs.statSync(path.join(dir, file)).isFile()).sort()
        if (!files.length) this.error(`The browser bundles ${label} but no license or notice file was found in its package.`)
        sections.push([`${label} (${license ?? "see below"})`, ...files.map((file) => fs.readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n").trim())].join("\n\n"))
      }
      this.emitFile({ type: "asset", fileName: "THIRD_PARTY_NOTICES.txt", source: "Third-party notices for Singular's web app\n\n" + sections.join("\n\n" + "-".repeat(72) + "\n\n") + "\n" })
    },
  }
}
