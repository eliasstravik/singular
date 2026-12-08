// Settings, You: your agents. Each agent app signed in (its link, what it reaches, its last use, End) and the agent
// links made ahead of time (Copy, Revoke); a new link on its own page. The same as tools.agent.connections, make_link
// and revoke, which an agent uses first.
import * as React from "react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ConfirmCard, PageFooter, SubPage } from "@/components/ui/page"
import { call, changed } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { useNav } from "@/lib/router"
import { ago } from "@/lib/time"
import { format, useFormat } from "@/lib/format"
import { Problem } from "@/screen"
import { Block, CopyRow } from "./parts"
import { type Choice, type Limits, LimitsPicker, limitsOf, picksOf, type Picks } from "./limits"

type Connections = {
  connected: { id: string; app: string; lastUsed: string; link: string; reaches: string }[]
  links: { id: string; name: string; address: string; reaches: string; madeBy: string; mine?: boolean; limits?: Limits; endsAt?: string }[]
}

const BACK = { to: "/settings/you", get label() { return format().t("section.you") } }

async function runTool(tool: string, input: unknown, said: string) {
  try {
    const r = await call(tool, input)
    toast.success(said)
    changed()
    return r ?? true
  } catch (e: any) {
    toast.error(e.message)
    return undefined
  }
}

/** The block on You: the agents signed in as you, and the links made ahead. */
export function YourAgents({ guest }: { guest: boolean }) {
  const f = useFormat()
  const c = useTool<Connections>("agent.connections")
  const { go } = useNav()
  if (c.error) return null
  const v = c.data
  if (!v) return null
  return (
    <>
      <Block title={f.t("agents.signedIn")} hint={f.t("agents.signedInHint")}>
        {v.connected.length ? (
          <ul className="flex flex-col divide-y rounded-lg border">
            {v.connected.map((a) => (
              <li key={a.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{a.app}</p>
                  <p className="text-sm text-muted-foreground">
                    {a.link} · {a.reaches} · {ago(a.lastUsed)}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => go(`/settings/you/end/${a.id}`)}>
                  {f.t("agents.end")}
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-base text-muted-foreground sm:text-sm">{f.t("agents.none")}</p>
        )}
      </Block>
      {!guest && (
        <Block title={f.t("agents.links")} hint={f.t("agents.linksHint")}>
          {v.links.length > 0 && (
            <ul className="flex flex-col gap-3">
              {v.links.map((l) => (
                <li key={l.id} className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{l.name}</p>
                      <p className="text-sm text-muted-foreground">
                        {l.endsAt ? f.t("agents.linkMetaEnds", { reaches: l.reaches, madeBy: l.madeBy, date: new Date(l.endsAt).toLocaleDateString() }) : f.t("agents.linkMeta", { reaches: l.reaches, madeBy: l.madeBy })}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {l.mine && (
                        <Button size="sm" variant="outline" onClick={() => go(`/settings/you/limits/${l.id}`)}>
                          {f.t("agents.limits")}
                        </Button>
                      )}
                      <Button size="sm" variant="outline" onClick={() => go(`/settings/you/revoke/${l.id}`)}>
                        {f.t("agents.revoke")}
                      </Button>
                    </div>
                  </div>
                  <CopyRow value={l.address} label={f.t("agents.addressCopied")} />
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => go("/settings/you/link")}>
              {f.t("agents.newLink")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => go("/settings/you/pass")}>
              {f.t("agents.newPass")}
            </Button>
          </div>
        </Block>
      )}
    </>
  )
}

/** The pages of their own under You: a new link, ending one sign-in, revoking a link. */
export function YouPage({ page, id }: { page: string; id?: string }) {
  if (page === "link") return <NewLinkPage />
  if (page === "pass") return <NewPassPage />
  if (page === "end" && id) return <EndPage id={id} />
  if (page === "revoke" && id) return <RevokePage id={id} />
  if (page === "limits" && id) return <LimitsPage id={id} />
  return <Problem title={format().t("agents.noSuchPage")} />
}

function NewLinkPage() {
  const f = useFormat()
  const { go } = useNav()
  const [name, setName] = React.useState("")
  const choices = useTool<{ choices: Choice[] }>("agent.pass_choices").data?.choices ?? []
  const [picks, setPicks] = React.useState<Picks>(picksOf(null))
  return (
    <SubPage back={BACK} title={f.t("agents.newLink")} description={f.t("agents.newLinkHint")} className="mx-0">
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault()
          const limits = limitsOf(picks, choices)
          const r = await runTool("agent.make_link", { name, ...(limits ? { limits } : {}) }, f.t("agents.linkMade", { name: name.trim() }))
          if (r) go(BACK.to)
        }}
      >
        <Field>
          <FieldLabel htmlFor="link-name">{f.t("agents.name")}</FieldLabel>
          <Input id="link-name" name="name" value={name} onChange={(e) => setName(e.target.value)} placeholder={f.t("agents.namePlaceholder")} required autoComplete="off" className="max-sm:text-base" />
        </Field>
        <LimitsPicker id="link-limits" choices={choices} value={picks} onChange={setPicks} />
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
            {f.t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!name.trim()}>
            {f.t("agents.makeLink")}
          </Button>
        </PageFooter>
      </form>
    </SubPage>
  )
}

type Pass = { key: string; endsAt: string; integration: string; mcp: string; exe: string; claude: string; mcpJson: unknown }

/** A pass for one exe.dev VM: a link and a key named after it, and the commands that keep the key in exe.dev. */
function NewPassPage() {
  const f = useFormat()
  const { go } = useNav()
  const [vm, setVm] = React.useState("")
  const [pass, setPass] = React.useState<Pass>()
  const choices = useTool<{ choices: Choice[] }>("agent.pass_choices").data?.choices ?? []
  const [picks, setPicks] = React.useState<Picks>(picksOf(null))
  if (pass)
    return (
      <SubPage back={BACK} title={f.t("agents.passMade", { vm })} description={f.t("agents.passShownOnce", { date: new Date(pass.endsAt).toLocaleDateString() })} className="mx-0">
        <div className="flex min-w-0 flex-col gap-6">
          <Field>
            <FieldLabel>{f.t("agents.passStepExe")}</FieldLabel>
            <CopyRow value={pass.exe} label={f.t("agents.commandCopied")} />
          </Field>
          <Field>
            <FieldLabel>{f.t("agents.passStepVm")}</FieldLabel>
            <CopyRow value={pass.claude} label={f.t("agents.commandCopied")} />
            <CopyRow value={JSON.stringify(pass.mcpJson)} label={f.t("agents.commandCopied")} />
          </Field>
          <PageFooter>
            <Button onClick={() => go(BACK.to)}>{f.t("agents.done")}</Button>
          </PageFooter>
        </div>
      </SubPage>
    )
  return (
    <SubPage back={BACK} title={f.t("agents.newPass")} description={f.t("agents.newPassHint")} className="mx-0">
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault()
          const limits = limitsOf(picks, choices)
          const r = await runTool("agent.make_pass", { vm: vm.trim(), ...(limits ? { limits } : {}) }, f.t("agents.passMade", { vm: vm.trim() }))
          if (r && typeof r === "object") setPass(r as Pass)
        }}
      >
        <Field>
          <FieldLabel htmlFor="pass-vm">{f.t("agents.vmName")}</FieldLabel>
          <Input id="pass-vm" name="vm" value={vm} onChange={(e) => setVm(e.target.value)} placeholder={f.t("agents.vmPlaceholder")} required autoComplete="off" spellCheck={false} className="max-sm:text-base" />
        </Field>
        <LimitsPicker id="pass-limits" choices={choices} value={picks} onChange={setPicks} />
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
            {f.t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!vm.trim()}>
            {f.t("agents.makePass")}
          </Button>
        </PageFooter>
      </form>
    </SubPage>
  )
}

function EndPage({ id }: { id: string }) {
  const f = useFormat()
  const c = useTool<Connections>("agent.connections")
  const { go } = useNav()
  const a = c.data?.connected.find((x) => x.id === id)
  if (c.error) return <Problem title={c.error.message} />
  if (!c.data) return null
  if (!a) return <SubPage back={BACK} title={f.t("agents.endTitle")} className="mx-0"><Problem title={f.t("agents.endGone")} /></SubPage>
  return (
    <SubPage back={BACK} title={f.t("agents.endTitle")} className="mx-0">
      <ConfirmCard
        title={f.t("agents.endConfirm", { app: a.app })}
        description={f.t("agents.endConfirmHint")}
        action={
          <>
            <Button variant="outline" onClick={() => go(BACK.to)}>
              {f.t("common.cancel")}
            </Button>
            <Button variant="destructive" onClick={async () => (await runTool("agent.revoke", { connection: id }, f.t("agents.signedOut", { app: a.app }))) && go(BACK.to)}>
              {f.t("agents.end")}
            </Button>
          </>
        }
      />
    </SubPage>
  )
}

function RevokePage({ id }: { id: string }) {
  const f = useFormat()
  const c = useTool<Connections>("agent.connections")
  const { go } = useNav()
  const l = c.data?.links.find((x) => x.id === id)
  if (c.error) return <Problem title={c.error.message} />
  if (!c.data) return null
  if (!l) return <SubPage back={BACK} title={f.t("agents.revokeTitle")} className="mx-0"><Problem title={f.t("agents.revokeGone")} /></SubPage>
  return (
    <SubPage back={BACK} title={f.t("agents.revokeTitle")} className="mx-0">
      <ConfirmCard
        title={f.t("agents.revokeConfirm", { name: l.name })}
        description={f.t("agents.revokeConfirmHint")}
        action={
          <>
            <Button variant="outline" onClick={() => go(BACK.to)}>
              {f.t("common.cancel")}
            </Button>
            <Button variant="destructive" onClick={async () => (await runTool("agent.revoke", { link: id }, f.t("agents.revoked", { name: l.name }))) && go(BACK.to)}>
              {f.t("agents.revoke")}
            </Button>
          </>
        }
      />
    </SubPage>
  )
}

/** A pass's limits, changed on the same pass: every agent and key through it holds to them at once. */
function LimitsPage({ id }: { id: string }) {
  const f = useFormat()
  const { go } = useNav()
  const c = useTool<{ choices: Choice[]; link: { id: string; name: string; limits: Limits | null } }>("agent.pass_choices", { link: id })
  const [picks, setPicks] = React.useState<Picks>()
  if (c.error) return <SubPage back={BACK} title={f.t("page.you.limits")} className="mx-0"><Problem title={f.t("agents.limitsGone")} /></SubPage>
  if (!c.data) return null
  const { choices, link } = c.data
  const value = picks ?? picksOf(link.limits)
  return (
    <SubPage back={BACK} title={f.t("agents.limitsTitle", { name: link.name })} description={f.t("agents.limitsHint")} className="mx-0">
      <form
        className="flex min-w-0 flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault()
          const r = await runTool("agent.limit_pass", { link: id, limits: limitsOf(value, choices) }, f.t("agents.limitsSaved", { name: link.name }))
          if (r) go(BACK.to)
        }}
      >
        <LimitsPicker id="edit-limits" choices={choices} value={value} onChange={setPicks} />
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go(BACK.to)}>
            {f.t("common.cancel")}
          </Button>
          <Button type="submit">{f.t("agents.save")}</Button>
        </PageFooter>
      </form>
    </SubPage>
  )
}
