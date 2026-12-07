import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { updaterScript } from "../src/deploy.ts"

test("the updater runs second steps only once the replacement answers, and goes back when it crashes early", async () => {
  for (const [allow, crash] of [[false, false], [true, false], [true, true]] as const) {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), "singular-updater-order-"))
    try {
      await fs.mkdir(path.join(home, "bin"))
      await fs.writeFile(path.join(home, "run"), updaterScript(), { mode: 0o700 })
      await fs.writeFile(path.join(home, "updater.env"), "PROJECT=singular-proof\nWATCH_SECONDS=3\nWATCH_EVERY=1\n")
      await fs.writeFile(path.join(home, ".env"), "SINGULAR_IMAGE_FROM=fixture\nSINGULAR_IMAGE=singular-proof:old\nSINGULAR_IMAGE_BEFORE=singular-proof:before\n")
      await fs.writeFile(path.join(home, "bin", "docker"), `#!/bin/sh
echo "\${SINGULAR_DEFER_MIGRATIONS:-0} $*" >> "$TEST_HOME/ran"
case "$1" in
  image)
    case "$*" in *fixture:main) echo sha256:aaaaaaaaaaaaaaaa;; *) echo sha256:bbbbbbbbbbbbbbbb;; esac
    ;;
  inspect)
    case "$*" in
      *RestartCount*)
        # The new box restarts once, a moment after it took over, when the test says it crashes.
        n=$(cat "$TEST_HOME/restarts" 2>/dev/null || echo 0); echo $((n + 1)) > "$TEST_HOME/restarts"
        if [ "$TEST_CRASH" = yes ] && [ "$n" -ge 1 ]; then echo 1; else echo 0; fi;;
      *) echo true;;
    esac;;
  compose)
    case "$*" in
      *" up -d singular vault")
        if grep -q '^SINGULAR_IMAGE=singular-proof:aaaaaaaaaaaa$' "$TEST_HOME/.env" && [ "$TEST_ALLOW" = no ]; then exit 1; fi
        ;;
    esac
    ;;
esac
exit 0
`, { mode: 0o700 })
      await new Promise<void>((resolve, reject) => {
        const child = spawn(path.join(home, "run"), [], { env: { PATH: `${home}/bin:${process.env.PATH}`, TEST_HOME: home, TEST_ALLOW: allow ? "yes" : "no", TEST_CRASH: crash ? "yes" : "no" }, stdio: "ignore" })
        child.on("error", reject)
        child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`The updater exited with ${code}`)))
      })
      const ran = await fs.readFile(path.join(home, "ran"), "utf8")
      const env = await fs.readFile(path.join(home, ".env"), "utf8")
      assert.match(ran, /^1 compose .* up -d singular vault$/m, "the replacement starts with data changes deferred")
      if (crash) {
        assert.doesNotMatch(ran, /migrate --second-step/, "nothing removes while the new one is on trial")
        assert.match(env, /^SINGULAR_IMAGE=singular-proof:old$/m, "the old one runs again")
        assert.match(env, /^SINGULAR_IMAGE_BEFORE=singular-proof:before$/m)
        const result = (await fs.readdir(path.join(home, "data/control"))).find((f) => f.startsWith("result-"))!
        assert.match(await fs.readFile(path.join(home, "data/control", result), "utf8"), /"ok":false.*crashed in its first minutes/)
        assert.match(await fs.readFile(path.join(home, "refused"), "utf8"), /sha256:aaaa/)
      } else if (allow) {
        const ready = ran.indexOf("exec singular-proof-singular-1 node")
        const second = ran.indexOf("migrate --second-step")
        assert.ok(ready >= 0 && second > ready, ran)
        assert.match(env, /^SINGULAR_IMAGE=singular-proof:aaaaaaaaaaaa$/m)
      } else {
        assert.doesNotMatch(ran, /migrate --second-step/)
        assert.match(env, /^SINGULAR_IMAGE=singular-proof:old$/m)
        assert.match(env, /^SINGULAR_IMAGE_BEFORE=singular-proof:before$/m)
      }
    } finally {
      await fs.rm(home, { recursive: true, force: true })
    }
  }
})
