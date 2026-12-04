// Call a Singular from outside: a desktop app, a phone app, a station, a script. One small file on top of the
// standards: sign-in is oauth4webapi (PKCE, the device code, DPoP), calls are the plain HTTP door, Live is a WebSocket.
//
//   import { createClient } from "@eliasstravik/singular-client"
//   import type { Tools } from "./singular.d.ts"
//   const acme = createClient<Tools>({ address: "https://acme.com", client: "front-desk" })
//   await acme.signIn({ code: (c) => show(c.userCode) })
//   await acme.tools.notes.add({ text: "Hi" })
//   acme.live("notes.board", (event, data) => …)
//   acme.orders({ "open-door": async (input) => ({ opened: true }) })
//
// It runs in a web view, a browser extension, React Native and Node: only fetch, WebCrypto and WebSocket.
import * as oauth from "oauth4webapi"

/** Where the sign-in is kept: memory unless the app gives a place (a file only it reads, the phone's safe storage). */
export type Storage = {
  get(key: string): string | null | undefined | Promise<string | null | undefined>
  set(key: string, value: string): void | Promise<void>
  remove(key: string): void | Promise<void>
}

export function memoryStorage(): Storage {
  const m = new Map<string, string>()
  return { get: (k) => m.get(k), set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) }
}

/** A refusal from the Singular, as its problem details say it. */
export class SingularError extends Error {
  code: string
  status: number
  detail?: unknown
  constructor(code: string, status: number, message: string, detail?: unknown) {
    super(message)
    this.name = "SingularError"
    this.code = code
    this.status = status
    this.detail = detail
  }
}

/** A send, spend or delete from a program waits for a person's yes: this comes back instead of the answer. */
export type Waiting = { waitingForApproval: true; id: string; message: string }
/** A call kept for later because there was no connection: it is sent once, when there is. */
export type Queued = { queued: true; id: string }

type AnyTools = Record<string, Record<string, (input?: any) => Promise<unknown>>>
type CallOptions = {
  /** No connection: keep it and send it once when there is (with the same Idempotency-Key, so never twice). */
  queue?: boolean
  /** No connection: answer the last answer this call had (for a view), instead of failing. */
  kept?: boolean
  /** Sent as Idempotency-Key; made for you when queue is on. */
  idempotencyKey?: string
}
type Typed<T extends AnyTools> = { [P in keyof T]: { [K in keyof T[P]]: (...a: [...Parameters<T[P][K]>, CallOptions?]) => ReturnType<T[P][K]> } }

export type ClientOptions = {
  /** The Singular's address: https://acme.com (or the Site's, for a client for users). */
  address: string
  /** The client's name: its folder in clients/. */
  client: string
  storage?: Storage
  /** A key, for a system client (made in Settings, Clients). */
  key?: string
  /** A station's tokens are tied to a key made here that never leaves it (DPoP). On for "for": "device". */
  dpop?: boolean
  fetch?: typeof fetch
  /** The WebSocket to use: the global one, or (in Node, for a station) one that takes headers, like ws's. */
  WebSocket?: new (url: string, protocols?: string | string[], options?: { headers?: Record<string, string> }) => any
  /** For a Singular on this computer over http (dev): allow it. Never for a real address. */
  insecure?: boolean
}

type WebSocketLike = {
  readyState: number
  send(data: string): void
  close(): void
  onopen: ((e: any) => void) | null
  onmessage: ((e: { data: any }) => void) | null
  onclose: ((e: any) => void) | null
  onerror: ((e: any) => void) | null
}

type Kept = { access: string; refresh?: string; expiresAt?: number; type: "bearer" | "dpop" }

export type CodeShown = { userCode: string; verificationUri: string; verificationUriComplete?: string; expiresIn: number }

export type SignIn =
  /** A system's key. */
  | { key: string }
  /** A station, a TV, the command line: show the code, a person types it on <address>/pair. */
  | { code: (c: CodeShown) => void | Promise<void>; signal?: AbortSignal }
  /**
   * A desktop or phone app: the system's browser. open() shows the page and resolves with the address it came back to
   * (the app's own return address, from its client.json "returns").
   */
  | { browser: { returnTo: string; open: (url: string) => Promise<string> } }

export function createClient<T extends AnyTools = AnyTools>(o: ClientOptions) {
  const address = o.address.replace(/\/+$/, "")
  const store = o.storage ?? memoryStorage()
  const f = o.fetch ?? fetch
  const K = (k: string) => `singular:${o.client}:${k}`
  const extra: Record<string | symbol, unknown> = o.insecure ? { [oauth.allowInsecureRequests]: true } : {}
  if (o.fetch) extra[oauth.customFetch] = o.fetch
  const me: oauth.Client = { client_id: o.client }
  let as: oauth.AuthorizationServer | undefined
  let keys: CryptoKeyPair | undefined
  let handle: oauth.DPoPHandle | undefined
  let kept: Kept | undefined

  const server = async () => {
    if (as) return as
    const issuer = new URL(`${address}/sign-in/api`)
    as = await oauth.processDiscoveryResponse(issuer, await oauth.discoveryRequest(issuer, { algorithm: "oauth2", ...extra }))
    return as
  }
  /** The device's own key: made once, kept in storage, never sent anywhere. */
  const dpop = async () => {
    if (!o.dpop) return undefined
    if (handle) return handle
    const was = await store.get(K("key"))
    if (was) {
      const j = JSON.parse(was)
      keys = {
        privateKey: await crypto.subtle.importKey("jwk", j.privateKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]),
        publicKey: await crypto.subtle.importKey("jwk", j.publicKey, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]),
      }
    } else {
      keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair
      await store.set(K("key"), JSON.stringify({ privateKey: await crypto.subtle.exportKey("jwk", keys.privateKey), publicKey: await crypto.subtle.exportKey("jwk", keys.publicKey) }))
    }
    handle = oauth.DPoP(me, keys)
    return handle
  }
  const load = async () => {
    if (kept) return kept
    const k = await store.get(K("tokens"))
    kept = k ? (JSON.parse(k) as Kept) : undefined
    return kept
  }
  const keep = async (t: oauth.TokenEndpointResponse) => {
    kept = { access: t.access_token, ...(t.refresh_token ? { refresh: t.refresh_token } : {}), ...(t.expires_in ? { expiresAt: Date.now() + t.expires_in * 1000 } : {}), type: t.token_type.toLowerCase() === "dpop" ? "dpop" : "bearer" }
    await store.set(K("tokens"), JSON.stringify(kept))
  }
  /** Retry once with the server's nonce, as DPoP asks. */
  const nonced = async (go: () => Promise<Response>, process: (r: Response) => Promise<oauth.TokenEndpointResponse>) => {
    try {
      return await process(await go())
    } catch (e) {
      if (!oauth.isDPoPNonceError(e)) throw e
      return process(await go())
    }
  }
  const refresh = async () => {
    const k = await load()
    if (!k?.refresh) return false
    const s = await server()
    const d = await dpop()
    try {
      await keep(await nonced(() => oauth.refreshTokenGrantRequest(s, me, oauth.None(), k.refresh!, { ...(d ? { DPoP: d } : {}), ...extra }), (r) => oauth.processRefreshTokenResponse(s, me, r)))
      return true
    } catch {
      return false
    }
  }

  const signIn = async (how?: SignIn): Promise<void> => {
    const by = how ?? (o.key ? { key: o.key } : undefined)
    if (!by) throw new SingularError("needs_sign_in", 401, "Say how to sign in: { key }, { code } or { browser }.")
    if ("key" in by) {
      kept = { access: by.key, type: "bearer" }
      return void (await store.set(K("tokens"), JSON.stringify(kept)))
    }
    const s = await server()
    const d = await dpop()
    if ("code" in by) {
      const da = await oauth.processDeviceAuthorizationResponse(s, me, await oauth.deviceAuthorizationRequest(s, me, oauth.None(), {}, extra))
      await by.code({ userCode: da.user_code, verificationUri: da.verification_uri, ...(da.verification_uri_complete ? { verificationUriComplete: da.verification_uri_complete } : {}), expiresIn: da.expires_in })
      let wait = (da.interval ?? 5) * 1000
      const until = Date.now() + da.expires_in * 1000
      while (Date.now() < until) {
        if (by.signal?.aborted) throw new SingularError("declined", 403, "Stopped.")
        await new Promise((r) => setTimeout(r, wait))
        try {
          return await keep(await nonced(() => oauth.deviceCodeGrantRequest(s, me, oauth.None(), da.device_code, { ...(d ? { DPoP: d } : {}), ...extra }), (r) => oauth.processDeviceCodeResponse(s, me, r)))
        } catch (e: any) {
          const err = e?.error ?? e?.cause?.error
          if (err === "authorization_pending") continue
          if (err === "slow_down") {
            wait += 5000
            continue
          }
          if (err === "access_denied") throw new SingularError("declined", 403, "The person said no on the pairing page.")
          if (err === "expired_token") break
          throw e
        }
      }
      throw new SingularError("too_long", 408, "Nobody typed the code in time. Start again for a new one.")
    }
    const verifier = oauth.generateRandomCodeVerifier()
    const state = oauth.generateRandomState()
    const url = new URL(s.authorization_endpoint!)
    url.search = new URLSearchParams({ response_type: "code", client_id: o.client, redirect_uri: by.browser.returnTo, code_challenge: await oauth.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256", state, scope: "offline_access" }).toString()
    const back = new URL(await by.browser.open(url.toString()))
    const params = oauth.validateAuthResponse(s, me, back, state)
    await keep(await nonced(() => oauth.authorizationCodeGrantRequest(s, me, oauth.None(), params, by.browser.returnTo, verifier, { ...(d ? { DPoP: d } : {}), ...extra }), (r) => oauth.processAuthorizationCodeResponse(s, me, r)))
  }

  const signOut = async () => {
    kept = undefined
    await store.remove(K("tokens"))
  }

  /** One request with the sign-in: a fresh proof for a station; once more after turning the token when it ran out. */
  const send = async (method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> => {
    const once = async () => {
      const k = await load()
      if (!k) throw new SingularError("needs_sign_in", 401, "Not signed in: call signIn first.")
      const h = new Headers({ ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers })
      if (k.type === "dpop") {
        try {
          return await oauth.protectedResourceRequest(k.access, method, new URL(address + path), h, body === undefined ? null : JSON.stringify(body), { DPoP: (await dpop())!, ...extra })
        } catch (e: any) {
          if (e instanceof oauth.WWWAuthenticateChallengeError) return new Response(null, { status: e.status })
          throw e
        }
      }
      h.set("authorization", `Bearer ${k.access}`)
      return f(address + path, { method, headers: h, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    }
    const k = await load()
    if (k?.expiresAt && k.expiresAt < Date.now() + 10_000) await refresh()
    const r = await once()
    if (r.status === 401 && (await refresh())) return once()
    return r
  }

  const answer = async (r: Response) => {
    const b: any = await r.json().catch(() => null)
    if (r.status === 202) return b as Waiting
    if (!r.ok) throw new SingularError(b?.code ?? "failed", r.status, b?.detail ?? `It answered ${r.status}.`, b?.detail_data)
    return b?.result
  }

  /** A GET whose answer is the body itself (an approval, the description). */
  const plain = async (path: string): Promise<any> => {
    const r = await send("GET", path)
    return r.ok ? r.json() : answer(r)
  }

  const offline = (e: unknown) => e instanceof TypeError || (e as any)?.cause?.code === "ECONNREFUSED"
  const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/-/g, "")

  const call = async (tool: string, input?: unknown, opts: CallOptions = {}): Promise<any> => {
    const [plugin, name] = tool.split(".")
    const key = opts.idempotencyKey ?? (opts.queue ? newKey() : undefined)
    const path = `/api/v1/tools/${plugin}/${name}`
    try {
      const out = await answer(await send("POST", path, input ?? {}, key ? { "idempotency-key": key } : {}))
      if (opts.kept) await store.set(K(`kept:${tool}:${JSON.stringify(input ?? {})}`), JSON.stringify(out ?? null))
      void flush()
      return out
    } catch (e) {
      if (!offline(e)) throw e
      if (opts.kept) {
        const was = await store.get(K(`kept:${tool}:${JSON.stringify(input ?? {})}`))
        if (was != null) return JSON.parse(was)
      }
      if (opts.queue) {
        const q = await queued()
        q.push({ id: key!, tool, input: input ?? {} })
        await store.set(K("queue"), JSON.stringify(q))
        return { queued: true, id: key! } satisfies Queued
      }
      throw new SingularError("not_running", 503, "No connection to the Singular.")
    }
  }
  const queued = async (): Promise<{ id: string; tool: string; input: unknown }[]> => JSON.parse((await store.get(K("queue"))) ?? "[]")
  let flushing: Promise<number> | undefined
  /** Send what waited for a connection, each once and in order. Answers how many went. */
  const flush = (): Promise<number> =>
    (flushing ??= (async () => {
      let sent = 0
      try {
        for (;;) {
          const q = await queued()
          const next = q[0]
          if (!next) return sent
          try {
            await answer(await send("POST", `/api/v1/tools/${next.tool.replace(".", "/")}`, next.input, { "idempotency-key": next.id }))
          } catch (e) {
            if (offline(e)) return sent
            // Refused for good (a bad input, no longer allowed): it is dropped, and onDropped hears why.
            dropped?.(next, e as SingularError)
          }
          const now = await queued()
          await store.set(K("queue"), JSON.stringify(now.filter((x) => x.id !== next.id)))
          sent++
        }
      } finally {
        flushing = undefined
      }
    })())
  let dropped: ((call: { tool: string; input: unknown }, why: SingularError) => void) | undefined

  const tools = new Proxy({} as Typed<T>, {
    get: (_t, plugin: string) => new Proxy({}, { get: (_x, tool: string) => (input?: unknown, opts?: CallOptions) => call(`${plugin}.${tool}`, input, opts) }),
  })

  // ---------- Live ----------
  const listeners = new Map<string, Set<(event: string, data: unknown) => void>>()
  let ws: WebSocketLike | undefined
  let opening: Promise<WebSocketLike> | undefined
  let hello: { kind: string; id?: string; name?: string } | undefined
  let helloWaiters: ((h: { kind: string; id?: string }) => void)[] = []
  let retry = 500
  let closed = false

  /** A DPoP proof for the WebSocket's opening (the library makes the ones for HTTP calls). */
  const proof = async (htu: string, access: string) => {
    const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    const enc = (x: unknown) => b64(new TextEncoder().encode(JSON.stringify(x)))
    const pub = await crypto.subtle.exportKey("jwk", keys!.publicKey)
    const jwk = { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y }
    const ath = b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(access)))
    const head = `${enc({ typ: "dpop+jwt", alg: "ES256", jwk })}.${enc({ htm: "GET", htu, iat: Math.floor(Date.now() / 1000), jti: newKey(), ath })}`
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys!.privateKey, new TextEncoder().encode(head))
    return `${head}.${b64(sig)}`
  }
  const open = (): Promise<WebSocketLike> =>
    (opening ??= (async () => {
      const k = await load()
      if (!k) throw new SingularError("needs_sign_in", 401, "Not signed in: call signIn first.")
      if (k.expiresAt && k.expiresAt < Date.now() + 10_000) await refresh()
      const now = (await load())!
      const url = `${address.replace(/^http/, "ws")}/_live`
      const W: any = o.WebSocket ?? (globalThis as any).WebSocket
      // Node's own WebSocket takes headers ({ headers }); ws's takes them third; a browser's takes none, so a web view
      // sends its token as a subprotocol (a station's token needs its proof in a header: it runs in Node).
      const node = !o.WebSocket && typeof (globalThis as any).process?.versions?.node === "string"
      const withHeaders = (headers: Record<string, string>): WebSocketLike => (node ? new W(url, { headers, protocols: [] }) : new W(url, undefined, { headers }))
      let s: WebSocketLike
      if (now.type === "dpop") {
        await dpop()
        s = withHeaders({ authorization: `DPoP ${now.access}`, dpop: await proof(`${address}/_live`, now.access) })
      } else s = o.WebSocket || node ? withHeaders({ authorization: `Bearer ${now.access}` }) : new W(url, ["singular", `singular.token.${now.access}`])
      s.onmessage = (e) => {
        let m: any
        try {
          m = JSON.parse(String(e.data))
        } catch {
          return
        }
        if (m.t === "hello") {
          hello = m.who
          retry = 500
          for (const w of helloWaiters) w(m.who)
          helloWaiters = []
          for (const ch of listeners.keys()) s.send(JSON.stringify({ t: "join", ch }))
        } else if (m.t === "event") for (const fn of listeners.get(m.ch) ?? []) fn(m.event, m.data)
      }
      s.onclose = () => {
        ws = undefined
        opening = undefined
        if (closed || !listeners.size) return
        // Back after a cut: open again, join again, and fetch what waited (a station's orders).
        setTimeout(() => void open().then(() => void flush()).catch(() => {}), retry)
        retry = Math.min(retry * 2, 30_000)
      }
      s.onerror = () => {}
      ws = s
      return s
    })())
  /** Hear a channel's events while the app is open. Answers a function that stops. */
  const live = (channel: string, fn: (event: string, data: any) => void) => {
    closed = false
    const set = listeners.get(channel) ?? new Set()
    set.add(fn)
    listeners.set(channel, set)
    void open()
      .then((s) => {
        if (s.readyState === 1 && hello) s.send(JSON.stringify({ t: "join", ch: channel }))
      })
      .catch(() => {})
    return () => {
      set.delete(fn)
      if (!set.size) {
        listeners.delete(channel)
        if (ws?.readyState === 1) ws.send(JSON.stringify({ t: "leave", ch: channel }))
      }
    }
  }
  /** Who the line says this is (for a station: kind "device" and its id). */
  const whoami = async () => {
    if (hello) return hello
    closed = false
    const got = new Promise<{ kind: string; id?: string }>((r) => helloWaiters.push(r))
    await open()
    return got
  }

  /**
   * A station's orders: one function per power it offers (its orders/ files). Each order a plugin sends comes down the
   * Live line and is answered once; after a cut connection, the ones still waiting are fetched.
   */
  const orders = async (handlers: Record<string, (input: any) => unknown | Promise<unknown>>) => {
    const done = new Set<string>()
    const run = async (o2: { id: string; power: string; input: unknown }) => {
      if (done.has(o2.id)) return
      done.add(o2.id)
      const h = handlers[o2.power]
      try {
        if (!h) throw new Error(`This device does not offer "${o2.power}".`)
        const result = await h(o2.input)
        await call("clients.answer", { order: o2.id, ok: true, result: result ?? null })
      } catch (e: any) {
        await call("clients.answer", { order: o2.id, ok: false, error: String(e?.message ?? e).slice(0, 500) }).catch(() => {})
      }
    }
    const w = await whoami()
    if (w.kind !== "device" || !w.id) throw new SingularError("not_allowed", 403, "Orders are for a station signed in as itself.")
    const stop = live(`clients.device.${w.id}`, (event, data) => {
      if (event === "order") void run(data)
    })
    const catchUp = async () => {
      for (const x of ((await call("clients.orders").catch(() => [])) as any[]) ?? []) await run(x)
    }
    await catchUp()
    const timer = setInterval(() => void catchUp(), 30_000)
    return () => {
      clearInterval(timer)
      stop()
    }
  }

  const close = () => {
    closed = true
    listeners.clear()
    ws?.close()
    ws = undefined
    opening = undefined
  }

  return {
    signIn,
    signOut,
    /** Signed in already (tokens kept from before)? */
    signedIn: async () => !!(await load()),
    tools,
    call: call as (tool: string, input?: unknown, opts?: CallOptions) => Promise<any>,
    live,
    whoami,
    orders,
    flush,
    /** How many calls wait for a connection. */
    waiting: async () => (await queued()).length,
    onDropped: (fn: typeof dropped) => void (dropped = fn),
    /** How a call that waited for a yes went: { state: "waiting" | "done" | "declined", … }. */
    approval: (id: string) => plain(`/api/v1/approvals/${encodeURIComponent(id)}`),
    /** What this sign-in reaches, as OpenAPI 3.1. */
    description: () => plain("/api/v1/openapi.json"),
    close,
  }
}

export type SingularClient<T extends AnyTools = AnyTools> = ReturnType<typeof createClient<T>>
