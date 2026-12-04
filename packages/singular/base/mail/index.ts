import { serverLang, serverText } from "../../src/i18n.ts"
// Mail: the email the business sends. Every mail is queued first (a row), then sent by whichever box takes it, with
// growing waits between tries, the way Rails' Action Mailer and Laravel's mail go through a job. The sending service
// is an account in the vault (an HTTP email API: its key never reaches Singular). In dev, and until that account is
// set up, mails are caught in a mailbox page instead of sent. "News" needs the user's consent and carries a one-click
// unsubscribe (RFC 8058); a bounce or a complaint, signed by the sender, puts the address on the do-not-send list.
import { SENDERS } from "./senders/index.ts"
import { randomBytes } from "node:crypto"
import type http from "node:http"
import { type AccountsCtx } from "../accounts/index.ts"
import { readConfig } from "../../src/config.ts"
import { type Db, type Person, plugin, Refusal, type Schema } from "../../src/index.ts"
import { esc, sendJson } from "../../src/page.ts"
import { smallSecrets } from "../../src/vault.ts"
import { verify } from "../triggers/signature.ts"
import type { QueueApi } from "../../src/queue.ts"

export type MailKind = "needed" | "news"
export type Mail = { kind: MailKind; subject: string; text: string; html?: string }

/** What Mail offers the other plugins' code, as need("mail"). */
export type MailApi = {
  /** Queue a mail to an address, or to a user (by id). News to a user without their consent is refused. */
  send: (to: string | { user: string }, m: Mail) => Promise<{ queued: boolean; id?: string; why?: string }>
  /** Caught mails (dev, or before the sending account is set up), newest first: for tests and the mailbox page. */
  caught: (to?: string) => Promise<{ id: string; to: string; subject: string; text: string; at: string }[]>
  /** Whether a mail queued now is really sent, or caught in the mailbox (dev, or no sending service set up yet). */
  sending: () => Promise<"sent" | "caught">
}

/** What Users offers Mail: a user's address and consents, and the unsubscribe link of a news mail. */
type UsersForMail = { addressOf: (user: string) => Promise<string | undefined>; hasConsent: (user: string, what: string) => Promise<boolean>; unsubscribeLink: (user: string) => Promise<string> }

/** Waits between tries: 15 seconds, a minute, 5 minutes, half an hour, 2 hours. Then it has failed. */
const WAITS = [15, 60, 300, 1800, 7200]
/** The shared queue's name for mails. */
const QUEUE = "mail"

const isAdmin = (p: Person) => (p.kind ?? "member") === "member" && (p.role === "Owner" || p.role === "Admin")

export default plugin({
  async start(ctx) {
    let dbv: Db | undefined
    const db = () => (dbv ??= ctx.from<Db>("db"))
    const business = () => {
      try {
        return readConfig(ctx.root).name
      } catch {
        return "Singular"
      }
    }
    const small = smallSecrets(ctx.dataDir)
    const users = () => ctx.need<UsersForMail>("users-mail")
    const setting = async <T>(key: string, fallback: T): Promise<T> => ((await db().one("select value from settings where key = $1", [key]))?.value as T) ?? fallback
    const settings = async () => ({ sender: await setting<string>("sender", "json"), from: await setting<string>("from", ""), api: await setting<string>("api", "") })
    const senderOf = (id: string) => SENDERS[id] ?? SENDERS.json!
    const account = () => {
      try {
        return ctx.from<AccountsCtx>("accounts")
      } catch {
        return undefined
      }
    }
    /** Is a real sending service set up: an address to send from, the API's address, and the account ready? */
    const live = async () => {
      const s = await settings()
      if (!s.from || !s.api) return false
      return (await account()?.ready("mail").catch(() => false)) ?? false
    }

    const send = async (to: string | { user: string }, m: Mail, plugin?: string) => {
      if (!m || (m.kind !== "needed" && m.kind !== "news")) throw new Refusal("bad_input", serverText("server.mail.aMailIsNeededACode"))
      const subject = String(m.subject ?? "").trim().slice(0, 200)
      const text = String(m.text ?? "").slice(0, 100_000)
      if (!subject || !text) throw new Refusal("bad_input", serverText("server.mail.aMailNeedsASubjectAnd"))
      let address: string | undefined
      let user: string | undefined
      if (typeof to === "object" && to && typeof to.user === "string") {
        user = to.user
        address = await users()?.addressOf(user)
        if (!address) return { queued: false, why: "That user has no email address." }
        if (m.kind === "news" && !(await users()?.hasConsent(user, "news"))) return { queued: false, why: "That user has not said yes to news." }
      } else address = String(to ?? "").trim()
      if (!/^[^\s@]+@[^\s@]+$/.test(address) || address.length > 254) throw new Refusal("bad_input", serverText("server.mail.isNotAnEmailAddress", { address }))
      if (m.kind === "news" && !user) return { queued: false, why: "News goes only to users who said yes to it." }
      if (await db().one("select 1 from do_not_send where lower(address) = lower($1)", [address])) return { queued: false, why: `${address} bounced or complained before: it is on the do-not-send list.` }
      const headers: Record<string, string> = {}
      let body = text
      if (m.kind === "news" && user) {
        const link = await users()!.unsubscribeLink(user)
        headers["List-Unsubscribe"] = `<${link}>`
        headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click"
        body += `\n\n--\nNo more news from ${business()}: ${link}`
      }
      const id = "mail_" + randomBytes(9).toString("base64url")
      await db().query("insert into outbox (id, to_address, to_user, kind, subject, text, html, headers, plugin) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)", [id, address, user ?? null, m.kind, subject, body, m.html ?? null, JSON.stringify(headers), plugin ?? null])
      // Nothing is really sent (dev, or no sending service yet): caught in the mailbox at once. Else the queue sends it.
      if (!(await live())) await db().query("update outbox set state = 'caught', tries = 1, sent_at = now() where id = $1", [id])
      else await later(id)
      return { queued: true, id }
    }

    // ---------- the queue ----------
    // Each mail (and each try again) is a job on the shared queue (pg-boss): one box sends it, at once or after its
    // wait. The outbox keeps the mail and its state; once a minute, a mail the queue does not hold is sent again.
    let timer: NodeJS.Timeout | undefined
    let running: Promise<void> | undefined
    let stopped = false
    const queue = () => ctx.need<QueueApi>("queue")
    const later = async (id: string, after?: Date) => {
      const q = queue()
      if (q) await q.send(QUEUE, { id }, after ? { after } : {}).catch((e) => ctx.log(`the queue did not take ${id}: ${e?.message ?? e}`))
      else kick()
    }
    const kick = () => {
      if (stopped) return
      running ??= work().catch((e) => ctx.log(`the mail queue could not be read: ${e?.message ?? e}`)).finally(() => (running = undefined))
    }
    const work = async (only?: string) => {
      // Claim due mails: one box takes each (skip locked), so several boxes never send one twice.
      const rows = await db().query(
        "update outbox set state = 'sending', tries = tries + 1, sending_at = now() where id in (select id from outbox where ((state = 'queued' and next_at <= now() + interval '1 second') or (state = 'sending' and sending_at < now() - interval '2 minutes')) and ($1::text is null or id = $1) order by made_at limit 20 for update skip locked) returning *",
        [only ?? null],
      )
      if (!rows.length) return
      const real = await live()
      const s = await settings()
      for (const r of rows) {
        if (!real) {
          // Not sent: caught in the mailbox, where dev (and an owner before the service is set up) reads it.
          await db().query("update outbox set state = 'caught', sent_at = now() where id = $1", [r.id])
          continue
        }
        try {
          const res = await account()!.fetch("mail", s.api, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(senderOf(s.sender).body({ from: s.from, to: r.to_address, subject: r.subject, text: r.text, ...(r.html ? { html: r.html } : {}), headers: r.headers ?? {} })),
          })
          if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`)
          await db().query("update outbox set state = 'sent', sent_at = now(), error = null where id = $1", [r.id])
        } catch (e: any) {
          const wait = WAITS[r.tries - 1]
          if (wait === undefined) await db().query("update outbox set state = 'failed', error = $2 where id = $1", [r.id, String(e?.message ?? e).slice(0, 500)])
          else {
            await db().query("update outbox set state = 'queued', next_at = now() + make_interval(secs => $2), error = $3 where id = $1", [r.id, wait, String(e?.message ?? e).slice(0, 500)])
            await later(r.id, new Date(Date.now() + wait * 1000))
          }
        }
      }
      // More may be waiting.
      if (!only && rows.length === 20) await work()
    }
    ctx.onStarted(() => {
      void queue()
        ?.work(QUEUE, ({ id }) => work(String(id)), { atOnce: 4 })
        .catch((e) => ctx.log(`the queue's mail worker did not start: ${e?.message ?? e}`))
      // The safety net, once a minute: a due mail the queue does not hold (one queued before it) is sent.
      timer = setInterval(kick, 60_000)
      timer.unref()
      kick()
    })
    stopMail = async () => {
      await queue()?.off(QUEUE)
      stopped = true
      if (timer) clearInterval(timer)
      await running?.catch(() => {})
    }

    const caught = async (to?: string) =>
      (await db().query("select id, to_address, subject, text, made_at from outbox where state = 'caught' and ($1::text is null or lower(to_address) = lower($1)) order by made_at desc, id desc limit 200", [to ?? null])).map((r) => ({ id: r.id, to: r.to_address, subject: r.subject, text: r.text, at: new Date(r.made_at).toISOString() }))

    ctx.provide("mail", { send, caught, sending: async () => ((await live()) ? "sent" : "caught") } satisfies MailApi)
    // A plugin's mail: only from a tool that says Send (so an agent's call asks its person first) or a trigger its
    // maker said yes to, and at most SINGULAR_MAIL_HOURLY (200) an hour per plugin. The base's own mails (codes,
    // invitations, alerts) go through need("mail") and are not counted.
    const hourly = () => Math.max(1, Number(process.env.SINGULAR_MAIL_HOURLY) || 200)
    ctx.give("mail", (p, call) => ({
      send: async (to: string | { user: string }, m: Mail) => {
        if (call?.does !== "Send" && !call?.trigger) throw new Refusal("not_allowed", serverText("server.mail.maySendMailOnlyFromA", { title: p.title }))
        const n = (await db().one<{ n: number }>("select count(*)::int as n from outbox where plugin = $1 and made_at > now() - interval '1 hour'", [p.name]))?.n ?? 0
        if (n >= hourly()) throw new Refusal("not_allowed", serverText("server.mail.sentMailsInTheLastHour", { title: p.title, n }))
        return send(to, m, p.name)
      },
    }))

    // ---------- the team's side: tools first ----------
    const adminsOnly = (p: Person) => {
      if (!isAdmin(p)) throw new Refusal("not_allowed", serverText("server.mail.mailSSettingsAreForThe"))
    }
    const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: "object", properties, required })
    ctx.tool("status", {
      roles: ["Owner", "Admin"],
      does: "View",
      about: "Mail: whether mails are really sent (the address they come from, the sending service's address and its account) or caught in the mailbox, and how many wait, failed or were sent today.",
      run: async (_i, c) => {
        adminsOnly(c.person)
        const s = await settings()
        const counts = Object.fromEntries((await db().query("select state, count(*)::int as n from outbox where made_at > now() - interval '1 day' group by state")).map((r) => [r.state, r.n]))
        const sender = senderOf(s.sender)
        return { sending: (await live()) ? "Sent through the sending service" : "Caught in the mailbox (not sent)", sender: sender.id, senderTitle: sender.title, senders: Object.values(SENDERS).map((x) => ({ id: x.id, title: x.title, api: x.api, header: x.header })), from: s.from || null, api: s.api || null, account: (await account()?.ready("mail").catch(() => false)) ? "ready" : "not set up (accounts.add with the name mail)", lastDay: counts, doNotSend: (await db().one("select count(*)::int as n from do_not_send"))?.n ?? 0 }
      },
    })
    ctx.tool("set", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      asks: (_i, c) => {
        adminsOnly(c.person)
        return {}
      },
      activity: () => serverText("server.mail.changedHowMailIsSent"),
      about: `Set how mail is sent (owner and admins): sender (the service by name: ${Object.values(SENDERS).map((s) => `"${s.id}" ${s.title}`).join(", ")}; it shapes each mail the way that service takes it and fills in its address), from (the address mails come from, like "Acme <hello@acme.com>") and api (the service's address; for "json", one that takes a mail as JSON: from, to, subject, text, html, headers). Its key is the account named mail (accounts.add, with the header mail.status names for the sender).`,
      input: obj({ sender: { type: "string", enum: Object.keys(SENDERS) }, from: { type: "string" }, api: { type: "string" } }),
      run: async (i: { sender?: string; from?: string; api?: string }, c) => {
        adminsOnly(c.person)
        if (i.sender !== undefined) {
          const s = SENDERS[i.sender]
          if (!s) throw new Refusal("bad_input", serverText("server.mail.mailKnowsTheseSenders", { value: Object.keys(SENDERS).join(", ") }))
          await db().query("insert into settings (key, value) values ('sender', $1::jsonb) on conflict (key) do update set value = excluded.value", [JSON.stringify(s.id)])
          if (i.api === undefined && s.api) i.api = s.api
        }
        if (i.from !== undefined) {
          if (i.from && !/@/.test(i.from)) throw new Refusal("bad_input", serverText("server.mail.mailsComeFromAnAddressLike"))
          await db().query("insert into settings (key, value) values ('from', $1::jsonb) on conflict (key) do update set value = excluded.value", [JSON.stringify(i.from.trim())])
        }
        if (i.api !== undefined) {
          if (i.api) {
            let u: URL
            try {
              u = new URL(i.api)
            } catch {
              throw new Refusal("bad_input", serverText("server.mail.theSendingServiceSAddressStarts"))
            }
            if (u.protocol !== "https:" && !/^(127\.0\.0\.1|localhost)$/.test(u.hostname)) throw new Refusal("bad_input", serverText("server.mail.theSendingServiceSAddressStarts"))
          }
          await db().query("insert into settings (key, value) values ('api', $1::jsonb) on conflict (key) do update set value = excluded.value", [JSON.stringify(i.api.trim())])
        }
        return settings()
      },
    })
    ctx.tool("outbox", {
      roles: ["Owner", "Admin"],
      does: "View",
      about: "The last mails (owner and admins): to whom, what, and how each went (queued, sent, caught in the mailbox, failed and why).",
      input: obj({ to: { type: "string", description: "Only mails to this address." } }),
      run: async (i: { to?: string }, c) => {
        adminsOnly(c.person)
        return (await db().query("select id, to_address, kind, subject, state, tries, error, made_at, sent_at from outbox where ($1::text is null or lower(to_address) = lower($1)) order by made_at desc limit 100", [i.to ?? null])).map((r) => ({ id: r.id, to: r.to_address, kind: r.kind, subject: r.subject, state: r.state, tries: r.tries, ...(r.error ? { error: r.error } : {}), at: new Date(r.made_at).toISOString() }))
      },
    })
    ctx.tool("mailbox", {
      roles: ["Owner", "Admin"],
      does: "View",
      about: "The mailbox (owner and admins): mails caught instead of sent (in dev, or before the sending service is set up), with their text.",
      input: obj({ to: { type: "string" } }),
      run: async (i: { to?: string }, c) => {
        adminsOnly(c.person)
        return caught(i.to)
      },
    })
    ctx.tool("do_not_send", {
      roles: ["Owner", "Admin"],
      does: "View",
      about: "The do-not-send list (owner and admins): addresses that bounced or complained.",
      run: async (_i, c) => {
        adminsOnly(c.person)
        return (await db().query("select address, why, at from do_not_send order by at desc limit 500")).map((r) => ({ address: r.address, why: r.why, at: new Date(r.at).toISOString() }))
      },
    })
    ctx.tool("send_again", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      activity: (i: any) => serverText("server.mail.tookOffTheDoNotSend", { address: i.address }),
      about: "Take an address off the do-not-send list (owner and admins), when its owner says it works again.",
      input: obj({ address: { type: "string" } }, ["address"]),
      run: async (i: { address: string }, c) => {
        adminsOnly(c.person)
        const r = await db().query("delete from do_not_send where lower(address) = lower($1) returning address", [i.address])
        return { removed: r.length > 0 }
      },
    })
    ctx.tool("events_secret", {
      roles: ["Owner", "Admin"],
      does: "Edit",
      asks: true,
      activity: () => serverText("server.mail.madeTheSigningSecretForMail"),
      about: "The signing secret the sending service signs bounces and complaints with (owner and admins): a link to the vault's page that shows it once. The service sends them to <address>/_mail/events, the Standard Webhooks way.",
      run: async (_i, c) => {
        adminsOnly(c.person)
        await small.make("hook:mail/events", "whsec")
        const link = await small.link?.({ name: "hook:mail/events", title: serverText("server.mail.mailEvents"), mark: business(), address: ctx.address() })
        return { address: `${ctx.address()}/_mail/events`, ...(link ? { link: link.link, endsAt: link.endsAt } : { note: "Without the vault the secret stays in this machine's data folder." }) }
      },
    })

    // Bounces and complaints: signed by the sending service (Standard Webhooks), then the address is never sent to again.
    ctx.route("/_mail/events", async (req, res) => {
      if (req.method !== "POST") return false
      // At most 64 KB, and the signature checked before the body is read as anything.
      const chunks: Buffer[] = []
      let size = 0
      for await (const c of req) {
        size += (c as Buffer).length
        if (size > 64 * 1024) return sendJson(res, 413, { ok: false, message: serverText("server.mail.atMostKb") })
        chunks.push(c as Buffer)
      }
      const body = Buffer.concat(chunks)
      const ok = await verify("standard", { mac: (data) => small.mac("hook:mail/events", data), standard: (data, h) => small.standard("hook:mail/events", data, h) }, req.headers, body)
      if (!ok.ok) return sendJson(res, 401, { ok: false, message: ok.why })
      let e: any
      try {
        e = JSON.parse(body.toString("utf8"))
      } catch {
        return sendJson(res, 400, { ok: false, message: serverText("server.mail.sendJson") })
      }
      const type = String(e?.type ?? "")
      const address = String(e?.email ?? e?.data?.email ?? e?.data?.to ?? "").trim()
      if ((type.includes("bounce") || type.includes("complain")) && address) await db().query("insert into do_not_send (address, why) values ($1, $2) on conflict (address) do update set why = excluded.why, at = now()", [address, type.includes("bounce") ? "bounced" : "complained"])
      return sendJson(res, 200, { ok: true })
    })

    // The mailbox page, in dev: what would have been sent, readable in the browser (as Rails' and Laravel's dev mail).
    ctx.route("/_singular/mailbox", async (req, res, url) => {
      if (req.method !== "GET") return false
      const people = ctx.need<{ who: (r: http.IncomingMessage) => Promise<Person | undefined> }>("people")
      const p = await people?.who(req)
      if (ctx.mode !== "dev" && !(p && isAdmin(p))) return false
      const rows = await caught(url.searchParams.get("to") ?? undefined)
      const entries = rows.map((r) => `<article><strong>${esc(r.subject)}</strong><br><small>${esc(serverText("server.mail.mailbox.recipient", { to: r.to, at: r.at }))}</small><pre>${esc(r.text)}</pre></article>`).join("")
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
      res.end(`<!doctype html><html lang="${esc(serverLang())}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(serverText("server.mail.mailbox.title", { business: business() }))}</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:44rem;margin:0 auto;padding:24px 16px;color-scheme:light dark}article{border:1px solid #8884;border-radius:12px;padding:12px 16px;margin:12px 0}pre{white-space:pre-wrap;font:inherit;margin:8px 0 0}small{opacity:.7}</style></head><body><h1>${esc(serverText("server.mail.mailbox.heading"))}</h1><p><small>${esc(serverText("server.mail.mailbox.description"))}</small></p>${entries || `<p>${esc(serverText("server.mail.mailbox.empty"))}</p>`}</body></html>`)
      return true
    })
  },
  async stop() {
    await stopMail?.()
    stopMail = undefined
  },
})

let stopMail: (() => Promise<void>) | undefined

