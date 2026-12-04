// The screens open in a person's chats and the tool calls waiting for them. The browser and the agent may be talking
// to different copies, so both sides use the same database.
import { randomBytes } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import type { Db } from "../../src/index.ts"

export type ScreenTool = { name: string; title?: string; description?: string; inputSchema?: any; tool?: string }
type Screen = { id: string; plugin?: string; title: string; tools: ScreenTool[] }
type Call = { call: string; name: string; arguments: unknown }
type Reply = { ok: true; value: unknown } | { ok: false; message: string }

export const SCREEN_LIMITS = { wait: 20_000, gone: 60_000, answer: 20_000, perPerson: 20, tools: 64 }
const absent = { calls: [], changed: false, known: false }
const str = (v: unknown) => typeof v === "string" ? v : undefined

export class Screens {
  private readonly db: () => Db
  private readonly limits: typeof SCREEN_LIMITS
  constructor(db: () => Db, limits = SCREEN_LIMITS) {
    this.db = db
    this.limits = limits
  }

  async opened(member: string, a: { id?: unknown; title?: unknown; plugin?: unknown; view?: unknown; tools?: unknown; closed?: unknown }) {
    const id = String(a.id ?? "").slice(0, 64)
    if (!/^[\w-]{8,64}$/.test(id)) throw new Error("A screen's id is 8 to 64 letters, digits, - or _.")
    const db = this.db()
    if (a.closed) {
      await db.query("delete from chat_screens where id = $1 and member = $2", [id, member])
      return { ok: true }
    }
    const tools = (Array.isArray(a.tools) ? a.tools : [])
      .filter((t: any) => t && typeof t.name === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(t.name))
      .slice(0, this.limits.tools)
      .map((t: any) => ({ name: t.name, title: str(t.title), description: str(t.description)?.slice(0, 2000), inputSchema: t.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : { type: "object", properties: {} }, tool: str(t.tool) }))
    await db.tx(async (tx) => {
      await tx.query("insert into chat_screen_changes (member) values ($1) on conflict do nothing", [member])
      const scope = await tx.one<{ revision: number }>("select revision from chat_screen_changes where member = $1 for update", [member])
      const screen = await tx.one(
        `insert into chat_screens (id, member, title, tools, saw, plugin) values ($1, $2, $3, $4::jsonb, $5, $6)
         on conflict (id) do update set title = excluded.title, plugin = excluded.plugin, tools = excluded.tools, seen = now()
         where chat_screens.member = excluded.member returning id`,
        [id, member, str(a.title)?.slice(0, 120) ?? "A screen", JSON.stringify(tools), scope!.revision, str(a.plugin) ?? null],
      )
      if (!screen) throw new Error("That screen is someone else's.")
      await tx.query("delete from chat_screens where id in (select id from chat_screens where member = $1 order by seen desc, id desc offset $2)", [member, this.limits.perPerson])
    })
    await db.query("delete from chat_screens where seen < now() - $1 * interval '1 millisecond'", [this.limits.gone])
    return { ok: true }
  }

  async next(member: string, a: { id?: unknown; replies?: unknown; wait?: unknown }): Promise<{ calls: Call[]; changed: boolean; known: boolean }> {
    const id = String(a.id ?? "")
    const db = this.db()
    const seen = await db.one("update chat_screens set seen = now() where member = $1 and id = $2 and seen >= now() - $3 * interval '1 millisecond' returning id", [member, id, this.limits.gone])
    if (!seen) return absent
    for (const r of (Array.isArray(a.replies) ? a.replies : []).slice(0, 64)) {
      const reply: Reply = r?.ok === false ? { ok: false, message: String(r.message ?? "The screen said no.") } : { ok: true, value: r?.value ?? null }
      await db.query("update chat_screen_calls set reply = $3::jsonb where screen = $1 and call = $2 and sent and reply is null and expires > now()", [id, String(r?.call ?? ""), JSON.stringify(reply)])
    }
    const wait = Math.max(0, Math.min(Number(a.wait ?? this.limits.wait) || 0, this.limits.wait))
    const until = Date.now() + wait
    while (true) {
      const result = await db.tx(async (tx) => {
        const screen = await tx.one<{ saw: number; revision: number }>(
          "select s.saw, c.revision from chat_screens s join chat_screen_changes c using (member) where s.id = $1 and s.member = $2 for update of s",
          [id, member],
        )
        if (!screen) return absent
        const changed = screen.saw !== screen.revision
        if (changed) await tx.query("update chat_screens set saw = $2 where id = $1", [id, screen.revision])
        const calls = await tx.query<Call>("update chat_screen_calls set sent = true where screen = $1 and not sent and expires > now() returning call, name, arguments", [id])
        return { calls, changed, known: true }
      })
      const left = until - Date.now()
      if (!result.known || result.calls.length || result.changed || left <= 0) return result
      await sleep(Math.min(left, 500))
    }
  }

  async changed(member: string) {
    await this.db().query("insert into chat_screen_changes (member, revision) values ($1, 1) on conflict (member) do update set revision = chat_screen_changes.revision + 1", [member])
  }

  list(member: string) {
    return this.db().query<Screen>("select id, title, plugin, tools from chat_screens where member = $1 and seen >= now() - $2 * interval '1 millisecond' order by seen desc", [member, this.limits.gone])
  }

  async call(member: string, name: string, args: unknown, screenId?: string): Promise<unknown> {
    const open = await this.list(member)
    const screen = open.find((x) => (!screenId || x.id === screenId) && x.tools.some((t) => t.name === name))
    if (!screen) {
      const offered = [...new Set(open.flatMap((x) => x.tools.map((t) => t.name)))]
      throw Object.assign(new Error(open.length ? `No open screen offers "${name}". The open ones offer: ${offered.join(", ") || "nothing"}.` : "No screen is open in a chat now: show one first, then search for its tools."), { code: "no_such_tool" })
    }
    const call = randomBytes(9).toString("base64url")
    const db = this.db()
    await db.query("delete from chat_screen_calls where expires <= now()")
    await db.query(
      "insert into chat_screen_calls (call, screen, name, arguments, expires) select $1, id, $3, $4::jsonb, now() + $5 * interval '1 millisecond' from chat_screens where id = $2 and member = $6 for key share",
      [call, screen.id, name, JSON.stringify(args ?? {}), this.limits.answer, member],
    )
    const until = Date.now() + this.limits.answer
    try {
      while (true) {
        const row = await db.one<{ reply: Reply | null }>("select reply from chat_screen_calls where call = $1", [call])
        const reply = row?.reply
        if (reply) {
          if (reply.ok) return reply.value
          throw Object.assign(new Error(reply.message), { code: "failed" })
        }
        const left = until - Date.now()
        if (!row || left <= 0) break
        await sleep(Math.min(left, 200))
      }
      throw Object.assign(new Error(`${screen.title} did not answer in ${Math.round(this.limits.answer / 1000)} seconds: it may be closed, or out of sight. Show it again.`), { code: "failed" })
    } finally {
      await db.query("delete from chat_screen_calls where call = $1", [call])
    }
  }
}
