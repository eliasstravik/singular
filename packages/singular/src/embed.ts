// The whole web app inside a chat app's view (an MCP App's embedded site). Only a deployed Singular with a real
// address does it: a chat app frames only an https origin with a name (never an address on this computer, an IP or a
// private name), and only where it allows that origin. The view in the chat runs on its own sandbox origin; for
// Claude that origin is fixed by the connection's address (its `ui.domain`), so the site can name it, and only it,
// as a page that may frame it.
import { createHash } from "node:crypto"

/** The chat app that names its sandbox origin this way, and frames sites inside it. */
export const CLAUDE = { app: "https://claude.ai", suffix: ".claudemcpcontent.com" }

/** This Singular's own origin, when a chat app may frame it: real mode, https, a name that is not an IP or private. */
export function embedOrigin(mode: string, address: string): string | undefined {
  if (mode !== "real") return undefined
  let u: URL
  try {
    u = new URL(address)
  } catch {
    return undefined
  }
  if (u.protocol !== "https:") return undefined
  const host = u.hostname
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":") || host.startsWith("[")) return undefined
  if (!host.includes(".") || /\.(local|internal|lan|home|localhost|test|example|invalid)$/i.test(host) || host === "localhost") return undefined
  return u.origin
}

/** The connection's address as a chat app is given it: the Singular's address and /agent. */
export const connectionUrl = (address: string) => `${address.replace(/\/+$/, "")}/agent`

/**
 * Claude's sandbox host for this connection: the first 32 hex characters of the SHA-256 of the connection's address,
 * then .claudemcpcontent.com. The address must be the one typed into Claude, character for character.
 */
export function claudeDomain(address: string): string {
  return claudeHost(connectionUrl(address))
}

/** Claude's sandbox host for a connection's address as typed, scheme, path and any trailing slash included. */
export const claudeHost = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 32) + CLAUDE.suffix

/** Who may frame this Singular's pages: the chat app's sandbox for this connection, and the chat app itself. */
export function frameAncestors(mode: string, address: string): string[] {
  if (!embedOrigin(mode, address)) return []
  return [`https://${claudeDomain(address)}`, CLAUDE.app]
}
