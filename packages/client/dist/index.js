import * as oauth from "oauth4webapi";
function memoryStorage() {
  const m = /* @__PURE__ */ new Map();
  return { get: (k) => m.get(k), set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) };
}
class SingularError extends Error {
  code;
  status;
  detail;
  constructor(code, status, message, detail) {
    super(message);
    this.name = "SingularError";
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}
function createClient(o) {
  const address = o.address.replace(/\/+$/, "");
  const store = o.storage ?? memoryStorage();
  const f = o.fetch ?? fetch;
  const K = (k) => `singular:${o.client}:${k}`;
  const extra = o.insecure ? { [oauth.allowInsecureRequests]: true } : {};
  if (o.fetch) extra[oauth.customFetch] = o.fetch;
  const me = { client_id: o.client };
  let as;
  let keys;
  let handle;
  let kept;
  const server = async () => {
    if (as) return as;
    const issuer = new URL(`${address}/sign-in/api`);
    as = await oauth.processDiscoveryResponse(issuer, await oauth.discoveryRequest(issuer, { algorithm: "oauth2", ...extra }));
    return as;
  };
  const dpop = async () => {
    if (!o.dpop) return void 0;
    if (handle) return handle;
    const was = await store.get(K("key"));
    if (was) {
      const j = JSON.parse(was);
      keys = {
        privateKey: await crypto.subtle.importKey("jwk", j.privateKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]),
        publicKey: await crypto.subtle.importKey("jwk", j.publicKey, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"])
      };
    } else {
      keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
      await store.set(K("key"), JSON.stringify({ privateKey: await crypto.subtle.exportKey("jwk", keys.privateKey), publicKey: await crypto.subtle.exportKey("jwk", keys.publicKey) }));
    }
    handle = oauth.DPoP(me, keys);
    return handle;
  };
  const load = async () => {
    if (kept) return kept;
    const k = await store.get(K("tokens"));
    kept = k ? JSON.parse(k) : void 0;
    return kept;
  };
  const keep = async (t) => {
    kept = { access: t.access_token, ...t.refresh_token ? { refresh: t.refresh_token } : {}, ...t.expires_in ? { expiresAt: Date.now() + t.expires_in * 1e3 } : {}, type: t.token_type.toLowerCase() === "dpop" ? "dpop" : "bearer" };
    await store.set(K("tokens"), JSON.stringify(kept));
  };
  const nonced = async (go, process) => {
    try {
      return await process(await go());
    } catch (e) {
      if (!oauth.isDPoPNonceError(e)) throw e;
      return process(await go());
    }
  };
  const refresh = async () => {
    const k = await load();
    if (!k?.refresh) return false;
    const s = await server();
    const d = await dpop();
    try {
      await keep(await nonced(() => oauth.refreshTokenGrantRequest(s, me, oauth.None(), k.refresh, { ...d ? { DPoP: d } : {}, ...extra }), (r) => oauth.processRefreshTokenResponse(s, me, r)));
      return true;
    } catch {
      return false;
    }
  };
  const signIn = async (how) => {
    const by = how ?? (o.key ? { key: o.key } : void 0);
    if (!by) throw new SingularError("needs_sign_in", 401, "Say how to sign in: { key }, { code } or { browser }.");
    if ("key" in by) {
      kept = { access: by.key, type: "bearer" };
      return void await store.set(K("tokens"), JSON.stringify(kept));
    }
    const s = await server();
    const d = await dpop();
    if ("code" in by) {
      const da = await oauth.processDeviceAuthorizationResponse(s, me, await oauth.deviceAuthorizationRequest(s, me, oauth.None(), {}, extra));
      await by.code({ userCode: da.user_code, verificationUri: da.verification_uri, ...da.verification_uri_complete ? { verificationUriComplete: da.verification_uri_complete } : {}, expiresIn: da.expires_in });
      let wait = (da.interval ?? 5) * 1e3;
      const until = Date.now() + da.expires_in * 1e3;
      while (Date.now() < until) {
        if (by.signal?.aborted) throw new SingularError("declined", 403, "Stopped.");
        await new Promise((r) => setTimeout(r, wait));
        try {
          return await keep(await nonced(() => oauth.deviceCodeGrantRequest(s, me, oauth.None(), da.device_code, { ...d ? { DPoP: d } : {}, ...extra }), (r) => oauth.processDeviceCodeResponse(s, me, r)));
        } catch (e) {
          const err = e?.error ?? e?.cause?.error;
          if (err === "authorization_pending") continue;
          if (err === "slow_down") {
            wait += 5e3;
            continue;
          }
          if (err === "access_denied") throw new SingularError("declined", 403, "The person said no on the pairing page.");
          if (err === "expired_token") break;
          throw e;
        }
      }
      throw new SingularError("too_long", 408, "Nobody typed the code in time. Start again for a new one.");
    }
    const verifier = oauth.generateRandomCodeVerifier();
    const state = oauth.generateRandomState();
    const url = new URL(s.authorization_endpoint);
    url.search = new URLSearchParams({ response_type: "code", client_id: o.client, redirect_uri: by.browser.returnTo, code_challenge: await oauth.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256", state, scope: "offline_access" }).toString();
    const back = new URL(await by.browser.open(url.toString()));
    const params = oauth.validateAuthResponse(s, me, back, state);
    await keep(await nonced(() => oauth.authorizationCodeGrantRequest(s, me, oauth.None(), params, by.browser.returnTo, verifier, { ...d ? { DPoP: d } : {}, ...extra }), (r) => oauth.processAuthorizationCodeResponse(s, me, r)));
  };
  const signOut = async () => {
    kept = void 0;
    await store.remove(K("tokens"));
  };
  const send = async (method, path, body, headers = {}) => {
    const once = async () => {
      const k2 = await load();
      if (!k2) throw new SingularError("needs_sign_in", 401, "Not signed in: call signIn first.");
      const h = new Headers({ ...body !== void 0 ? { "content-type": "application/json" } : {}, ...headers });
      if (k2.type === "dpop") {
        try {
          return await oauth.protectedResourceRequest(k2.access, method, new URL(address + path), h, body === void 0 ? null : JSON.stringify(body), { DPoP: await dpop(), ...extra });
        } catch (e) {
          if (e instanceof oauth.WWWAuthenticateChallengeError) return new Response(null, { status: e.status });
          throw e;
        }
      }
      h.set("authorization", `Bearer ${k2.access}`);
      return f(address + path, { method, headers: h, ...body !== void 0 ? { body: JSON.stringify(body) } : {} });
    };
    const k = await load();
    if (k?.expiresAt && k.expiresAt < Date.now() + 1e4) await refresh();
    const r = await once();
    if (r.status === 401 && await refresh()) return once();
    return r;
  };
  const answer = async (r) => {
    const b = await r.json().catch(() => null);
    if (r.status === 202) return b;
    if (!r.ok) throw new SingularError(b?.code ?? "failed", r.status, b?.detail ?? `It answered ${r.status}.`, b?.detail_data);
    return b?.result;
  };
  const plain = async (path) => {
    const r = await send("GET", path);
    return r.ok ? r.json() : answer(r);
  };
  const offline = (e) => e instanceof TypeError || e?.cause?.code === "ECONNREFUSED";
  const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).replace(/-/g, "");
  const call = async (tool, input, opts = {}) => {
    const [plugin, name] = tool.split(".");
    const key = opts.idempotencyKey ?? (opts.queue ? newKey() : void 0);
    const path = `/api/v1/tools/${plugin}/${name}`;
    try {
      const out = await answer(await send("POST", path, input ?? {}, key ? { "idempotency-key": key } : {}));
      if (opts.kept) await store.set(K(`kept:${tool}:${JSON.stringify(input ?? {})}`), JSON.stringify(out ?? null));
      void flush();
      return out;
    } catch (e) {
      if (!offline(e)) throw e;
      if (opts.kept) {
        const was = await store.get(K(`kept:${tool}:${JSON.stringify(input ?? {})}`));
        if (was != null) return JSON.parse(was);
      }
      if (opts.queue) {
        const q = await queued();
        q.push({ id: key, tool, input: input ?? {} });
        await store.set(K("queue"), JSON.stringify(q));
        return { queued: true, id: key };
      }
      throw new SingularError("not_running", 503, "No connection to the Singular.");
    }
  };
  const queued = async () => JSON.parse(await store.get(K("queue")) ?? "[]");
  let flushing;
  const flush = () => flushing ??= (async () => {
    let sent = 0;
    try {
      for (; ; ) {
        const q = await queued();
        const next = q[0];
        if (!next) return sent;
        try {
          await answer(await send("POST", `/api/v1/tools/${next.tool.replace(".", "/")}`, next.input, { "idempotency-key": next.id }));
        } catch (e) {
          if (offline(e)) return sent;
          dropped?.(next, e);
        }
        const now = await queued();
        await store.set(K("queue"), JSON.stringify(now.filter((x) => x.id !== next.id)));
        sent++;
      }
    } finally {
      flushing = void 0;
    }
  })();
  let dropped;
  const tools = new Proxy({}, {
    get: (_t, plugin) => new Proxy({}, { get: (_x, tool) => (input, opts) => call(`${plugin}.${tool}`, input, opts) })
  });
  const listeners = /* @__PURE__ */ new Map();
  let ws;
  let opening;
  let hello;
  let helloWaiters = [];
  let retry = 500;
  let closed = false;
  const proof = async (htu, access) => {
    const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const enc = (x) => b64(new TextEncoder().encode(JSON.stringify(x)));
    const pub = await crypto.subtle.exportKey("jwk", keys.publicKey);
    const jwk = { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y };
    const ath = b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(access)));
    const head = `${enc({ typ: "dpop+jwt", alg: "ES256", jwk })}.${enc({ htm: "GET", htu, iat: Math.floor(Date.now() / 1e3), jti: newKey(), ath })}`;
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, new TextEncoder().encode(head));
    return `${head}.${b64(sig)}`;
  };
  const open = () => opening ??= (async () => {
    const k = await load();
    if (!k) throw new SingularError("needs_sign_in", 401, "Not signed in: call signIn first.");
    if (k.expiresAt && k.expiresAt < Date.now() + 1e4) await refresh();
    const now = await load();
    const url = `${address.replace(/^http/, "ws")}/_live`;
    const W = o.WebSocket ?? globalThis.WebSocket;
    const node = !o.WebSocket && typeof globalThis.process?.versions?.node === "string";
    const withHeaders = (headers) => node ? new W(url, { headers, protocols: [] }) : new W(url, void 0, { headers });
    let s;
    if (now.type === "dpop") {
      await dpop();
      s = withHeaders({ authorization: `DPoP ${now.access}`, dpop: await proof(`${address}/_live`, now.access) });
    } else s = o.WebSocket || node ? withHeaders({ authorization: `Bearer ${now.access}` }) : new W(url, ["singular", `singular.token.${now.access}`]);
    s.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m.t === "hello") {
        hello = m.who;
        retry = 500;
        for (const w of helloWaiters) w(m.who);
        helloWaiters = [];
        for (const ch of listeners.keys()) s.send(JSON.stringify({ t: "join", ch }));
      } else if (m.t === "event") for (const fn of listeners.get(m.ch) ?? []) fn(m.event, m.data);
    };
    s.onclose = () => {
      ws = void 0;
      opening = void 0;
      if (closed || !listeners.size) return;
      setTimeout(() => void open().then(() => void flush()).catch(() => {
      }), retry);
      retry = Math.min(retry * 2, 3e4);
    };
    s.onerror = () => {
    };
    ws = s;
    return s;
  })();
  const live = (channel, fn) => {
    closed = false;
    const set = listeners.get(channel) ?? /* @__PURE__ */ new Set();
    set.add(fn);
    listeners.set(channel, set);
    void open().then((s) => {
      if (s.readyState === 1 && hello) s.send(JSON.stringify({ t: "join", ch: channel }));
    }).catch(() => {
    });
    return () => {
      set.delete(fn);
      if (!set.size) {
        listeners.delete(channel);
        if (ws?.readyState === 1) ws.send(JSON.stringify({ t: "leave", ch: channel }));
      }
    };
  };
  const whoami = async () => {
    if (hello) return hello;
    closed = false;
    const got = new Promise((r) => helloWaiters.push(r));
    await open();
    return got;
  };
  const orders = async (handlers) => {
    const done = /* @__PURE__ */ new Set();
    const run = async (o2) => {
      if (done.has(o2.id)) return;
      done.add(o2.id);
      const h = handlers[o2.power];
      try {
        if (!h) throw new Error(`This device does not offer "${o2.power}".`);
        const result = await h(o2.input);
        await call("clients.answer", { order: o2.id, ok: true, result: result ?? null });
      } catch (e) {
        await call("clients.answer", { order: o2.id, ok: false, error: String(e?.message ?? e).slice(0, 500) }).catch(() => {
        });
      }
    };
    const w = await whoami();
    if (w.kind !== "device" || !w.id) throw new SingularError("not_allowed", 403, "Orders are for a station signed in as itself.");
    const stop = live(`clients.device.${w.id}`, (event, data) => {
      if (event === "order") void run(data);
    });
    const catchUp = async () => {
      for (const x of await call("clients.orders").catch(() => []) ?? []) await run(x);
    };
    await catchUp();
    const timer = setInterval(() => void catchUp(), 3e4);
    return () => {
      clearInterval(timer);
      stop();
    };
  };
  const close = () => {
    closed = true;
    listeners.clear();
    ws?.close();
    ws = void 0;
    opening = void 0;
  };
  return {
    signIn,
    signOut,
    /** Signed in already (tokens kept from before)? */
    signedIn: async () => !!await load(),
    tools,
    call,
    live,
    whoami,
    orders,
    flush,
    /** How many calls wait for a connection. */
    waiting: async () => (await queued()).length,
    onDropped: (fn) => void (dropped = fn),
    /** How a call that waited for a yes went: { state: "waiting" | "done" | "declined", … }. */
    approval: (id) => plain(`/api/v1/approvals/${encodeURIComponent(id)}`),
    /** What this sign-in reaches, as OpenAPI 3.1. */
    description: () => plain("/api/v1/openapi.json"),
    close
  };
}
export {
  SingularError,
  createClient,
  memoryStorage
};
