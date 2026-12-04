// What the clients tests share: a repo with a notes plugin a station may use, three clients, and the engine found the standard way.
import assert from "node:assert/strict"
import * as oauth from "oauth4webapi"
import { serve } from "../src/dev.ts"
import { Loader } from "../src/loader.ts"
import { Browser, manifest, notes, repo, rm, write } from "./helpers.ts"

export const insecure = { [oauth.allowInsecureRequests]: true } as const

/** A notes plugin a station may use (places.devices), with a channel and a tool that orders a door open. */
export const doorNotes = () => ({
  ...notes(),
  "plugin.json": manifest("notes", { places: { devices: { tools: ["add", "list"] } }, permissions: ["device:open-door"] }),
  "channels/board.ts": `export default { who: ["members", "devices"] }\n`,
  "tools/add.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Add a note.", input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, output: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  run: async (i: { text: string }, ctx) => { const r = await ctx.db.one("insert into notes (text) values ($1) returning text", [i.text]); await ctx.live?.send("board", "added", { text: i.text }); return r } })
`,
  "tools/clear.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Delete", about: "Delete every note.", run: async (_i, ctx) => ({ deleted: (await ctx.db.query("delete from notes returning id")).length }) })
`,
  "tools/open_door.ts": `import { tool } from "@eliasstravik/singular"
export default tool({ does: "Edit", about: "Open the front door.", input: { type: "object", properties: { device: { type: "string" } }, required: ["device"] },
  run: (i: { device: string }, ctx) => ctx.devices!.send(i.device, "open-door", { door: 1 }, { within: "5 seconds" }) })
`,
})

export const CLIENTS: Record<string, unknown> = {
  "staff-desk": { name: "staff-desk", title: "Staff Desk", kind: "desktop", for: "members", reach: { plugins: ["notes"] }, returns: ["http://127.0.0.1/callback"] },
  "front-desk": { name: "front-desk", title: "Front Desk", kind: "station", for: "device", reach: { plugins: ["notes"] }, offers: ["open-door"] },
  webshop: { name: "webshop", title: "Webshop", kind: "system", for: "members", reach: { plugins: ["notes"] }, origins: ["https://shop.example"] },
}

export async function start(port: number, clients = CLIENTS) {
  const root = repo({ notes: doorNotes() }, { people: true, live: true, extra: ["base:clients"] })
  for (const [n, c] of Object.entries(clients)) write(root, `clients/${n}`, { "client.json": JSON.stringify(c, null, 2) })
  const loader = new Loader(root, { mode: "dev", log: () => {} })
  const r = await loader.start()
  assert.ok(r.ok, r.fatal)
  const server = await serve(loader, port)
  const b = new Browser(server.address)
  return {
    root,
    loader,
    address: server.address,
    browser: b,
    /** The owner says yes to every client waiting, on the machine. */
    approveAll: async () => {
      // Listing waits for client registration to finish before we read the pending approvals.
      const listed = await b.call("clients.list")
      assert.equal(listed.ok, true, JSON.stringify(listed))
      const ap = loader.need<any>("approvals")
      for (const a of await ap.waiting()) if (a.tool === "clients.permit" || a.tool === "plugins.permit") await ap.answerOnMachine(a.id, true)
    },
    close: async () => {
      await server.close()
      await loader.stop()
      rm(root)
    },
  }
}

/** The engine as an authorization server, found the standard way. */
export async function discover(address: string) {
  const issuer = new URL(`${address}/sign-in/api`)
  return oauth.processDiscoveryResponse(issuer, await oauth.discoveryRequest(issuer, { algorithm: "oauth2", ...insecure }))
}

