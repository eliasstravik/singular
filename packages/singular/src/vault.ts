// The vault: a second small process (its own container when deployed) and the only holder of keys. Singular's own
// container has no route to the internet but through it.
// It keeps the stored sign-ins (src/keys.ts): Singular sends it a request and a handle, and it adds the key on the way
// out, only toward the addresses that key may go to. It serves the sign-in links' pages itself, under /_vault/ (the
// web proxy sends that address straight here), so what a person types there never passes through Singular.
// It is also the way out to a short fixed list of addresses for the base's own calls, and it keeps the backup
// passphrase, so backups are locked and unlocked here and never in Singular.
// Its unlocking key is a file in its own key folder, which only its container can read.
import { randomBytes, timingSafeEqual } from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import path from "node:path"
import { pipeline } from "node:stream/promises"
import { BackupError, open, seal, unpack } from "./backup.ts"
import { cleanBackupStage, withBackupStage } from "./backup-stage.ts"
import { keepers, madeAt, type Offsite, OffsiteStore } from "./offsite.ts"
import { brand } from "./brand.ts"
import { storeResponse } from "./filestore.ts"
import { fetchClientDoc, type FetchedDoc } from "./clientdoc.ts"
import { probe, sodiumReady, type KeyState, Keys, type LinkInput, type UseAnswer, type UseInput } from "./keys.ts"
import { readBody, readText } from "./page.ts"
import { Pusher, pushAddress } from "./push.ts"
import { localSmall, smallOver } from "./small.ts"

type KeptBackup = { file: string; folder: string; size: number; copied?: boolean; offsite?: string; offsiteProblem?: string }

export type VaultOpts = {
  /** The vault's own key folder: unlock.key (made here), backup.passphrase (written by deploy). */
  keyDir: string
  /** Where locked backups go: the folder the owner named at deploy. */
  backupsDir: string
  /** The token Singular shows to use it. */
  token: string
  /** The addresses the base may reach: host, or host:port (443 when no port). */
  allow: string[]
  host?: string
  port?: number
  log?: (line: string) => void
  /** More addresses nudges may go to, besides the browsers' push services (a stand-in in tests). */
  pushHosts?: string[]
  /** Client ID documents served by a stand-in in tests: a host name and the http address that answers for it. */
  docHosts?: Record<string, string>
  /** A copy of every backup off the machine, on S3-style storage (offsite.ts). */
  offsite?: Offsite
}

/** The addresses the base's own calls go to: the code host (and its API, for Browse) and the package registry. */
export const BASE_ALLOW = [brand.host, `api.${brand.host}`, new URL(brand.registry).host]

export async function startVault(o: VaultOpts): Promise<{ port: number; close: () => Promise<void> }> {
  await sodiumReady()
  const log = o.log ?? ((l) => console.log(l))
  fs.mkdirSync(o.keyDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(o.backupsDir, { recursive: true })
  cleanBackupStage(o.keyDir)
  cleanBackupStage(o.backupsDir)
  const unlock = path.join(o.keyDir, "unlock.key")
  // A rotation that stopped halfway: the store already locked with the new key takes it; else the new key goes.
  const next = path.join(o.keyDir, "unlock.key.next")
  if (fs.existsSync(next)) {
    try {
      new Keys(o.keyDir, fs.readFileSync(next, "utf8"), () => {})
      fs.renameSync(next, unlock)
    } catch {
      fs.rmSync(next, { force: true })
    }
  }
  if (!fs.existsSync(unlock)) fs.writeFileSync(unlock, randomBytes(32).toString("base64") + "\n", { mode: 0o600 })
  const keys = new Keys(o.keyDir, fs.readFileSync(unlock, "utf8"), log)
  let pusher: Pusher | undefined
  const push = () => (pusher ??= new Pusher(o.keyDir))
  const passphrase = () => {
    try {
      return fs.readFileSync(path.join(o.keyDir, "backup.passphrase"), "utf8").replace(/\r?\n$/, "")
    } catch {
      return ""
    }
  }
  const offsite = o.offsite ? new OffsiteStore(o.offsite) : undefined
  const localBackups = () =>
    fs
      .readdirSync(o.backupsDir)
      .filter((f) => f.endsWith(".backup"))
      .map((f) => ({ name: f, at: madeAt(f) ?? fs.statSync(path.join(o.backupsDir, f)).mtime, size: fs.statSync(path.join(o.backupsDir, f)).size }))
  /** Both copies keep the same set: 7 daily, 4 weekly, 6 monthly. */
  const prune = async () => {
    const here = localBackups()
    const keep = keepers(here)
    for (const f of here) if (!keep.has(f.name)) fs.rmSync(path.join(o.backupsDir, f.name), { force: true }), log(`backup ${f.name} is past keeping: removed`)
    if (offsite) {
      const there = await offsite.list()
      const keepThere = keepers(there)
      for (const f of there) if (!keepThere.has(f.name)) await offsite.remove(f.name), log(`the offsite copy of ${f.name} is past keeping: removed`)
    }
  }
  const allowed = (target: string) => {
    const [h, p = "443"] = target.toLowerCase().split(":")
    return o.allow.some((a) => {
      const [ah, ap = "443"] = a.toLowerCase().split(":")
      return ah === h && ap === p
    })
  }
  const authorized = (header: unknown, basic: boolean) => {
    let given = String(header ?? "")
    if (basic) {
      const m = /^Basic\s+(.+)$/i.exec(given)
      given = m ? Buffer.from(m[1]!, "base64").toString().split(":").slice(1).join(":") : ""
    } else given = given.replace(/^Bearer\s+/i, "")
    const a = Buffer.from(given)
    const b = Buffer.from(o.token)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  const server = http.createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" })
      res.end(JSON.stringify(body))
    }
    const url = new URL(req.url ?? "/", "http://vault")
    if (req.method === "GET" && url.pathname === "/health") return send(200, { ok: true, holds: keys.holds() })
    // A host's health check asks every box the same address.
    if (req.method === "GET" && url.pathname === `/_${brand.command}/status`) return send(200, { ok: true, vault: true })
    // A sign-in link's pages: the link itself is what lets a person in.
    if (url.pathname.startsWith("/_vault/")) {
      try {
        if (await keys.page(req, res, url)) return
      } catch (e: any) {
        if (!res.headersSent) return send(500, { error: "failed", message: String(e?.message ?? e) })
        return
      }
      return send(404, { error: "not_found", message: "The vault has no such address." })
    }
    if (!authorized(req.headers.authorization, false)) return send(403, { error: "not_allowed", message: "Wrong token." })
    try {
      if (req.method === "POST" && url.pathname === "/links") {
        const b = await readBody(req)
        try {
          return send(200, { ok: true, ...keys.link(b as any) })
        } catch (e: any) {
          return send(400, { error: "bad_input", message: String(e?.message ?? e) })
        }
      }
      if (req.method === "GET" && url.pathname === "/keys") return send(200, { ok: true, keys: keys.list() })
      // An agent app's client ID document, for its sign-in: one small public https page, read the Better Auth way
      // (the name resolved once, a public address only, the connection pinned to it, no redirects). Nothing else.
      if (req.method === "POST" && url.pathname === "/client-doc") {
        const b = await readBody(req)
        try {
          return send(200, { ok: true, ...(await fetchClientDoc(String(b.url ?? ""), o.docHosts)) })
        } catch (e: any) {
          return send(400, { error: "bad_input", message: String(e?.message ?? e) })
        }
      }
      // How a tool server signs in, or where an API description's calls go: its public description, read without a key.
      if (req.method === "POST" && url.pathname === "/probe") {
        const b = await readBody(req)
        try {
          return send(200, { ok: true, ...(await probe(String(b.url ?? ""), !!b.api)) })
        } catch (e: any) {
          return send(400, { error: "bad_input", message: String(e?.message ?? e) })
        }
      }
      if (req.method === "DELETE" && url.pathname.startsWith("/keys/")) return send(200, { ok: true, removed: keys.remove(decodeURIComponent(url.pathname.slice(6))) })
      if (req.method === "POST" && url.pathname === "/use") {
        const b = await readBody(req, 16 * 1024 * 1024)
        const a = await keys.use(b as any)
        log(`use ${b.handle} by ${b.plugin} for ${b.who} toward ${String(b.url ?? "").replace(/[?#].*$/, "")}: ${a.ok ? a.status : a.error}`)
        return send(200, a)
      }
      // Work accounts: people signing in to Singular with Google, Microsoft or a company login.
      if (req.method === "POST" && url.pathname === "/work/start") {
        const b = await readBody(req)
        const r = keys.workStart(String(b.handle ?? ""), String(b.redirect ?? ""))
        return r ? send(200, { ok: true, ...r }) : send(404, { error: "not_found", message: "That work account is not switched on." })
      }
      if (req.method === "POST" && url.pathname === "/work/finish") {
        const b = await readBody(req)
        const r = await keys.workFinish(String(b.state ?? ""), String(b.code ?? ""))
        log(`work sign-in${r.ok ? ` with ${r.handle}: ok` : `: ${r.message}`}`)
        return send(200, r)
      }
      // The nudge: an empty push to a browser's push service, with the vault's own sender key.
      if (req.method === "GET" && url.pathname === "/push/key") return send(200, { ok: true, key: push().publicKey })
      if (req.method === "POST" && url.pathname === "/push") {
        const b = await readBody(req)
        const endpoint = String(b.endpoint ?? "")
        if (!pushAddress(endpoint, o.pushHosts)) return send(400, { error: "not_allowed", message: "That is not a browser's push service." })
        try {
          return send(200, await push().send(endpoint, String(b.contact || "mailto:nobody@invalid")))
        } catch (e: any) {
          return send(200, { ok: false, message: `The push service could not be reached: ${e?.cause?.code ?? e?.message ?? e}` })
        }
      }
      if (req.method === "POST" && url.pathname === "/small") {
        try {
          // A signature is over the whole body (an HMAC cannot start from a digest), so a webhook's body comes whole:
          // up to the webhook limit (1 MB), as base64 in JSON.
          return send(200, { ok: true, ...keys.small((await readBody(req, 2 * 1024 * 1024)) as any) })
        } catch (e: any) {
          return send(400, { ok: false, message: e.message })
        }
      }
      if (req.method === "POST" && url.pathname === "/small/link") {
        try {
          return send(200, { ok: true, ...keys.secretLink((await readBody(req, 16 * 1024)) as any) })
        } catch (e: any) {
          return send(400, { ok: false, message: e.message })
        }
      }
      if (req.method === "POST" && url.pathname === "/revoke") return send(200, { ok: true, wiped: keys.revoke() })
      if (req.method === "POST" && url.pathname === "/rotate") return send(200, { ok: true, ...keys.rotate(o.keyDir) })
      if (req.method === "POST" && url.pathname === "/backup") {
        // A plain archive comes in; it is locked here and kept in the backup folder.
        const name = path.basename(url.searchParams.get("name") ?? "")
        if (!/^[a-z0-9][a-z0-9-]*\.backup$/i.test(name)) return send(400, { error: "bad_input", message: "A backup's name ends in .backup." })
        const pass = passphrase()
        if (!pass) return send(409, { error: "failed", message: "There is no backup passphrase in the vault's key folder." })
        return await withBackupStage(o.backupsDir, async (stage) => {
          const out = path.join(o.backupsDir, name)
          await seal(req, out, pass, path.join(stage, "locked"))
          log(`backup ${name} locked and kept (${fs.statSync(out).size} bytes)`)
          // The copy off the machine, then the keeping rule on both. A failed copy is said, never hidden.
          let offsiteProblem: string | undefined
          if (offsite)
            try {
              await offsite.put(name, out)
              log(`backup ${name} copied to ${offsite.where()}`)
            } catch (e: any) {
              offsiteProblem = String(e?.message ?? e)
              log(`backup ${name} was not copied off the machine: ${offsiteProblem}`)
            }
          await prune().catch((e) => log(`keeping backups: ${e?.message ?? e}`))
          return send(200, { ok: true, file: name, folder: o.backupsDir, size: fs.statSync(out).size, ...(offsite ? { offsite: offsite.where(), ...(offsiteProblem ? { offsiteProblem } : { copied: true }) } : {}) })
        })
      }
      if (req.method === "GET" && url.pathname === "/backups") {
        const here = localBackups()
        const there = offsite ? await offsite.list().catch(() => []) : []
        const names = [...new Set([...here.map((f) => f.name), ...there.map((f) => f.name)])]
        const list = names
          .map((n) => {
            const h = here.find((f) => f.name === n)
            const t = there.find((f) => f.name === n)
            return { file: n, size: (h ?? t)!.size, at: (h ?? t)!.at.toISOString(), here: !!h, ...(offsite ? { offsite: !!t } : {}) }
          })
          .sort((a, b) => b.at.localeCompare(a.at))
        return send(200, { ok: true, folder: o.backupsDir, ...(offsite ? { offsite: offsite.where() } : {}), backups: list })
      }
      if (req.method === "POST" && ["/backup-check", "/open"].includes(url.pathname)) {
        return await withBackupStage(o.keyDir, async (stage) => {
          const checking = url.pathname === "/backup-check"
          const there = checking && offsite ? await offsite.list() : []
          const newest = checking ? (there.length ? there : localBackups()).sort((a, b) => b.at.getTime() - a.at.getTime())[0] : undefined
          const wantsArchive = req.headers.accept === "application/octet-stream"
          if (checking && !newest) return send(200, wantsArchive ? { ok: false } : { ok: false, message: "There is no backup to check yet." })
          const name = newest?.name ?? path.basename(url.searchParams.get("file") ?? "")
          const local = path.join(o.backupsDir, name)
          const remote = there.length > 0 || !fs.existsSync(local)
          const missing = () => send(404, { error: "bad_input", message: `There is no backup "${name}" in ${o.backupsDir}${offsite ? ` or ${offsite.where()}` : ""}.` })
          if (!name.endsWith(".backup") || (remote && !offsite)) return missing()
          const file = remote ? path.join(stage, "fetched") : local
          if (remote) {
            try {
              await offsite!.get(name, file)
            } catch (e) {
              if (checking) throw e
              return missing()
            }
          }
          let pass = url.searchParams.has("passphrase") ? "" : passphrase()
          if (!pass && checking) return send(409, { error: "failed", message: "There is no backup passphrase in the vault's key folder." })
          if (!pass) pass = (await readText(req, 16 * 1024)).replace(/\r?\n$/, "")
          const plain = path.join(stage, "plain")
          try {
            await open(file, plain, pass)
            if (checking && !wantsArchive) {
              const { meta, databaseBytes } = await unpack(plain)
              return send(200, { ok: true, file: name, from: remote ? offsite!.where() : o.backupsDir, made: meta.at, version: meta.version, files: meta.files, database: databaseBytes })
            }
          } catch (e: any) {
            if (!checking) throw e
            return send(200, { ok: false, file: name, message: String(e?.message ?? e) })
          }
          const pick = Buffer.from(JSON.stringify({ file: name, from: remote ? offsite!.where() : o.backupsDir })).toString("base64url")
          res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(fs.statSync(plain).size), "x-singular-backup": pick })
          await pipeline(fs.createReadStream(plain), res)
        })
      }
      send(404, { error: "not_found", message: "The vault has no such address." })
    } catch (e: any) {
      if (!res.headersSent) send(e instanceof BackupError ? 400 : 500, { error: "failed", message: String(e?.message ?? e) })
    }
  })

  // The way out: a tunnel to an allowed address, nowhere else. It carries bytes and never follows a redirect.
  server.on("connect", (req, client: net.Socket, head) => {
    // A caller that hangs up mid-answer must never take the vault down with it.
    client.on("error", () => {})
    const target = String(req.url ?? "")
    const deny = (code: number, why: string) => {
      client.end(`HTTP/1.1 ${code} ${why}\r\ncontent-type: text/plain\r\n\r\n${why}\n`)
      log(`refused the way out to ${target}: ${why}`)
    }
    if (!authorized(req.headers["proxy-authorization"], true)) return deny(407, "Wrong token")
    if (!allowed(target)) return deny(403, `${target} is not on the vault's list of addresses`)
    const [h, p = "443"] = target.split(":")
    const up = net.connect(Number(p), h!, () => {
      client.write("HTTP/1.1 200 Connection established\r\n\r\n")
      if (head?.length) up.write(head)
      up.pipe(client)
      client.pipe(up)
    })
    up.on("error", () => client.destroy())
    client.on("error", () => up.destroy())
    client.on("close", () => up.destroy())
  })

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject)
    server.listen(o.port ?? 0, o.host ?? "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port))
  })
  return {
    port,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections?.()
        server.close(() => r())
      }),
  }
}

export class VaultError extends Error {}

export type KeyInfo = { handle: string; kind: string; title: string; service: string; allow: string[]; state: KeyState; expiresAt?: string; connectedAt?: string; why?: string }
export type VaultClient = NonNullable<ReturnType<typeof vaultClient>>

/** Ask the vault: the address and token come from Singular's settings (SINGULAR_VAULT, SINGULAR_VAULT_TOKEN). */
export function vaultClient(address = process.env.SINGULAR_VAULT ?? "", token = process.env.SINGULAR_VAULT_TOKEN ?? "") {
  if (!address) return undefined
  const auth = { authorization: `Bearer ${token}` }
  const ask = async (method: string, at: string, body?: unknown) => {
    const r = await fetch(`${address}${at}`, { method, headers: { ...auth, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
    const j: any = await r.json().catch(() => ({}))
    if (!r.ok) throw new VaultError(j.message ?? `The vault said ${r.status}.`)
    return j
  }
  return {
    /** A sign-in link for a handle: single use, 30 minutes. */
    link: (i: LinkInput): Promise<{ link: string; endsAt: string }> => ask("POST", "/links", i),
    /** Every handle and its state: never a value. */
    keys: async (): Promise<KeyInfo[]> => (await ask("GET", "/keys")).keys,
    remove: async (handle: string): Promise<boolean> => (await ask("DELETE", `/keys/${encodeURIComponent(handle)}`)).removed,
    /** One request with a handle's key, sent by the vault. */
    use: (i: UseInput): Promise<UseAnswer> => ask("POST", "/use", i),
    /** A new unlock key for the vault's store: everything in it locked again with it. */
    rotate: (): Promise<{ at: string; accounts: number }> => ask("POST", "/rotate"),
    /** One operation on the small secrets: webhooks' and code apps' (src/small.ts). */
    small: (o: import("./small.ts").SmallOp): Promise<any> => ask("POST", "/small", o),
    smallLink: (i: { name: string; title: string; mark?: string; address: string }): Promise<{ link: string; endsAt: string }> => ask("POST", "/small/link", i),
    revoke: async (): Promise<{ handle: string; title: string; service: string; kind: string; had: boolean }[]> => (await ask("POST", "/revoke")).wiped,
    /** Where to send a person to sign in with a work account (a handle "work-google" and the like). */
    workStart: async (handle: string, redirect: string): Promise<{ url: string }> => ask("POST", "/work/start", { handle, redirect }),
    /** Who came back from a work account's sign-in. */
    workFinish: (state: string, code: string): Promise<import("./keys.ts").WorkAnswer> => ask("POST", "/work/finish", { state, code }),
    /** The nudge's sender key, for the browser to subscribe with. */
    pushKey: async (): Promise<string> => (await ask("GET", "/push/key")).key,
    /** One nudge to one browser. */
    push: (endpoint: string, contact: string): Promise<{ ok: boolean; status?: number; gone?: boolean; message?: string }> => ask("POST", "/push", { endpoint, contact }),
    /** An agent app's client ID document, fetched by the vault (the box has no other way out). */
    clientDoc: (url: string): Promise<FetchedDoc> => ask("POST", "/client-doc", { url }),
    /** How a tool server signs in (server, app or key), or the hosts an API description's calls go to: read by the vault. */
    probe: (url: string, api = false): Promise<{ kind: "server" | "app" | "key"; hosts: string[] }> => ask("POST", "/probe", { url, api }),
    async keep(name: string, plainFile: string): Promise<KeptBackup> {
      const url = new URL(`${address}/backup?name=${encodeURIComponent(name)}`)
      const headers = { ...auth, "content-type": "application/octet-stream", "content-length": fs.statSync(plainFile).size }
      const { request } = url.protocol === "https:" ? https : http
      const upload = request(url, { method: "POST", headers })
      const reply = new Promise<KeptBackup>((resolve, reject) => {
        upload.once("error", reject)
        upload.once("response", (response) => {
          void (async () => {
            let text = ""
            for await (const chunk of response.setEncoding("utf8")) {
              text += chunk
              if (text.length > 64 * 1024) throw new BackupError("The vault sent too much information about the backup.")
            }
            const j = JSON.parse(text)
            if (response.statusCode !== 200) throw new BackupError(j.message ?? `The vault said ${response.statusCode}.`)
            return j
          })().then(resolve, reject)
        })
      })
      const [saved] = await Promise.all([reply, pipeline(fs.createReadStream(plainFile), upload)])
      return saved
    },
    /** Unlock the newest backup (the offsite copy when available), to check and restore in a scratch database. */
    async check(out: string): Promise<{ ok: boolean; file?: string; from?: string; message?: string }> {
      const r = await fetch(`${address}/backup-check`, { method: "POST", headers: { ...auth, accept: "application/octet-stream" } })
      const pick = r.headers.get("x-singular-backup")
      if (!r.ok || !pick) {
        const result = await r.json()
        // A vault from the previous release still answers the check with JSON during an update.
        if (r.ok && result.ok && result.file) await this.open(result.file, out)
        return { ...result, ok: r.ok && !!result.ok }
      }
      await storeResponse(r, out)
      const { file, from } = JSON.parse(Buffer.from(pick, "base64url").toString("utf8"))
      return { ok: true, file, from }
    },
    async list(): Promise<{ folder: string; offsite?: string; backups: { file: string; size: number; at: string }[] }> {
      const r = await fetch(`${address}/backups`, { headers: auth })
      const j: any = await r.json()
      if (!r.ok) throw new BackupError(j.message ?? `The vault said ${r.status}.`)
      return j
    },
    /** Unlock a backup in the vault's folder into a plain archive here. The passphrase only when the vault lacks it. */
    async open(file: string, out: string, passphrase?: string) {
      const r = await fetch(`${address}/open?file=${encodeURIComponent(file)}${passphrase ? "&passphrase" : ""}`, { method: "POST", headers: auth, body: passphrase ?? "" })
      if (!r.ok) {
        const j: any = await r.json().catch(() => ({}))
        throw new BackupError(j.message ?? `The vault said ${r.status}.`)
      }
      await storeResponse(r, out)
    },
  }
}

/** The small secrets (src/small.ts): the vault's when there is one, else a file in the data folder. */
export function smallSecrets(dataDir: string): import("./small.ts").Small {
  const v = vaultClient()
  if (!v) return localSmall(dataDir)
  return smallOver((o) => v.small(o), (i) => v.smallLink(i))
}
