// The command from any computer: singular login <address> signs this computer in with a code (typed on <address>/pair
// by the person), then singular call --at <address> <plugin.tool> runs a tool as them, as an agent does: a send, spend
// or delete waits for their yes, admin tools never. The sign-in is a file only this user reads (as npm's), whose
// token turns and can be ended (logout, or key revoke on the Singular). No keychain library.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as oauth from "oauth4webapi"

export const CLI_CLIENT = "command-line"

type Kept = { access: string; refresh?: string; expiresAt?: number; who?: string }

export function loginsFile(): string {
  const base = process.env.SINGULAR_CONFIG_HOME ?? process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config")
  return path.join(base, "singular", "logins.json")
}
const readAll = (): Record<string, Kept> => {
  try {
    return JSON.parse(fs.readFileSync(loginsFile(), "utf8"))
  } catch {
    return {}
  }
}
const writeAll = (all: Record<string, Kept>) => {
  const f = loginsFile()
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 })
  const tmp = `${f}.${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 })
  fs.renameSync(tmp, f)
}

/** https://acme.com, or http only for this computer (dev). */
export function addressOf(raw: string): string {
  let u: URL
  try {
    u = new URL(/^https?:\/\//.test(raw) ? raw : `https://${raw}`)
  } catch {
    throw new Error(`"${raw}" is not an address like https://acme.com.`)
  }
  if (u.protocol === "http:" && !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) throw new Error("Only an https address, or http on this computer (127.0.0.1) for dev.")
  return u.origin
}
const opts = (address: string) => (address.startsWith("http:") ? { [oauth.allowInsecureRequests]: true } : {})
const me: oauth.Client = { client_id: CLI_CLIENT }

async function server(address: string) {
  const issuer = new URL(`${address}/sign-in/api`)
  return oauth.processDiscoveryResponse(issuer, await oauth.discoveryRequest(issuer, { algorithm: "oauth2", ...opts(address) }))
}

/** Sign this computer in: show a code, wait while the person types it on /pair. */
export async function login(raw: string, io: { show: (code: string, url: string) => void; signal?: AbortSignal }): Promise<{ address: string }> {
  const address = addressOf(raw)
  const as = await server(address)
  const da = await oauth.processDeviceAuthorizationResponse(as, me, await oauth.deviceAuthorizationRequest(as, me, oauth.None(), {}, opts(address)))
  io.show(da.user_code, da.verification_uri_complete ?? `${da.verification_uri}?code=${da.user_code}`)
  let wait = (da.interval ?? 5) * 1000
  const until = Date.now() + da.expires_in * 1000
  while (Date.now() < until) {
    if (io.signal?.aborted) throw new Error("Stopped.")
    await new Promise((r) => setTimeout(r, wait))
    try {
      const t = await oauth.processDeviceCodeResponse(as, me, await oauth.deviceCodeGrantRequest(as, me, oauth.None(), da.device_code, opts(address)))
      const all = readAll()
      all[address] = { access: t.access_token, ...(t.refresh_token ? { refresh: t.refresh_token } : {}), ...(t.expires_in ? { expiresAt: Date.now() + t.expires_in * 1000 } : {}) }
      writeAll(all)
      return { address }
    } catch (e: any) {
      const err = e?.error ?? e?.cause?.error
      if (err === "authorization_pending") continue
      if (err === "slow_down") {
        wait += 5000
        continue
      }
      if (err === "access_denied") throw new Error("The person said no on the pairing page.")
      if (err === "expired_token") break
      throw e
    }
  }
  throw new Error("Nobody typed the code in time. Run login again for a new one.")
}

/** Forget this computer's sign-in there, and end it on the Singular. */
export async function logout(raw: string): Promise<{ address: string; was: boolean }> {
  const address = addressOf(raw)
  const all = readAll()
  const k = all[address]
  if (k) {
    try {
      const as = await server(address)
      if (as.revocation_endpoint) for (const t of [k.refresh, k.access]) if (t) await oauth.revocationRequest(as, me, oauth.None(), t, opts(address)).catch(() => {})
    } catch {}
    delete all[address]
    writeAll(all)
  }
  return { address, was: !!k }
}

export function logins(): { address: string }[] {
  return Object.keys(readAll()).map((address) => ({ address }))
}

/** Run one tool there, as the person signed in: { ok, result } or { ok: false, error, message } (as call does here). */
export async function callAt(raw: string, tool: string, input: unknown): Promise<Record<string, unknown>> {
  const address = addressOf(raw)
  const all = readAll()
  let k = all[address]
  if (!k) return { ok: false, error: "needs_sign_in", message: `This computer is not signed in to ${address}: run login ${address} first.` }
  const turn = async () => {
    if (!k?.refresh) return false
    try {
      const as = await server(address)
      const t = await oauth.processRefreshTokenResponse(as, me, await oauth.refreshTokenGrantRequest(as, me, oauth.None(), k.refresh, opts(address)))
      k = { access: t.access_token, refresh: t.refresh_token ?? k.refresh, ...(t.expires_in ? { expiresAt: Date.now() + t.expires_in * 1000 } : {}) }
      const now = readAll()
      now[address] = k
      writeAll(now)
      return true
    } catch {
      return false
    }
  }
  if (k.expiresAt && k.expiresAt < Date.now() + 10_000) await turn()
  const [plugin, name] = tool.split(".")
  if (!plugin || !name) return { ok: false, error: "bad_input", message: `Name a tool like notes.add, not "${tool}".` }
  const go = () => fetch(`${address}/api/v1/tools/${plugin}/${name}`, { method: "POST", headers: { authorization: `Bearer ${k!.access}`, "content-type": "application/json" }, body: JSON.stringify(input ?? {}) })
  let r = await go()
  if (r.status === 401 && (await turn())) r = await go()
  const b: any = await r.json().catch(() => null)
  if (r.status === 202) return { ok: true, result: b }
  if (r.ok) return { ok: true, result: b?.result ?? null }
  if (r.status === 401) return { ok: false, error: "needs_sign_in", message: `The sign-in to ${address} ended: run login ${address} again.` }
  return { ok: false, error: b?.code ?? "failed", message: b?.detail ?? `It answered ${r.status}.` }
}
