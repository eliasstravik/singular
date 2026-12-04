// The plain pages a person meets before the screens exist: sign in, the second step, a link, letting an agent in.
// Each is plain data (a PageState): the UI plugin draws it with the kit, and the plain HTML here is what shows
// without the UI plugin or without script.
import type http from "node:http"
import { parse as parseCookies } from "hono/utils/cookie"
import { serverLang } from "./i18n.ts"

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

const CSS = `
:root{color-scheme:light dark;--bg:oklch(1 0 0);--fg:oklch(.145 0 0);--sub:oklch(.5 0 0);--line:oklch(0 0 0/12%);--muted:oklch(.97 0 0);--primary:oklch(.205 0 0);--on-primary:oklch(.985 0 0);--danger:oklch(.577 .245 27.325);--ring:oklch(.708 0 0)}
@media(prefers-color-scheme:dark){:root{--bg:oklch(.145 0 0);--fg:oklch(.985 0 0);--sub:oklch(.708 0 0);--line:oklch(1 0 0/15%);--muted:oklch(.269 0 0);--primary:oklch(.922 0 0);--on-primary:oklch(.205 0 0);--danger:oklch(.704 .191 22.216);--ring:oklch(.556 0 0)}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;min-height:100dvh;background:var(--bg);color:var(--fg);font:16px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;display:flex;flex-direction:column;align-items:center;padding:32px 16px}
@media(min-width:640px){body{font-size:14px;line-height:20px;padding-top:12vh}}
main{width:100%;max-width:20rem;display:flex;flex-direction:column;gap:24px}
.head{display:flex;flex-direction:column;align-items:center;gap:12px;text-align:center}
.mark{display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:8px;background:var(--primary);color:var(--on-primary);font-weight:600;font-size:16px}
h1{margin:0;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-.01em;text-wrap:balance}
p{margin:0;text-wrap:pretty}.sub{color:var(--sub)}
form{display:flex;flex-direction:column;gap:12px;margin:0}
input{font:inherit;font-size:16px;color:inherit;background:transparent;border:1px solid var(--line);border-radius:8px;height:40px;padding:0 12px;width:100%}
@media(min-width:640px){input{font-size:14px;height:36px}}
input:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid color-mix(in oklch,var(--ring) 50%,transparent);outline-offset:0;border-color:var(--ring)}
.code{text-align:center;letter-spacing:.3em;font-variant-numeric:tabular-nums}
button,.button{font:inherit;font-weight:500;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:40px;padding:0 16px;border-radius:8px;border:1px solid transparent;background:var(--primary);color:var(--on-primary);cursor:pointer;text-decoration:none;width:100%}
@media(min-width:640px){button,.button{height:36px}}
.outline{background:transparent;color:var(--fg);border-color:var(--line)}
.row{display:flex;gap:8px}.row>*{flex:1}
.center{text-align:center}
.error{color:var(--danger);text-align:center}
.qr{align-self:center;width:144px;height:144px;border-radius:8px;overflow:hidden;background:#fff;padding:6px}
.qr svg{display:block;width:100%;height:100%}
.secret{font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere;text-align:center;color:var(--sub)}
.addr{font:14px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere;background:var(--muted);border-radius:6px;padding:8px 10px}
dl{display:grid;grid-template-columns:auto 1fr;gap:8px 24px;margin:0}dt{color:var(--sub)}dd{margin:0}
.alt{display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--line);padding-top:16px}
.box{border:1px solid var(--line);border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:12px}
`

export type PageOpts = { title: string; mark?: string; lead?: string; body?: string; error?: string }

/** One small page: the business's mark, a heading, a line under it, and what goes below. */
export function page(o: PageOpts): string {
  return `<!doctype html><html lang="${esc(serverLang())}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${esc(o.title)}</title><style>${CSS}</style></head><body>${main(o)}</body></html>`
}

function main(o: PageOpts) {
  return `<main>
<div class="head">${o.mark ? `<span class="mark" aria-hidden="true">${esc(o.mark.slice(0, 1).toUpperCase())}</span>` : ""}<h1>${esc(o.title)}</h1>${o.lead ? `<p class="sub">${esc(o.lead)}</p>` : ""}</div>
${o.error ? `<p class="error" role="alert">${esc(o.error)}</p>` : ""}${o.body ?? ""}
</main>`
}

/** A field of a page's form. */
export type Field = { name: string; label: string; type?: string; value?: string; checked?: boolean; readonly?: boolean; required?: boolean; autocomplete?: string; minlength?: number; code?: boolean; autofocus?: boolean }

/**
 * A page a person meets outside the frame (sign in, a link, letting an agent in), as plain data. The UI plugin draws
 * it with the kit; without the UI plugin, or without script, it is the plain page above.
 */
export type PageState = {
  title: string
  mark?: string
  lead?: string
  error?: string
  form?: {
    action: string
    hidden?: Record<string, string>
    fields: Field[]
    /** The buttons, last one the main one. */
    buttons: { label: string; name?: string; value?: string; outline?: boolean }[]
  }
  /** A code to scan (an SVG) and the key under it. */
  qr?: { svg: string; key: string }
  /** A line under the form. */
  foot?: string
  /** A button that is a link. */
  link?: { href: string; label: string }
  /** Other ways in, under the form, each a button that is a link ("Continue with Google"). */
  alt?: { href: string; label: string }[]
  /** A link back, above the heading: a form or a question is a page of its own, never a pop-up. */
  back?: { href: string; label: string }
  /** Lists under the heading: each a titled section of rows, a row with an optional button of its own. */
  sections?: { title: string; rows: { title: string; sub?: string; button?: PageButton }[]; empty?: string }[]
  /** Buttons that each post on their own (sign out, sign out everywhere). */
  buttons?: PageButton[]
  /** A script of this address the page also runs (a passkey's ceremony): same origin only. */
  script?: string
}

/** A button that posts a small form of its own. */
export type PageButton = { action: string; label: string; hidden?: Record<string, string>; outline?: boolean; danger?: boolean }

const buttonForm = (b: PageButton) =>
  `<form method="post" action="${esc(b.action)}">${Object.entries(b.hidden ?? {})
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("")}<button type="submit"${b.outline || b.danger ? ' class="outline"' : ""}${b.danger ? ' style="color:var(--danger)"' : ""}>${esc(b.label)}</button></form>`

export function plainBody(s: PageState): string {
  let body = ""
  for (const sec of s.sections ?? [])
    body += `<section class="box"><h2 style="margin:0;font-size:15px">${esc(sec.title)}</h2>${sec.rows.length ? sec.rows.map((r) => `<div style="display:flex;gap:12px;align-items:center;justify-content:space-between"><div><div>${esc(r.title)}</div>${r.sub ? `<div class="sub">${esc(r.sub)}</div>` : ""}</div>${r.button ? `<div style="flex:none">${buttonForm(r.button)}</div>` : ""}</div>`).join("") : `<p class="sub">${esc(sec.empty ?? "Nothing yet.")}</p>`}</section>`
  if (s.form) {
    const f = s.form
    const hidden = Object.entries(f.hidden ?? {})
      .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
      .join("")
    const qr = s.qr ? `<div class="qr" role="img" aria-label="Code to scan">${s.qr.svg}</div><p class="secret">Or type this key: ${esc(s.qr.key)}</p>` : ""
    const fields = f.fields
      .map((x) =>
        x.type === "checkbox"
          ? `<label style="display:flex;gap:.5rem;align-items:flex-start;text-align:left;font-size:.875rem"><input type="checkbox" name="${esc(x.name)}" value="yes" style="width:auto;margin-top:.2rem"${x.required ? " required" : ""}${x.checked ? " checked" : ""}> <span>${esc(x.label)}</span></label>`
          : `<input name="${esc(x.name)}"${x.type ? ` type="${esc(x.type)}"` : ""}${x.code ? ` class="code" inputmode="numeric" pattern="[0-9 ]*" maxlength="7"` : ""} aria-label="${esc(x.label)}"${x.code ? ` placeholder="000000"` : ` placeholder="${esc(x.label)}"`}${x.value !== undefined ? ` value="${esc(x.value)}"` : ""}${x.readonly ? " readonly" : ""}${x.required ? " required" : ""}${x.autocomplete ? ` autocomplete="${esc(x.autocomplete)}"` : ""}${x.minlength ? ` minlength="${x.minlength}"` : ""}${x.autofocus ? " autofocus" : ""}>`,
      )
      .join("\n")
    const buttons = f.buttons.map((b) => `<button${b.outline ? ' class="outline"' : ""} type="submit"${b.name ? ` name="${esc(b.name)}" value="${esc(b.value ?? "")}"` : ""}>${esc(b.label)}</button>`).join("")
    body += `<form method="post" action="${esc(f.action)}">${hidden}${qr}\n${fields}\n${f.buttons.length > 1 ? `<div class="row">${buttons}</div>` : buttons}${s.foot ? `\n<p class="sub center">${esc(s.foot)}</p>` : ""}</form>`
  } else if (s.foot) body += `<p class="sub center">${esc(s.foot)}</p>`
  if (s.link) body += `<a class="button outline" href="${esc(s.link.href)}">${esc(s.link.label)}</a>`
  if (s.alt?.length) body += `<div class="alt">${s.alt.map((a) => `<a class="button outline" href="${esc(a.href)}">${esc(a.label)}</a>`).join("")}</div>`
  for (const b of s.buttons ?? []) body += buttonForm(b)
  if (s.back) body = `<a href="${esc(s.back.href)}" class="sub">← ${esc(s.back.label)}</a>` + body
  return body
}

/** The plain page for a page's state. */
export function plainPage(s: PageState): string {
  return page({ title: s.title, mark: s.mark, lead: s.lead, error: s.error, body: plainBody(s) })
}

/** The plain page's main part and its style, for a page that draws itself with script and falls back to this. */
export function plainParts(s: PageState): { css: string; main: string } {
  return { css: CSS, main: main({ title: s.title, mark: s.mark, lead: s.lead, error: s.error, body: plainBody(s) }) }
}

/** What draws a page's state with the kit: the UI plugin offers it as need("pages"). */
export type PagesApi = { send: (res: http.ServerResponse, state: PageState, status?: number, headers?: Record<string, string | string[]>) => boolean }

/** Send a page's state: drawn with the kit when the UI plugin is on, else the plain page. */
export function sendState(res: http.ServerResponse, state: PageState, status = 200, pages?: PagesApi, headers: Record<string, string | string[]> = {}) {
  if (pages) return pages.send(res, state, status, headers)
  return sendPage(res, plainPage(state), status, headers)
}

const SECURITY = {
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self' http: https:; frame-ancestors 'none'; base-uri 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
}

export function sendPage(res: http.ServerResponse, html: string, status = 200, headers: Record<string, string | string[]> = {}) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...SECURITY, ...headers })
  res.end(html)
  return true
}

export function redirect(res: http.ServerResponse, to: string, headers: Record<string, string | string[]> = {}) {
  res.writeHead(303, { location: to, "cache-control": "no-store", ...headers })
  res.end()
  return true
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers })
  res.end(JSON.stringify(body))
  return true
}

export const FORM_BYTES = 64 * 1024
export class BodyTooLarge extends Error {
  constructor() {
    super("The request is too big.")
  }
}

export function isForm(req: http.IncomingMessage) {
  return String(req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() === "application/x-www-form-urlencoded"
}

/** A request's body: a form, or JSON. Forms can have at most 64 KiB. */
export async function readBody(req: http.IncomingMessage, limit = FORM_BYTES): Promise<Record<string, any>> {
  const text = await readText(req, isForm(req) ? Math.min(limit, FORM_BYTES) : limit)
  const type = String(req.headers["content-type"] ?? "")
  if (type.includes("application/json")) return text ? JSON.parse(text) : {}
  return Object.fromEntries(new URLSearchParams(text))
}

export async function readText(req: http.IncomingMessage, limit: number): Promise<string> {
  if (Number(req.headers["content-length"]) > limit) {
    req.resume()
    throw new BodyTooLarge()
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length
    if (size > limit) {
      req.resume()
      throw new BodyTooLarge()
    }
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString("utf8")
}

/**
 * A request's cookies, read by Hono's cookie reader: the first of two with one name counts (as browsers send the
 * most specific first), and a value that is not a cookie's, or does not decode, is left out instead of failing.
 */
export function cookies(req: http.IncomingMessage): Record<string, string> {
  return { ...parseCookies(String(req.headers.cookie ?? "")) }
}

/** A form post from another site is refused: the browser says where it came from. */
/**
 * Where to go after a sign-in: a path on this same site only. No other site ("//x", "/\\x"), no scheme, and no
 * control characters or backslashes anywhere (a browser reads some of them as a way to another site).
 */
export function safeNext(v: unknown, fallback: string): string {
  if (typeof v !== "string" || !v.startsWith("/") || v.startsWith("//") || v.length > 2000) return fallback
  if (/[\u0000-\u001f\u007f\\]/.test(v)) return fallback
  try {
    const u = new URL(v, "http://here.invalid")
    return u.origin === "http://here.invalid" ? v : fallback
  } catch {
    return fallback
  }
}

export function sameOrigin(req: http.IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin || origin === "null") return req.headers["sec-fetch-site"] === undefined || req.headers["sec-fetch-site"] === "same-origin" || req.headers["sec-fetch-site"] === "none"
  try {
    const o = new URL(origin)
    // The scheme too: an http page may not post to the https site. Behind the web proxy, the proxy says which it was.
    const scheme = (req.socket as { encrypted?: boolean }).encrypted ? "https:" : process.env.SINGULAR_TRUST_PROXY && req.headers["x-forwarded-proto"] ? `${String(req.headers["x-forwarded-proto"]).split(",")[0]!.trim()}:` : undefined
    if (scheme && o.protocol !== scheme) return false
    return o.host === req.headers.host
  } catch {
    return false
  }
}

/** The host names every Singular answers to: this computer's own. A page elsewhere can never name these. */
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"])
/** The Site's names (its domain, its apps' names), from the config: this Singular answers on them too. */
export const siteHosts = new Set<string>()

/**
 * Whether a request names this Singular by a host it answers to: this computer's own names, the host of its own
 * address, and any listed in SINGULAR_HOSTS (comma-separated, for a second name in front). Anything else is refused,
 * so a website that points its own name at 127.0.0.1 (DNS rebinding) can never reach dev, where you are the owner.
 */
export function knownHost(req: http.IncomingMessage, address: string): boolean {
  const raw = String(req.headers.host ?? "").trim().toLowerCase()
  if (!raw) return false
  let name: string
  try {
    name = new URL(`http://${raw}`).hostname
  } catch {
    return false
  }
  if (LOOPBACK.has(name)) return true
  const known = new Set<string>()
  try {
    if (address) known.add(new URL(address).hostname.toLowerCase())
  } catch {}
  for (const h of String(process.env.SINGULAR_HOSTS ?? "").split(",")) if (h.trim()) known.add(h.trim().toLowerCase().replace(/:\d+$/, ""))
  for (const h of siteHosts) known.add(h)
  return known.has(name)
}

/** The address the person used, for links in pages: the request's own host in dev, the set address otherwise. */
export function baseOf(req: http.IncomingMessage, address: string, mode: string): string {
  if (mode === "dev" && req.headers.host && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host)) return `http://${req.headers.host}`
  return address
}

/**
 * The caller's network address, for rate limits. Behind the real one's web proxy (or a host's edge) every request
 * comes from the proxy: with SINGULAR_TRUST_PROXY set, the address the proxy saw is the last one it added to
 * X-Forwarded-For. Without it the header is ignored, so nobody can pick their own address by sending one.
 */
export function ipOf(req: http.IncomingMessage): string {
  if (process.env.SINGULAR_TRUST_PROXY) {
    const hops = String(req.headers["x-forwarded-for"] ?? "")
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean)
    if (hops.length) return hops.at(-1)!
  }
  return req.socket.remoteAddress ?? ""
}
