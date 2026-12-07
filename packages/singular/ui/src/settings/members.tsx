// Settings, Members: the people of this business, their roles, and inviting someone. You can only let in people
// below you: an admin manages members and guests; only the owner manages an admin. Inviting, changing an email,
// removing someone, handing over ownership and setting up work accounts are pages of their own under
// /settings/members/…: no pop-ups.
import * as React from "react"
import { Ellipsis } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ConfirmCard, PageFooter, SubPage } from "@/components/ui/page"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { useNav } from "@/lib/router"
import { Problem } from "@/screen"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { call, changed } from "@/lib/api"
import { format, useFormat, roleName } from "@/lib/format"
import { useTool } from "@/lib/hooks"
import { ago } from "@/lib/time"
import { Segmented } from "@/components/ui/tabs"
import { useFrame } from "@/frame/data"
import { Block, CopyRow, copy } from "./parts"
import { WorkAccounts, WorkSetUpPage } from "./work"
import { GroupPage, Groups } from "./groups"

type Row = { id: string; name: string; role: "Owner" | "Admin" | "Member" | "Guest"; lastSeen: string | null; email?: string; you?: boolean }
type List = { members: Row[]; invited?: { email: string; role: string; daysLeft: number }[] }
/** From Accounts, when it is here: the members whose logins are cut off. */
type Controls = { cut: { member: string }[] }

const BACK_TO = "/settings/members"
const back = () => ({ to: BACK_TO, label: format().t("section.members") })

export function Members() {
  const { frame } = useFrame()
  const l = useTool<List>("members.list")
  const { go } = useNav()
  const f = useFormat()
  const owner = frame.me.role === "Owner"
  const admin = owner || frame.me.role === "Admin"
  const controls = useTool<Controls>(admin ? "accounts.controls" : null)
  const cut = new Set((controls.data?.cut ?? []).map((c) => c.member))
  if (l.error) return <p className="text-base text-destructive sm:text-sm">{l.error.message}</p>
  const v = l.data
  if (!v) return null
  const rows: (Row & { invited?: number })[] = [...v.members, ...(v.invited ?? []).map((i) => ({ id: `invite:${i.email}`, name: i.email, email: i.email, role: i.role as Row["role"], lastSeen: null, invited: i.daysLeft }))]
  return (
    <>
      <Block title={f.t("section.members")} hint={f.t("members.hint")}>
        <div className="-mx-4 -my-2 overflow-x-auto whitespace-nowrap sm:-mx-6">
          <div className="inline-block min-w-full px-4 py-2 align-middle sm:px-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{f.t("members.name")}</TableHead>
                  <TableHead>{f.t("members.role")}</TableHead>
                  <TableHead className="text-right">{f.t("members.lastSeen")}</TableHead>
                  {admin && (
                    <TableHead>
                      <span className="sr-only">{f.t("members.actions")}</span>
                    </TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">
                      {r.name}
                      {r.you ? <span className="font-normal text-muted-foreground">{f.t("members.youTag")}</span> : null}
                      {cut.has(r.id) ? <span className="font-normal text-destructive">{f.t("members.cutTag")}</span> : null}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{roleName(f, r.role)}</TableCell>
                    <TableCell className="text-right text-muted-foreground">{r.invited !== undefined ? f.t("members.invitedLeft", { count: r.invited }) : r.you ? f.t("members.now") : r.lastSeen ? cap(ago(r.lastSeen)) : f.t("members.notYet")}</TableCell>
                    {admin && (
                      <TableCell className="w-10 text-right">
                        <RowMenu
                          row={r}
                          owner={owner}
                          cut={controls.data ? cut.has(r.id) : undefined}
                          onInviteLink={() => run("members.invite_link", { email: r.email }).then((x) => x && (x.mailed === "sent" ? toast.success(f.t("members.inviteMailedAgain", { email: r.email ?? "" })) : copy(x.link, f.t("members.inviteCopiedAgain"))))}
                          onWithdraw={() => run("members.withdraw", { email: r.email }, () => f.t("members.withdrawn"))}
                          onRole={(role) => run("members.set_role", { member: r.id, role }, (x) => f.t("members.roleSet", { name: r.name, role, note: x.note ? ` ${x.note}` : "" }))}
                          onReset={() => run("members.reset_link", { member: r.id }).then((x) => x && (x.mailed === "sent" ? toast.success(x.note) : copy(x.link, f.t("members.resetCopied"))))}
                          onSecond={() => run("members.reset_second_step", { member: r.id }, (x) => x.note)}
                          onAsk={(kind) => go(`/settings/members/${kind === "hand" ? "owner" : kind}${kind === "hand" ? "" : `/${encodeURIComponent(r.id)}`}`)}
                        />
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
        {admin && (
          <div>
            <Button size="sm" onClick={() => go("/settings/members/invite")}>
              {f.t("members.invite")}
            </Button>
          </div>
        )}
        {admin && <p className="max-w-[65ch] text-base text-pretty text-muted-foreground sm:text-sm">{owner ? f.t("members.footOwner") : f.t("members.footAdmin")}</p>}
      </Block>
      <Groups admin={admin} />
      {admin && <WorkAccounts />}
    </>
  )
}

/** Run a tool, say how it went, and read again. Undefined when it failed. */
async function run(tool: string, input: unknown, said?: (r: any) => string) {
  try {
    const r = await call(tool, input)
    if (said) toast.success(said(r))
    changed()
    return r ?? true
  } catch (e: any) {
    toast.error(e.message)
    return undefined
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function RowMenu(p: { row: Row & { invited?: number }; owner: boolean; cut?: boolean; onInviteLink: () => void; onWithdraw: () => void; onRole: (r: string) => void; onReset: () => void; onSecond: () => void; onAsk: (k: "email" | "remove" | "hand" | "cut") => void }) {
  const r = p.row
  const f = useFormat()
  // Nobody manages the owner from here but the owner, and only on their own row.
  if (r.role === "Owner" && !r.you) return null
  const trigger = <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={f.t("members.actionsFor", { name: r.name })} />}><Ellipsis /></DropdownMenuTrigger>
  if (r.role === "Admin" && !p.owner && r.invited === undefined)
    return (
      <DropdownMenu>
        {trigger}
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem disabled>{f.t("members.onlyOwner")}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  return (
    <DropdownMenu>
      {trigger}
      <DropdownMenuContent align="end" className="w-56">
        {r.invited !== undefined ? (
          <>
            <DropdownMenuItem onClick={p.onInviteLink}>{f.t("members.copyInvite")}</DropdownMenuItem>
            <DropdownMenuItem onClick={p.onWithdraw}>{f.t("members.withdraw")}</DropdownMenuItem>
          </>
        ) : r.role === "Owner" ? (
          <>
            <DropdownMenuItem onClick={() => p.onAsk("email")}>{f.t("members.changeEmail")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => p.onAsk("hand")}>{f.t("members.handOverTitle")}</DropdownMenuItem>
          </>
        ) : (
          <>
            {(["Admin", "Member", "Guest"] as const)
              .filter((x) => x !== r.role && (p.owner || x !== "Admin"))
              .map((x) => (
                <DropdownMenuItem key={x} onClick={() => p.onRole(x)}>
                  {f.t("members.make", { role: x })}
                </DropdownMenuItem>
              ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => p.onAsk("email")}>{f.t("members.changeEmail")}</DropdownMenuItem>
            <DropdownMenuItem onClick={p.onReset}>{f.t("members.copyReset")}</DropdownMenuItem>
            <DropdownMenuItem onClick={p.onSecond}>{f.t("members.resetSecond")}</DropdownMenuItem>
            {p.cut !== undefined && <DropdownMenuItem onClick={() => p.onAsk("cut")}>{p.cut ? f.t("members.uncut") : f.t("members.cut")}</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => p.onAsk("remove")}>
              {f.t("members.remove")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The pages of their own under Members: invite, email/<id>, remove/<id>, owner, work. */
export function MembersPage({ page, id }: { page: string; id?: string }) {
  const { frame } = useFrame()
  const l = useTool<List>(page === "work" ? null : "members.list")
  const f = useFormat()
  if (page === "work") return <WorkSetUpPage />
  const owner = frame.me.role === "Owner"
  if (frame.me.role !== "Owner" && frame.me.role !== "Admin") return <SubPage back={back()} title={f.t("section.members")}><Problem title={f.t("members.cantChange", { who: frame.ask })} /></SubPage>
  if (l.error) return <Problem title={l.error.message} />
  if (!l.data) return null
  if (page === "invite") return <InvitePage owner={owner} business={frame.business} />
  if (page === "owner") return <HandOverPage rows={l.data.members} />
  if (page === "group") return <GroupPage id={id} rows={l.data.members} />
  const row = l.data.members.find((r) => r.id === id)
  if (!row) return <SubPage back={back()} title={f.t("section.members")}><Problem title={f.t("members.gone")} /></SubPage>
  if (page === "email") return <EmailPage row={row} />
  if (page === "remove") return <RemoveMemberPage row={row} business={frame.business} />
  if (page === "cut") return <CutMemberPage row={row} />
  return <Problem title={f.t("members.noPage")} />
}

function InvitePage({ owner, business }: { owner: boolean; business: string }) {
  const { go } = useNav()
  const f = useFormat()
  const [email, setEmail] = React.useState("")
  const [role, setRole] = React.useState("Member")
  const [link, setLink] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [mailed, setMailed] = React.useState<string | undefined>()
  return (
    <SubPage back={back()} title={f.t("members.inviteTo", { business })} description={f.t("members.inviteHint")} className="mx-0">
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          try {
            const r = await call("members.invite", { email, role })
            setLink(r.link)
            setMailed(r.mailed)
            setError(null)
            changed()
          } catch (err: any) {
            setError(err.message)
          } finally {
            setBusy(false)
          }
        }}
      >
        <Field>
          <FieldLabel htmlFor="invite-email">{f.t("members.theirEmail")}</FieldLabel>
          <Input id="invite-email" name="invite-email" type="email" placeholder={f.t("members.emailPlaceholder")} value={email} onChange={(e) => setEmail(e.target.value)} disabled={!!link} required autoFocus className="max-sm:text-base" />
        </Field>
        <Field>
          <FieldLabel>{f.t("members.role")}</FieldLabel>
          <Segmented label={f.t("members.role")} value={role} onChange={setRole} options={(owner ? ["Admin", "Member", "Guest"] : ["Member", "Guest"]).map((x) => ({ value: x, label: x }))} />
          <FieldDescription>{f.t("members.guestHint")}</FieldDescription>
        </Field>
        {error && <p className="text-base text-destructive sm:text-sm">{error}</p>}
        {link && (
          <Field>
            <FieldLabel>{f.t("members.inviteLink")}</FieldLabel>
            <CopyRow value={link} label={f.t("members.inviteCopied")} />
            <FieldDescription>{mailed === "sent" ? f.t("members.mailedTo", { email }) : f.t("members.sendIt", { email })}</FieldDescription>
          </Field>
        )}
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK_TO)}>
            {link ? f.t("members.done") : f.t("common.cancel")}
          </Button>
          {!link && (
            <Button type="submit" disabled={busy}>
              {busy && <Spinner />}
              {f.t("members.makeLink")}
            </Button>
          )}
        </PageFooter>
      </form>
    </SubPage>
  )
}

function EmailPage({ row }: { row: Row }) {
  const { go } = useNav()
  const f = useFormat()
  const [email, setEmail] = React.useState(row.email ?? "")
  return (
    <SubPage back={back()} title={row.you ? f.t("members.changeYourEmail") : f.t("members.changeTheirEmail", { name: row.name })} description={row.you ? f.t("members.emailHintYou") : f.t("members.emailHintThem")} className="mx-0">
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault()
          if (await run("members.set_email", { member: row.id, email }, () => f.t("members.emailChanged"))) go(BACK_TO)
        }}
      >
        <Field>
          <FieldLabel htmlFor="member-email">{f.t("members.email")}</FieldLabel>
          <Input id="member-email" name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus className="max-sm:text-base" />
        </Field>
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK_TO)}>
            {f.t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!email.trim() || email === row.email}>
            {f.t("common.save")}
          </Button>
        </PageFooter>
      </form>
    </SubPage>
  )
}

function RemoveMemberPage({ row, business }: { row: Row; business: string }) {
  const { go } = useNav()
  const f = useFormat()
  const [busy, setBusy] = React.useState(false)
  return (
    <SubPage back={back()} title={f.t("members.removeName", { name: row.name })} description={row.email ? f.t("members.roleEmail", { role: roleName(f, row.role), email: row.email }) : roleName(f, row.role)} className="mx-0">
      <ConfirmCard
        title={f.t("members.removeTitle", { name: row.name, business })}
        description={f.t("members.removeHint")}
        action={
          <>
            <Button variant="outline" onClick={() => go(BACK_TO)}>
              {f.t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                const r = await run("members.remove", { member: row.id }, (x) => f.t("members.removed", { name: x.removed }))
                setBusy(false)
                if (r) go(BACK_TO)
              }}
            >
              {busy && <Spinner />}
              {f.t("members.removeName", { name: row.name })}
            </Button>
          </>
        }
      />
    </SubPage>
  )
}

/** Cut off a member's logins and agent passes at once, or turn their logins on again: a page with its ConfirmCard. */
function CutMemberPage({ row }: { row: Row }) {
  const { go } = useNav()
  const f = useFormat()
  const c = useTool<Controls>("accounts.controls")
  const [busy, setBusy] = React.useState(false)
  if (c.error) return <SubPage back={back()} title={f.t("page.members.cut")} className="mx-0"><Problem title={c.error.message} /></SubPage>
  if (!c.data) return null
  const cut = c.data.cut.some((x) => x.member === row.id)
  return (
    <SubPage back={back()} title={f.t("page.members.cut")} description={row.email ? f.t("members.roleEmail", { role: roleName(f, row.role), email: row.email }) : roleName(f, row.role)} className="mx-0">
      <ConfirmCard
        title={cut ? f.t("members.uncutTitle", { name: row.name }) : f.t("members.cutTitle", { name: row.name })}
        description={cut ? f.t("members.uncutHint") : f.t("members.cutHint", { name: row.name })}
        action={
          <>
            <Button variant="outline" onClick={() => go(BACK_TO)}>
              {f.t("common.cancel")}
            </Button>
            <Button
              variant={cut ? "default" : "destructive"}
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                const r = await run("accounts.cut", { member: row.id, off: !cut }, () => (cut ? f.t("members.uncutDone", { name: row.name }) : f.t("members.cutDone", { name: row.name })))
                setBusy(false)
                if (r) go(BACK_TO)
              }}
            >
              {busy && <Spinner />}
              {cut ? f.t("members.uncut") : f.t("members.cut")}
            </Button>
          </>
        }
      />
    </SubPage>
  )
}

function HandOverPage({ rows }: { rows: Row[] }) {
  const { go } = useNav()
  const can = rows.filter((r) => !r.you && r.role !== "Guest")
  const [to, setTo] = React.useState(can[0]?.id ?? "")
  const [busy, setBusy] = React.useState(false)
  const who = can.find((r) => r.id === to)
  const f = useFormat()
  return (
    <SubPage back={back()} title={f.t("members.handOverTitle")} description={f.t("members.handOverHint")} className="mx-0">
      {can.length === 0 ? (
        <Problem title={f.t("members.nobodyToHand")} text={f.t("members.inviteFirst")} />
      ) : (
        <ConfirmCard
          title={who ? f.t("members.makeOwner", { name: who.name }) : f.t("members.pickOwner")}
          description={f.t("members.handOverConfirm")}
          action={
            <>
              <Button variant="outline" onClick={() => go(BACK_TO)}>
                {f.t("common.cancel")}
              </Button>
              <Button
                variant="destructive"
                disabled={busy || !who}
                onClick={async () => {
                  setBusy(true)
                  const r = await run("members.hand_over", { member: to }, (x) => f.t("members.ownerNow", { name: x.owner }))
                  setBusy(false)
                  if (r) go(BACK_TO)
                }}
              >
                {busy && <Spinner />}
                {f.t("members.handOver")}
              </Button>
            </>
          }
        >
          <Field>
            <FieldLabel>{f.t("members.newOwner")}</FieldLabel>
            <Segmented label={f.t("members.newOwner")} value={to} onChange={setTo} options={can.map((r) => ({ value: r.id, label: r.name }))} />
          </Field>
        </ConfirmCard>
      )}
    </SubPage>
  )
}
