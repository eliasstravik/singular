// Settings, Members: groups, a named set of members ("Sales") to share a plugin with all at once. A new group and
// changing one are pages of their own (/settings/members/group[/<id>]); deleting one a ConfirmCard on its page. The
// same as tools.members.groups, group_make, group_add, group_remove, group_rename, group_place and group_delete. A
// group may be a place (a shop, an office): a table with "members": "place" shows a member only their places' rows.
import * as React from "react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { Input } from "@/components/ui/input"
import { ConfirmCard, PageFooter, SubPage } from "@/components/ui/page"
import { call, changed } from "@/lib/api"
import { format, useFormat, roleName } from "@/lib/format"
import { useTool } from "@/lib/hooks"
import { useNav } from "@/lib/router"
import { Problem } from "@/screen"
import { Block } from "./parts"

type Group = { id: string; name: string; place?: boolean; members: { id: string; name: string; role: string }[]; plugins: string[] }
type Row = { id: string; name: string; role: string }

const BACK_TO = "/settings/members"
const back = () => ({ to: BACK_TO, label: format().t("section.members") })

export function Groups({ admin }: { admin: boolean }) {
  const g = useTool<{ groups: Group[] }>("members.groups")
  const { go } = useNav()
  const f = useFormat()
  if (g.error || !g.data) return null
  return (
    <Block title={f.t("groups.title")} hint={f.t("groups.hint")}>
      {g.data.groups.length ? (
        <ul className="flex flex-col divide-y rounded-lg border">
          {g.data.groups.map((x) => (
            <li key={x.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-medium">{x.name}{x.place ? <span className="font-normal text-muted-foreground">{f.t("groups.aPlaceTag")}</span> : null}</p>
                <p className="text-sm text-muted-foreground">
                  {f.t("groups.summary", { members: x.members.length ? x.members.map((m) => m.name).join(", ") : f.t("groups.nobodyYet"), count: x.plugins.length })}
                </p>
              </div>
              {admin && (
                <Button size="sm" variant="outline" onClick={() => go(`/settings/members/group/${x.id}`)}>
                  {f.t("common.change")}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-base text-muted-foreground sm:text-sm">{f.t("groups.none")}</p>
      )}
      {admin && (
        <div>
          <Button size="sm" variant="outline" onClick={() => go("/settings/members/group")}>
            {f.t("groups.new")}
          </Button>
        </div>
      )}
    </Block>
  )
}

/** A new group, or one to change: its name and who is in it; deleting it below. */
export function GroupPage({ id, rows }: { id?: string; rows: Row[] }) {
  const g = useTool<{ groups: Group[] }>("members.groups")
  const f = useFormat()
  if (g.error) return <Problem title={g.error.message} />
  if (!g.data) return null
  const group = id ? g.data.groups.find((x) => x.id === id) : undefined
  if (id && !group) return <SubPage back={back()} title={f.t("groups.group")}><Problem title={f.t("groups.gone")} /></SubPage>
  return <GroupForm key={id ?? "new"} group={group} rows={rows} />
}

function GroupForm({ group, rows }: { group?: Group; rows: Row[] }) {
  const { go } = useNav()
  const f = useFormat()
  const [name, setName] = React.useState(group?.name ?? "")
  const [picked, setPicked] = React.useState<string[]>(group?.members.map((m) => m.id) ?? [])
  const [place, setPlace] = React.useState(group?.place ?? false)
  const [busy, setBusy] = React.useState(false)
  const toggle = (m: string, on: boolean) => setPicked((xs) => (on ? [...xs, m] : xs.filter((x) => x !== m)))
  const save = async () => {
    setBusy(true)
    try {
      if (!group) await call("members.group_make", { name, members: picked, place })
      else {
        if (place !== (group.place ?? false)) await call("members.group_place", { group: group.id, on: place })
        if (name.trim() !== group.name) await call("members.group_rename", { group: group.id, name })
        const was = new Set(group.members.map((m) => m.id))
        for (const m of picked) if (!was.has(m)) await call("members.group_add", { group: group.id, member: m })
        for (const m of was) if (!picked.includes(m)) await call("members.group_remove", { group: group.id, member: m })
      }
      toast.success(group ? f.t("groups.saved", { name: name.trim() }) : f.t("groups.made", { name: name.trim() }))
      changed()
      go(BACK_TO)
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <SubPage back={back()} title={group ? group.name : f.t("groups.new")} description={f.t("groups.shareHint")} className="mx-0">
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Field>
          <FieldLabel htmlFor="group-name">{f.t("groups.name")}</FieldLabel>
          <Input id="group-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={f.t("groups.namePlaceholder")} required autoComplete="off" className="max-sm:text-base" />
        </Field>
        <Field orientation="horizontal">
          <Switch id="group-place" checked={place} onCheckedChange={(v) => setPlace(v === true)} />
          <div className="flex flex-col gap-1">
            <FieldLabel htmlFor="group-place">{f.t("groups.place")}</FieldLabel>
            <FieldDescription>{f.t("groups.placeHint")}</FieldDescription>
          </div>
        </Field>
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-medium">{f.t("section.members")}</legend>
          {rows.map((m) => (
            <label key={m.id} className="flex items-center gap-2 text-sm">
              <Checkbox checked={picked.includes(m.id)} onCheckedChange={(v) => toggle(m.id, v === true)} />
              {m.name}
              <span className="text-muted-foreground">{roleName(f, m.role)}</span>
            </label>
          ))}
        </fieldset>
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK_TO)}>
            {f.t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy || !name.trim()}>
            {group ? f.t("common.save") : f.t("groups.make")}
          </Button>
        </PageFooter>
      </form>
      {group && (
        <ConfirmCard
          className="mt-8"
          title={f.t("groups.deleteTitle", { name: group.name })}
          description={f.t("groups.deleteHint", { name: group.name })}
          action={
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                try {
                  await call("members.group_delete", { group: group.id })
                  toast.success(f.t("groups.deleted", { name: group.name }))
                  changed()
                  go(BACK_TO)
                } catch (e: any) {
                  toast.error(e.message)
                }
              }}
            >
              {f.t("groups.delete")}
            </Button>
          }
        />
      )}
    </SubPage>
  )
}
