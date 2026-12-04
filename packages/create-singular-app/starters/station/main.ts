// {{title}}: a station. It signs in once with a code a person types on <address>/pair (an owner or admin names it and
// picks its place), then acts as itself: it calls only the tools plugins open to devices, hears Live, and runs the
// orders plugins send it, one file each in orders/. Its sign-in and its key stay in .station/, readable only here.
//
//   SINGULAR_ADDRESS=https://acme.com npm start
import fs from "node:fs"
import path from "node:path"
import { createClient, type Storage } from "@eliasstravik/singular-client"
import type { Tools } from "./singular.d.ts"

const address = process.env.SINGULAR_ADDRESS ?? "http://127.0.0.1:4100"
const here = import.meta.dirname

/** The station's sign-in and key, in a folder only this user reads. */
function fileStorage(dir: string): Storage {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const file = (k: string) => path.join(dir, encodeURIComponent(k))
  return {
    get: (k) => (fs.existsSync(file(k)) ? fs.readFileSync(file(k), "utf8") : null),
    set: (k, v) => fs.writeFileSync(file(k), v, { mode: 0o600 }),
    remove: (k) => fs.rmSync(file(k), { force: true }),
  }
}

const station = createClient<Tools>({ address, client: "{{name}}", dpop: true, storage: fileStorage(process.env.STATION_HOME ?? path.join(here, ".station")), insecure: address.startsWith("http://127.0.0.1") })

if (!(await station.signedIn()))
  await station.signIn({
    code: ({ userCode, verificationUri }) => {
      console.log(`To pair this station, open ${verificationUri} and type: ${userCode}`)
    },
  })
const me = await station.whoami()
console.log(`Signed in as ${me.name ?? "this station"}.`)

// Each file in orders/ is a power this station offers (its client.json lists it in "offers").
const orders: Record<string, (input: any) => unknown> = {}
for (const f of fs.readdirSync(path.join(here, "orders")).filter((f) => /\.(ts|js)$/.test(f)))
  orders[f.replace(/\.(ts|js)$/, "")] = (await import(path.join(here, "orders", f))).default
await station.orders(orders)
console.log(`Ready for orders: ${Object.keys(orders).join(", ") || "none"}.`)

// A call that finds no connection is kept and sent once when it is back.
setInterval(() => void station.flush().catch(() => {}), 10_000).unref()
process.on("SIGINT", () => {
  station.close()
  process.exit(0)
})
