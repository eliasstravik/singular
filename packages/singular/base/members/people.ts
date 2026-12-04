import { serverText } from "../../src/i18n.ts"
// Members: who belongs to this business, how they sign in, and who may use which plugin (Share).
// Everything here runs as the Members plugin, in its own corner of the database.
import { createHash, randomBytes } from "node:crypto"
import { type Db, type Person, type PluginInfo, Refusal, type Role } from "../../src/index.ts"
import type { Small } from "../../src/small.ts"
import type { MembersEngine } from "./auth.ts"
import { hashToken, newId, passwordProblem, token } from "./secrets.ts"

export const DAY = 24 * 60 * 60 * 1000
/** How long links and sessions last. Invitations: once, 7 days. Owner and reset links: once, 30 minutes. */
export const LIMITS = { invite: 7 * DAY, owner: 30 * 60 * 1000, reset: 30 * 60 * 1000, session: 30 * DAY, pending: 10 * 60 * 1000 }

/** In dev the person at the computer is this owner, without signing in. */
export const DEV_OWNER_ID = "owner"

export type Member = {
  id: string
  email: string
  name: string
  role: Role
  password: string | null
  second_secret: string | null
  second_on: boolean
  second_step: number
  made_at: string
  seen_at: string | null
}

export type General = "invited" | "business" | "link"
export const LADDER: General[] = ["invited", "business", "link"]
export const GENERAL_WORDS: Record<General, string> = { invited: "Only people invited", business: "Anyone at the business", link: "Anyone with the link" }

export type Share = { plugin: string; maker: string; general: General; approved_steps: string[] }

/** Roles that need the second step when they sign in with a password. */
export const needsSecond = (role: Role) => role === "Owner" || role === "Admin"

/** A member's name as others read it: the owner in dev is "You" to themselves, "the owner" to everyone else. */
export const nameOf = (m: Pick<Member, "id" | "name" | "email">) => (m.id === DEV_OWNER_ID ? "the owner" : m.name || m.email)

export const personOf = (m: Pick<Member, "id" | "name" | "email" | "role">): Person => ({ id: m.id, name: m.name || m.email, role: m.role })

const no = (message: string, detail?: unknown) => new Refusal("not_allowed", message, detail)

/** A member's code-app secret, by name in the vault. */
export const codeName = (member: string) => `code:${member}`

/** The code app's secret while it is being set up, to draw the code to scan. Never once a code matched. */
export async function setupSecret(small: Small, member: string) {
  return small.setup(codeName(member))
}

export class People {
  private removedFns: ((id: string) => Promise<void> | void)[] = []
  private ready?: Promise<void>

  private db: Db
  readonly mode: "dev" | "real"
  /** Code-app secrets: kept by the vault, which checks a code; never in the database. */
  private small: Small
  /** The business's name and the running plugins, read when needed. */
  private env: { title: () => string; plugins: () => PluginInfo[]; address: () => string; need: <T>(n: string) => T | undefined }

  /** The sign-in engine (base/members/auth.ts): passwords and sessions. Set right after this is made. */
  engine!: MembersEngine

  /** How many of a member's recovery codes the sign-in engine still holds (set once the engine is made). */
  codesLeft?: (member: string) => Promise<number>
  constructor(db: Db, mode: "dev" | "real", env: People["env"], small: Small) {
    this.small = small
    this.db = db
    this.mode = mode
    this.env = env
  }

  /** In dev, the owner exists from the start, with no password: the person at the computer. */
  async start() {
    this.ready ??= (async () => {
      if (this.mode === "dev") await this.db.query("insert into members (id, email, name, role) values ($1, $2, $3, 'Owner') on conflict (id) do nothing", [DEV_OWNER_ID, "you@localhost", "You"])
      // Code-app secrets an older version kept in the table move to the vault; one still being set up is made anew.
      for (const m of await this.db.query<Member>("select * from members where second_secret is not null and second_secret <> 'vault'")) {
        if (m.second_on) await this.small.set(codeName(m.id), m.second_secret!, "code")
        await this.db.query("update members set second_secret = $2 where id = $1", [m.id, m.second_on ? "vault" : null])
      }
    })()
    return this.ready
  }

  onRemoved(fn: (id: string) => Promise<void> | void) {
    this.removedFns.push(fn)
  }

  // ---------- who ----------

  async get(idOrEmail: string): Promise<Member | undefined> {
    await this.start()
    const v = String(idOrEmail ?? "").trim()
    return this.db.one<Member>("select * from members where id = $1 or lower(email) = lower($1)", [v])
  }

  async person(id: string): Promise<Person | undefined> {
    const m = await this.get(id)
    return m && personOf(m)
  }

  async owner(): Promise<Member | undefined> {
    await this.start()
    return this.db.one<Member>("select * from members where role = 'Owner' limit 1")
  }

  async admins(): Promise<Member[]> {
    await this.start()
    return this.db.query<Member>("select * from members where role in ('Owner', 'Admin') order by role desc, made_at")
  }

  private async target(given: unknown): Promise<Member> {
    const m = await this.get(String(given ?? ""))
    if (!m) throw new Refusal("bad_input", serverText("server.members.people.thereIsNoMemberSayTheir", { given }))
    return m
  }

  private async askAdmin(): Promise<string> {
    const a = await this.admins()
    const m = a.find((x) => x.role === "Admin") ?? a[0]
    return m ? nameOf(m) : "the owner"
  }

  private async onlyAdmins(actor: Person) {
    if (actor.role !== "Owner" && actor.role !== "Admin") throw no(`Only the owner and admins can do that. Ask ${await this.askAdmin()}.`)
  }

  // ---------- groups ----------

  private async group(given: unknown): Promise<{ id: string; name: string }> {
    const g = String(given ?? "").trim()
    const r = await this.db.one<{ id: string; name: string }>("select id, name from groups where id = $1 or lower(name) = lower($1)", [g])
    if (!r) throw new Refusal("bad_input", serverText("server.members.people.thereIsNoGroupMembersGroups", { given }))
    return r
  }

  /** The business's places (groups marked as places), for a station's place. */
  async allPlaces(): Promise<{ id: string; name: string }[]> {
    await this.start()
    return this.db.query<{ id: string; name: string }>("select id, name from groups where place order by lower(name)")
  }

  /** Every group, with its members and the plugins shared with it. Guests see none. */
  async groups(actor: Person) {
    await this.start()
    if (actor.role === "Guest") throw no("A guest does not see groups.")
    const gs = await this.db.query<{ id: string; name: string; place: boolean }>("select id, name, place from groups order by lower(name)")
    const out = []
    for (const g of gs) {
      const members = await this.db.query<Member>("select m.* from group_members gm join members m on m.id = gm.member where gm.group_id = $1 order by lower(coalesce(nullif(m.name, ''), m.email))", [g.id])
      const plugins = (await this.db.query<{ plugin: string }>("select plugin from share_groups where group_id = $1 order by added_at", [g.id])).map((x) => x.plugin)
      out.push({ id: g.id, name: g.name, place: g.place, members: members.map((m) => ({ id: m.id, name: nameOf(m), role: m.role })), plugins })
    }
    return { groups: out }
  }

  /** Mark a group as a place (a shop, an office), or not: tables with "members": "place" go by it. */
  async groupPlace(actor: Person, group: unknown, on: boolean) {
    await this.onlyAdmins(actor)
    const g = await this.group(group)
    await this.db.query("update groups set place = $2 where id = $1", [g.id, on])
    return (await this.groups(actor)).groups.find((x) => x.id === g.id)!
  }

  /** The places (groups marked as places) a member is in, by id. */
  async placesOf(member: string): Promise<string[]> {
    await this.start()
    return (await this.db.query<{ id: string }>("select g.id from group_members gm join groups g on g.id = gm.group_id where gm.member = $1 and g.place", [member])).map((r) => r.id)
  }

  async groupMake(actor: Person, name: unknown, who: unknown, place = false) {
    await this.onlyAdmins(actor)
    const n = String(name ?? "").trim()
    if (!n || n.length > 60) throw new Refusal("bad_input", serverText("server.members.people.aGroupSNameIsTo"))
    if (await this.db.one("select 1 from groups where lower(name) = lower($1)", [n])) throw new Refusal("bad_input", serverText("server.members.people.thereIsAGroupAlready", { n }))
    const id = "g_" + randomBytes(9).toString("base64url")
    const members = await Promise.all((Array.isArray(who) ? who : []).map((w) => this.target(w)))
    await this.db.tx(async (tx) => {
      await tx.query("insert into groups (id, name, place) values ($1, $2, $3)", [id, n, place === true])
      for (const member of members) await tx.query("insert into group_members (group_id, member) values ($1, $2) on conflict do nothing", [id, member.id])
    })
    return (await this.groups(actor)).groups.find((g) => g.id === id)!
  }

  async groupMember(actor: Person, group: unknown, who: unknown, on: boolean) {
    await this.onlyAdmins(actor)
    const g = await this.group(group)
    const m = await this.target(who)
    if (on) await this.db.query("insert into group_members (group_id, member) values ($1, $2) on conflict do nothing", [g.id, m.id])
    else await this.db.query("delete from group_members where group_id = $1 and member = $2", [g.id, m.id])
    return (await this.groups(actor)).groups.find((x) => x.id === g.id)!
  }

  async groupRename(actor: Person, group: unknown, name: unknown) {
    await this.onlyAdmins(actor)
    const g = await this.group(group)
    const n = String(name ?? "").trim()
    if (!n || n.length > 60) throw new Refusal("bad_input", serverText("server.members.people.aGroupSNameIsTo"))
    if (await this.db.one("select 1 from groups where lower(name) = lower($1) and id <> $2", [n, g.id])) throw new Refusal("bad_input", serverText("server.members.people.thereIsAGroupAlready", { n }))
    await this.db.query("update groups set name = $2 where id = $1", [g.id, n])
    return (await this.groups(actor)).groups.find((x) => x.id === g.id)!
  }

  async groupDelete(actor: Person, group: unknown) {
    await this.onlyAdmins(actor)
    const g = await this.group(group)
    await this.db.query("delete from groups where id = $1", [g.id])
    return { deleted: g.name, message: `The group ${g.name} is gone. Its members keep any plugin shared with them by name.` }
  }

  /** Share a plugin with a group, or stop: its maker and admins, like naming people. */
  async shareGroup(actor: Person, plugin: unknown, group: unknown, on: boolean) {
    const p = this.pluginInfo(plugin)
    const s = await this.share(p.name)
    await this.mayChangeShare(actor, p, s)
    const g = await this.group(group)
    if (on) await this.db.query("insert into share_groups (plugin, group_id) values ($1, $2) on conflict do nothing", [p.name, g.id])
    else await this.db.query("delete from share_groups where plugin = $1 and group_id = $2", [p.name, g.id])
    return this.shareView(actor, p.name)
  }

  // ---------- the members list ----------

  async list(actor: Person) {
    await this.start()
    if (actor.role === "Guest") throw no(`A guest sees only the plugins they are invited to. Ask ${await this.askAdmin()}.`)
    const full = actor.role === "Owner" || actor.role === "Admin"
    const rows = await this.db.query<Member>("select * from members order by case role when 'Owner' then 0 when 'Admin' then 1 when 'Member' then 2 else 3 end, made_at")
    const members = rows.map((m) => ({
      id: m.id,
      name: m.name || m.email,
      role: m.role,
      lastSeen: m.seen_at ? new Date(m.seen_at).toISOString() : null,
      ...(full ? { email: m.email, secondStep: needsSecond(m.role) ? (m.second_on ? "on" : "not set up yet") : "not needed" } : {}),
      ...(m.id === actor.id ? { you: true } : {}),
    }))
    if (!full) return { members }
    const invited = await this.db.query("select email, role, ends_at from links where kind = 'invite' and used_at is null and ends_at > now() order by made_at")
    return { members, invited: invited.map((i: any) => ({ email: i.email, role: i.role, endsAt: new Date(i.ends_at).toISOString(), daysLeft: Math.max(0, Math.ceil((+new Date(i.ends_at) - Date.now()) / DAY)) })) }
  }

  // ---------- links ----------

  private link(t: string) {
    return `${this.env.address()}/join/${t}`
  }

  private async makeLink(kind: "invite" | "owner" | "reset", fields: { email?: string; member?: string; role?: string; made_by?: string }) {
    const { token: t, hash } = token()
    const ends = new Date(Date.now() + LIMITS[kind])
    await this.db.query("insert into links (id, kind, email, member, role, made_by, ends_at) values ($1, $2, $3, $4, $5, $6, $7)", [hash, kind, fields.email ?? null, fields.member ?? null, fields.role ?? null, fields.made_by ?? null, ends])
    return { link: this.link(t), endsAt: ends.toISOString() }
  }

  /**
   * Mail a link through Mail, when it is here: "sent" when a sending service is set up, "caught" when it lands in the
   * mailbox (dev, or before one is). Without Mail the link is only shown, to send yourself.
   */
  private async mailLink(to: string, subject: string, text: string): Promise<"sent" | "caught" | undefined> {
    const mail = this.env.need<{ send: (to: string, m: { kind: "needed"; subject: string; text: string }) => Promise<{ queued: boolean }>; sending: () => Promise<"sent" | "caught"> }>("mail")
    if (!mail) return undefined
    const r = await mail.send(to, { kind: "needed", subject, text }).catch(() => ({ queued: false }))
    return r.queued ? mail.sending() : undefined
  }

  async invite(actor: Person, emailIn: unknown, roleIn: unknown) {
    await this.onlyAdmins(actor)
    const email = cleanEmail(emailIn)
    const role = (roleIn ?? "Member") as Role
    if (!["Admin", "Member", "Guest"].includes(role)) throw new Refusal("bad_input", serverText("server.members.people.inviteAsAdminMemberOrGuest"))
    if (role === "Admin" && actor.role !== "Owner") throw no("Only the owner invites or makes an admin. You can invite a Member or a Guest.")
    if (await this.get(email)) throw new Refusal("bad_input", serverText("server.members.people.isAMemberAlready", { email }))
    await this.db.query("delete from links where kind = 'invite' and lower(email) = lower($1)", [email])
    const l = await this.makeLink("invite", { email, role, made_by: actor.id })
    const title = this.env.title()
    const mailed = await this.mailLink(email, serverText("server.members.people.invitedYouTo", { name: actor.name, title }), serverText("server.members.people.invitedYouToAsOpenThis", { name: actor.name, title, value: role === "Admin" ? "an admin" : `a ${role.toLowerCase()}`, link: l.link }))
    const note = mailed === "sent" ? `Mailed to ${email}. It works once, for 7 days.` : mailed === "caught" ? "Caught in Mail's mailbox (not sent: no sending service yet). Send the link yourself. It works once, for 7 days." : "Send it yourself. It works once, for 7 days."
    return { ...l, email, role, ...(mailed ? { mailed } : {}), note }
  }

  /** A new link for an open invitation; the old one stops working. */
  async inviteLink(actor: Person, emailIn: unknown) {
    await this.onlyAdmins(actor)
    const email = cleanEmail(emailIn)
    const open = await this.db.one("select role from links where kind = 'invite' and lower(email) = lower($1) and used_at is null and ends_at > now()", [email])
    if (!open) throw new Refusal("bad_input", serverText("server.members.people.thereIsNoOpenInvitationFor", { email }))
    if (open.role === "Admin" && actor.role !== "Owner") throw no("Only the owner can change an admin.")
    return this.invite(actor, email, open.role)
  }

  async withdraw(actor: Person, emailIn: unknown) {
    await this.onlyAdmins(actor)
    const email = cleanEmail(emailIn)
    const open = await this.db.one("select role from links where kind = 'invite' and lower(email) = lower($1) and used_at is null", [email])
    if (!open) throw new Refusal("bad_input", serverText("server.members.people.thereIsNoOpenInvitationFor", { email }))
    if (open.role === "Admin" && actor.role !== "Owner") throw no("Only the owner can change an admin.")
    await this.db.query("delete from links where kind = 'invite' and lower(email) = lower($1)", [email])
    return { withdrawn: email }
  }

  async resetLink(actor: Person, who: unknown) {
    const t = await this.target(who)
    await this.mayManage2(actor, t)
    await this.db.query("delete from links where kind = 'reset' and member = $1", [t.id])
    const l = await this.makeLink("reset", { member: t.id, made_by: actor.id })
    const mailed = await this.mailLink(t.email, serverText("server.members.people.chooseANewPasswordFor", { title: this.env.title() }), serverText("server.members.people.madeYouALinkToChoose", { name: actor.name, title: this.env.title(), link: l.link }))
    return { ...l, for: t.name || t.email, ...(mailed ? { mailed } : {}), note: mailed === "sent" ? `Mailed to ${t.email}. It works once, for 30 minutes.` : "Reset link made. It works once, for 30 minutes." }
  }

  /** The owner link: the one way in for the owner when nobody else can let them in. Made on the machine only. */
  async ownerLink() {
    await this.start()
    const o = await this.owner()
    await this.db.query("delete from links where kind = 'owner'")
    return this.makeLink("owner", { member: o?.id, email: o?.email })
  }

  /** What a link is, without using it. */
  async readLink(t: string): Promise<(Record<string, any> & { kind: "invite" | "owner" | "reset" }) | undefined> {
    await this.start()
    if (typeof t !== "string" || t.length < 20 || t.length > 100) return undefined
    const l = await this.db.one("select * from links where id = $1 and used_at is null and ends_at > now()", [hashToken(t)])
    if (!l) return undefined
    const madeBy = l.made_by ? await this.get(l.made_by) : undefined
    const member = l.member ? await this.get(l.member) : undefined
    // The owner in dev is called "You": on someone else's invitation page that reads as "the owner".
    const by = madeBy?.id === DEV_OWNER_ID ? "the owner" : madeBy?.name || madeBy?.email
    return { ...l, madeBy: by, memberEmail: member?.email }
  }

  /** Use a link: join, become the owner, or set a new password. Returns the member, signed in next. */
  async useLink(t: string, form: { name?: string; email?: string; password?: string }): Promise<Member> {
    const l = await this.readLink(t)
    if (!l) throw new Refusal("bad_input", serverText("server.members.people.thisLinkNoLongerWorks"))
    let member: Member | undefined
    if (l.kind === "invite") {
      const name = String(form.name ?? "").trim().slice(0, 80)
      if (!name) throw new Refusal("bad_input", serverText("server.members.people.sayYourName"))
      const bad = passwordProblem(form.password, l.email)
      if (bad) throw new Refusal("bad_input", bad)
      if (await this.get(l.email)) throw new Refusal("bad_input", serverText("server.members.people.isAMemberAlreadySignIn", { email: l.email }))
      const id = newId("m")
      await this.db.query("insert into members (id, email, name, role) values ($1, lower($2), $3, $4)", [id, l.email, name, l.role])
      await this.engine.setPassword(id, form.password!)
      member = await this.get(id)
    } else if (l.kind === "owner") {
      const email = cleanEmail(form.email ?? l.memberEmail)
      const bad = passwordProblem(form.password, email)
      if (bad) throw new Refusal("bad_input", bad)
      const existing = await this.owner()
      const clash = await this.get(email)
      if (clash && clash.id !== existing?.id) throw new Refusal("bad_input", serverText("server.members.people.belongsToAnotherMember", { email }))
      // A new owner link also resets the second step: it is the way back in after losing the code app.
      if (existing) {
        await this.db.query("update members set email = $2, second_on = false, second_secret = null, second_step = 0 where id = $1", [existing.id, email])
        await this.db.query("delete from recovery_codes where member = $1", [existing.id])
        await this.db.query('delete from "twoFactor" where "userId" = $1', [existing.id])
        await this.small.remove(codeName(existing.id))
      }
      else await this.db.query("insert into members (id, email, name, role) values ($1, $2, $3, 'Owner')", [newId("m"), email, email.split("@")[0]])
      member = await this.get(email)
      await this.engine.setPassword(member!.id, form.password!)
      await this.engine.endAll(member!.id)
      // Plugins already in the repo when the real one started had no owner to be made by yet: they are the owner's.
      if (!existing) await this.db.query("update shares set maker = $1 where maker = $2", [member!.id, DEV_OWNER_ID])
    } else {
      const m = await this.get(l.member)
      if (!m) throw new Refusal("bad_input", serverText("server.members.people.thisLinkNoLongerWorks"))
      const bad = passwordProblem(form.password, m.email)
      if (bad) throw new Refusal("bad_input", bad)
      await this.engine.setPassword(m.id, form.password!)
      await this.engine.endAll(m.id)
      member = await this.get(m.id)
    }
    await this.db.query("update links set used_at = now() where id = $1", [hashToken(t)])
    return member!
  }

  // ---------- changing a member ----------

  /** You can only let in people below you: for an admin, only the owner; for the owner, nobody in the app. */
  private async mayManage2(actor: Person, t: Member) {
    if (t.role === "Owner") throw no(`Nobody changes the owner in the app. On the machine it runs on, the owner-link command prints a new one-time owner link.`)
    if (actor.role === "Owner") return
    if (actor.role === "Admin") {
      if (t.role === "Admin") throw no("Only the owner can change an admin.")
      return
    }
    throw no(`Only the owner and admins can do that. Ask ${await this.askAdmin()}.`)
  }

  async setRole(actor: Person, who: unknown, roleIn: unknown) {
    const t = await this.target(who)
    const role = roleIn as Role
    if (!["Admin", "Member", "Guest"].includes(role)) throw new Refusal("bad_input", serverText("server.members.people.makeThemAdminMemberOrGuest"))
    await this.mayManage2(actor, t)
    if (role === "Admin" && actor.role !== "Owner") throw no("Only the owner invites or makes an admin.")
    await this.db.query("update members set \"role\" = $2 where id = $1", [t.id, role])
    // Raised to admin: every browser they are signed in on signs in again, with the second step an admin needs.
    if (role === "Admin" && t.role !== "Admin") await this.engine.endAll(t.id)
    return { member: t.id, name: t.name, role, ...(needsSecond(role) && !t.second_on ? { note: "They set up the second step the next time they sign in." } : {}) }
  }

  async setEmail(actor: Person, who: unknown, emailIn: unknown) {
    const t = await this.target(who)
    const email = cleanEmail(emailIn)
    // The owner changes their own email from their own row.
    if (!(t.role === "Owner" && actor.id === t.id)) await this.mayManage2(actor, t)
    const clash = await this.get(email)
    if (clash && clash.id !== t.id) throw new Refusal("bad_input", serverText("server.members.people.belongsToAnotherMember", { email }))
    await this.db.query("update members set email = $2 where id = $1", [t.id, email])
    return { member: t.id, email }
  }

  async resetSecond(actor: Person, who: unknown) {
    const t = await this.target(who)
    await this.mayManage2(actor, t)
    await this.db.query("update members set second_on = false, second_secret = null, second_step = 0 where id = $1", [t.id])
    await this.db.query("delete from recovery_codes where member = $1", [t.id])
    await this.db.query('delete from "twoFactor" where "userId" = $1', [t.id])
    await this.small.remove(codeName(t.id))
    await this.engine.endAll(t.id)
    return { member: t.id, note: `${t.name || t.email} sets the second step up again the next time they sign in.` }
  }

  async remove(actor: Person, who: unknown) {
    const t = await this.target(who)
    await this.mayManage2(actor, t)
    const owner = await this.owner()
    const passed = await this.db.query<{ plugin: string }>("update shares set maker = $2 where maker = $1 returning plugin", [t.id, owner!.id])
    await this.db.query("delete from members where id = $1", [t.id])
    for (const fn of this.removedFns) await fn(t.id)
    return { removed: t.name || t.email, pluginsPassedToOwner: passed.map((p) => p.plugin), note: "Signed out everywhere; their agents' connections ended." }
  }

  async handOver(actor: Person, who: unknown) {
    if (actor.role !== "Owner") throw no("Only the owner hands over the role.")
    const t = await this.target(who)
    if (t.id === actor.id) throw new Refusal("bad_input", serverText("server.members.people.youAreTheOwnerAlready"))
    if (t.role === "Guest") throw new Refusal("bad_input", serverText("server.members.people.makeThemAMemberOrAdmin"))
    await this.db.tx(async (q) => {
      await q.query("update members set \"role\" = 'Admin' where id = $1", [actor.id])
      await q.query("update members set \"role\" = 'Owner' where id = $1", [t.id])
    })
    await this.engine.endAll(t.id)
    return { owner: t.name || t.email, you: "Admin" }
  }

  async rename(actor: Person, nameIn: unknown) {
    const name = String(nameIn ?? "").trim().slice(0, 80)
    if (!name) throw new Refusal("bad_input", serverText("server.members.people.sayAName"))
    await this.db.query("update members set name = $2 where id = $1", [actor.id, name])
    return { name }
  }

  async me(actor: Person) {
    const m = await this.target(actor.id)
    const sessions = await this.db.query(`select device, seen_at from (select device, "updatedAt" as seen_at from "session" where "userId" = $1 and stage = 'in' and "expiresAt" > now() union all select device, seen_at from sessions where member = $1 and stage = 'in' and ends_at > now()) s order by seen_at desc`, [m.id])
    const passkeys = await this.db.query('select name, "createdAt" from "passkey" where "userId" = $1 order by "createdAt"', [m.id])
    // The engine's codes, and any made before the move that are not used yet.
    const left = m.second_on ? ((await this.db.one<{ n: number }>("select count(*)::int as n from recovery_codes where member = $1 and used_at is null", [m.id]))?.n ?? 0) + ((await this.codesLeft?.(m.id)) ?? 0) : undefined
    const agents = (await this.env.need<{ connected: (id: string) => Promise<unknown[]> }>("connection")?.connected(m.id)) ?? []
    return {
      id: m.id,
      name: m.name || m.email,
      email: m.email,
      role: m.role,
      secondStep: needsSecond(m.role) ? (m.second_on ? "On, with a code app" : "Not set up yet") : "Not needed for your role",
      ...(left !== undefined ? { recoveryCodesLeft: left } : {}),
      passkeysHere: !/^https?:\/\/(\d+\.\d+\.\d+\.\d+|\[)/.test(this.env.address()),
      passkeys: passkeys.map((k: any) => ({ name: k.name || "A passkey", made: new Date(k.createdAt ?? Date.now()).toISOString() })),
      signedIn: sessions.map((s: any) => ({ device: s.device || "A browser", lastSeen: new Date(s.seen_at).toISOString() })),
      agents,
      agentAddress: `${this.env.address()}/agent`,
    }
  }

  async signOutEverywhere(actor: Person) {
    await this.engine.endAll(actor.id)
    for (const fn of this.removedFns) await fn(actor.id)
    return { note: "Signed out everywhere, agents included." }
  }

  // ---------- signing in ----------

  /** The code app's secret, made in the vault for someone about to set it up; the table only says it is there. */
  async prepareSecond(member: string) {
    const m = await this.get(member)
    if (!m || m.second_secret) return
    await this.small.make(codeName(m.id), "code")
    await this.db.query("update members set second_secret = 'vault' where id = $1", [m.id])
  }

  /**
   * The second step: a code from the code app (checked by the vault; each works once), or one of the recovery codes
   * made before they moved to the sign-in engine (the engine checks its own: `useRecoveryCode`).
   * The first code turns the step on. Says which it was, or undefined.
   */
  async secondStep(member: string, code: unknown): Promise<"code" | "recovery" | undefined> {
    const m = await this.get(member)
    if (!m?.second_secret) return undefined
    const given = String(code ?? "").trim()
    if (/^[\d\s]{6,8}$/.test(given)) {
      const step = await this.small.code(codeName(m.id), given, Number(m.second_step))
      if (step === undefined) return undefined
      await this.db.query("update members set second_on = true, second_step = $2, seen_at = now() where id = $1", [m.id, step])
      return "code"
    }
    if (!m.second_on) return undefined
    const used = await this.db.one("update recovery_codes set used_at = now() where member = $1 and hash = $2 and used_at is null returning hash", [m.id, recoveryHash(given)])
    if (!used) return undefined
    await this.db.query("update members set seen_at = now() where id = $1", [m.id])
    return "recovery"
  }

  /**
   * Signed in with a work account: a member with that email, or someone with an open invitation for it, who joins as
   * the role it names. No second step: that service does its own. Undefined when nobody here has that email.
   */
  async workMember(emailIn: string, name: string): Promise<Member | undefined> {
    await this.start()
    const email = emailIn.trim().toLowerCase()
    const m = await this.db.one<Member>("select * from members where lower(email) = $1", [email])
    if (m) return m
    const l = await this.db.one("select * from links where kind = 'invite' and lower(email) = $1 and used_at is null and ends_at > now() order by made_at desc limit 1", [email])
    if (!l) return undefined
    const id = newId("m")
    await this.db.query("insert into members (id, email, name, role) values ($1, $2, $3, $4)", [id, l.email, name.trim().slice(0, 80) || email.split("@")[0], l.role])
    await this.db.query("update links set used_at = now() where id = $1", [l.id])
    return this.get(id)
  }

  /** Sign-ins are refused by count elsewhere; this only cleans old rows. */
  async sweep() {
    await this.db.query(`delete from "session" where "expiresAt" < now()`)
    await this.db.query("delete from sessions where ends_at < now()")
    await this.db.query("delete from links where ends_at < now() - interval '1 day'")
  }

  // ---------- Share ----------

  /** Are a plugin's public pages open to anyone: General access is Anyone with the link, and Sharing outside is on? */
  async isPublic(plugin: string): Promise<boolean> {
    const p = this.env.plugins().find((x) => x.name === plugin)
    if (!p || p.from === "base" || p.state !== "running") return false
    return (await this.share(p.name)).general === "link" && (await this.sharingOutside())
  }

  async sharingOutside(): Promise<boolean> {
    const r = await this.db.one("select value from settings where key = 'sharing_outside'")
    return r ? r.value === true : true
  }

  async setSharingOutside(actor: Person, on: unknown) {
    if (actor.role !== "Owner") throw no("Only the owner can change this.")
    await this.db.query("insert into settings (key, value) values ('sharing_outside', $1::jsonb) on conflict (key) do update set value = excluded.value", [JSON.stringify(!!on)])
    return { sharingOutside: !!on, note: on ? "Plugins that were public are public again." : "Anyone with the link is greyed out in every Share popup, and every public page reads: This page is not available." }
  }

  private pluginInfo(name: unknown): PluginInfo {
    const p = this.env.plugins().find((x) => x.name === name)
    if (!p) throw new Refusal("bad_input", serverText("server.members.people.thereIsNoPlugin", { name }))
    if (p.from === "base") throw new Refusal("bad_input", serverText("server.members.people.isPartOfTheBaseEvery", { title: p.title }))
    return p
  }

  /** A plugin's Share. A plugin met for the first time is made by the owner and starts private. */
  async share(plugin: string): Promise<Share> {
    await this.start()
    let s = await this.db.one<Share>("select plugin, maker, general, approved_steps from shares where plugin = $1", [plugin])
    if (!s) {
      const o = await this.owner()
      await this.db.query("insert into shares (plugin, maker) values ($1, $2) on conflict (plugin) do nothing", [plugin, o?.id ?? DEV_OWNER_ID])
      s = (await this.db.one<Share>("select plugin, maker, general, approved_steps from shares where plugin = $1", [plugin]))!
    }
    return s
  }

  /** The people named in a plugin's Share, in the order they were added. */
  async named(plugin: string): Promise<Member[]> {
    return this.db.query<Member>("select m.* from share_people sp join members m on m.id = sp.member where sp.plugin = $1 order by sp.added_at", [plugin])
  }

  /** Set who made a plugin (the Plugins plugin does this when one is built or added). */
  async setMaker(plugin: string, member: string) {
    await this.share(plugin)
    await this.db.query("update shares set maker = $2 where plugin = $1", [plugin, member])
  }

  /** May this person use this plugin? Named people keep access whatever the ladder says; a guest only by name. */
  async mayUse(person: Person, plugin: PluginInfo | string): Promise<boolean> {
    const p = typeof plugin === "string" ? this.env.plugins().find((x) => x.name === plugin) : plugin
    if (!p) return false
    if (p.from === "base") return true
    const s = await this.share(p.name)
    if (s.maker === person.id) return true
    if (await this.db.one("select 1 from share_people where plugin = $1 and member = $2", [p.name, person.id])) return true
    // A group the plugin is shared with names each of its members.
    if (await this.db.one("select 1 from share_groups sg join group_members gm on gm.group_id = sg.group_id where sg.plugin = $1 and gm.member = $2", [p.name, person.id])) return true
    if (person.role === "Guest") return false
    return s.general === "business" || s.general === "link"
  }

  /** The refusal when they may not: who to ask. */
  async notShared(person: Person, p: PluginInfo): Promise<Refusal> {
    const s = await this.share(p.name)
    const maker = await this.get(s.maker)
    const who = maker ? nameOf(maker) : "an admin"
    return new Refusal("not_shared", serverText("server.members.people.isNotSharedWithYouAsk", { title: p.title, who, value: maker ? ", who made it" : "" }), { plugin: p.name, maker: maker ? { id: maker.id, name: who } : null })
  }

  private async mayChangeShare(actor: Person, p: PluginInfo, s: Share) {
    if (!(await this.mayUse(actor, p))) throw await this.notShared(actor, p)
    if (s.maker === actor.id || actor.role === "Owner" || actor.role === "Admin") return
    throw no("Only its maker and admins can change this.")
  }

  async shareView(actor: Person, plugin: unknown) {
    const p = this.pluginInfo(plugin)
    if (!(await this.mayUse(actor, p))) throw await this.notShared(actor, p)
    if (actor.role === "Guest") throw no("A guest does not see Share. Ask its maker.")
    const s = await this.share(p.name)
    const maker = await this.get(s.maker)
    const people = await this.db.query("select m.id, m.name, m.email, m.role from share_people sp join members m on m.id = sp.member where sp.plugin = $1 order by sp.added_at", [p.name])
    const outside = await this.sharingOutside()
    let canChange = true
    try {
      await this.mayChangeShare(actor, p, s)
    } catch {
      canChange = false
    }
    return {
      plugin: p.name,
      title: p.title,
      maker: maker ? { id: maker.id, name: maker.id === actor.id ? maker.name || maker.email : nameOf(maker) } : null,
      people: people.map((m: any) => ({ id: m.id, name: m.name || m.email, role: m.role })),
      groups: (await this.db.query<{ id: string; name: string; n: number }>("select g.id, g.name, (select count(*)::int from group_members gm where gm.group_id = g.id) as n from share_groups sg join groups g on g.id = sg.group_id where sg.plugin = $1 order by sg.added_at", [p.name])).map((g) => ({ id: g.id, name: g.name, members: g.n })),
      general: s.general,
      generalWords: GENERAL_WORDS[s.general],
      ladder: LADDER.map((g) => ({ step: g, words: GENERAL_WORDS[g], ...(g === "link" && !outside ? { greyed: "Sharing outside is switched off by the owner" } : {}) })),
      canChange,
      ...(canChange ? {} : { note: "Only its maker and admins can change this." }),
    }
  }

  async shareAdd(actor: Person, plugin: unknown, who: unknown) {
    const p = this.pluginInfo(plugin)
    const s = await this.share(p.name)
    await this.mayChangeShare(actor, p, s)
    const t = await this.target(who)
    if (t.id === s.maker) return this.shareView(actor, p.name)
    await this.db.query("insert into share_people (plugin, member) values ($1, $2) on conflict do nothing", [p.name, t.id])
    return this.shareView(actor, p.name)
  }

  async shareRemove(actor: Person, plugin: unknown, who: unknown) {
    const p = this.pluginInfo(plugin)
    const s = await this.share(p.name)
    await this.mayChangeShare(actor, p, s)
    const t = await this.target(who)
    if (t.id === s.maker) throw new Refusal("bad_input", serverText("server.members.people.theMakerAlwaysHasIt"))
    await this.db.query("delete from share_people where plugin = $1 and member = $2", [p.name, t.id])
    return this.shareView(actor, p.name)
  }

  /**
   * Move General access. A Member moving it up to Anyone at the business or Anyone with the link asks an admin, once
   * per step and plugin; owners and admins need no second person.
   */
  async shareGeneral(actor: Person, plugin: unknown, generalIn: unknown, approved?: { id: string; by: Person }) {
    const p = this.pluginInfo(plugin)
    const general = generalIn as General
    if (!LADDER.includes(general)) throw new Refusal("bad_input", serverText("server.members.people.generalAccessIsOneOf", { value: LADDER.map((g) => `"${g}" (${GENERAL_WORDS[g]})`).join(", ") }))
    const s = await this.share(p.name)
    await this.mayChangeShare(actor, p, s)
    if (general === "link" && !(await this.sharingOutside())) throw no("Sharing outside is switched off by the owner.")
    const up = LADDER.indexOf(general) > LADDER.indexOf(s.general)
    const asks = up && actor.role === "Member" && !s.approved_steps.includes(general)
    if (asks && !(approved && (approved.by.role === "Owner" || approved.by.role === "Admin"))) {
      const approvals = this.env.need<Approvals>("approvals")
      if (!approvals) throw no(`Moving it to ${GENERAL_WORDS[general]} needs an admin's yes, and nothing here can ask one. Ask ${await this.askAdmin()} to do it.`)
      const id = await approvals.ask({
        tool: "members.share_general",
        input: { plugin: p.name, general },
        person: actor,
        answeredBy: "admins",
        about: `${actor.name} asks to share ${p.title} with ${GENERAL_WORDS[general].toLowerCase()}`,
        title: general === "link" ? `Share ${p.title} with anyone with the link?` : `Share ${p.title} with anyone at ${this.env.title()}?`,
        kind: "Share",
      })
      return { waitingForApproval: true, id, message: `An admin says yes first: moving ${p.title} to ${GENERAL_WORDS[general]} is asked once. Ask ${await this.askAdmin()}.` }
    }
    const steps = asks || (approved && up) ? [...new Set([...s.approved_steps, general])] : s.approved_steps
    await this.db.query("update shares set general = $2, approved_steps = $3, changed_at = now() where plugin = $1", [p.name, general, steps])
    return this.shareView(actor, p.name)
  }
}

export type Approvals = {
  ask: (a: { tool: string; input: unknown; person: Person; answeredBy: "self" | "admins"; about: string; title?: string; kind?: string; via?: "person" | "agent" }) => Promise<string>
}

/** Recovery codes made before they moved to the sign-in engine: kept as hashes, checked until new ones are made. */
const recoveryHash = (c: string) => createHash("sha256").update(c.toUpperCase().replace(/[^A-Z0-9]/g, "")).digest("base64url")

function cleanEmail(e: unknown): string {
  const v = String(e ?? "").trim().toLowerCase()
  if (!/^[^\s@]+@[^\s@]+$/.test(v) || v.length > 254) throw new Refusal("bad_input", serverText("server.members.people.isNotAnEmailAddress", { v }))
  return v
}
