// The Plugins page: Installed (each with an on/off switch and a menu) and Browse (ready-made ones to add), with an
// Add plugin menu top right: browse, let your agent make one, or add one from a repo. A fresh install opens on Browse.
import * as React from "react"
import { Check, ChevronDown, Copy, ExternalLink, EyeOff, Eye, GitBranch, Info, LayoutGrid, MoreHorizontal, Plus, RefreshCw, Search, SlidersHorizontal, Sparkles, Trash2 } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ConfirmCard, PageFooter, PageHeader, SubPage } from "@/components/ui/page"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { call, CallError, changed } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { useFormat } from "@/lib/format"
import { Link, useNav } from "@/lib/router"
import { ago } from "@/lib/time"
import { handOver } from "@/lib/handover"
import { Problem } from "@/screen"
import { ViewTabs } from "@/components/ui/tabs"
import { sidebarPrefs, useFrame } from "@/frame/data"
import { PluginIcon } from "@/frame/sidebar"

type Row = { name: string; title: string; line: string; on: boolean; shared: boolean; state: string; maySwitch: boolean; mayRemove: boolean; maker?: string; from: string; icon?: string; category?: string }
type Listing = { business: string; rows: Row[]; count: number; fresh: boolean; mayAdd: boolean; mayBrowse: boolean }
type Listed = { repo: string; name: string; about: string; by: string; stars: number; added?: string }
type Browse = { list: Listed[]; at?: string; offline?: boolean; stale?: boolean; message?: string; topic: string }
type Look = { repo: string; from: string; commit: string; by: string; pack?: { title: string; about: string }; plugins: { name: string; title: string; about: string; parts: string; reaches: string; here?: string }[]; asks?: string }

const EXAMPLES = ["home.exampleInvoices", "home.exampleRooms", "home.exampleReceipts"]
const TEXT = "text-base text-pretty text-muted-foreground sm:text-sm"

function Tile({ name, icon, dashed }: { name: string; icon?: string; dashed?: boolean }) {
  return (
    <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg border [&_svg]:size-5", dashed ? "border-dashed text-muted-foreground" : "bg-muted/50")}>
      <PluginIcon item={{ title: name, icon }} className={icon ? undefined : "size-5 rounded-md text-xs"} />
    </span>
  )
}

function MakeYourOwn() {
  const { frame } = useFrame()
  const f = useFormat()
  const START = f.t("home.start")
  const [words, setWords] = React.useState(START)
  const empty = words.trim().length <= START.trim().length
  return (
    <div className="flex flex-col gap-3">
      <Textarea name="prompt" aria-label={f.t("home.askLabel")} value={words} onValueChange={(x: string) => setWords(x)} rows={2} className="font-mono text-[0.8125rem] max-sm:text-base" />
      <ul className="flex flex-wrap gap-2">
        {EXAMPLES.map((x) => (
          <li key={x}>
            <Button variant="outline" size="sm" className="h-auto min-h-7 py-1 text-left whitespace-normal" onClick={() => setWords(f.t("home.startWith", { start: START, example: f.t(x) }))}>
              {f.t(x)}
            </Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={empty} onClick={() => void handOver(words, frame.prefs.handover)}>
          <ExternalLink />
          {f.t("plugins.openAgent")}
        </Button>
        <Button
          variant="outline"
          disabled={empty}
          onClick={() => {
            void navigator.clipboard?.writeText(words)
            toast.success(f.t("home.copied"))
          }}
        >
          <Copy />
          {f.t("home.copy")}
        </Button>
      </div>
      <p className={TEXT}>{f.t("plugins.makeHint")}</p>
    </div>
  )
}

/** Adding one from a repo or from Browse: what it brings, then Add. A page of its own at /plugins?repo=…. */
function AddPage({ repo, back }: { repo: string; back: string }) {
  const { frame } = useFrame()
  const { go } = useNav()
  const f = useFormat()
  const look = useTool<Look>("plugins.look", { repo })
  const [busy, setBusy] = React.useState(false)
  const [failed, setFailed] = React.useState<{ message: string; lines: string[] } | null>(null)
  React.useEffect(() => setFailed(null), [repo])
  const l = look.data?.repo && repo.toLowerCase().startsWith(look.data.repo.toLowerCase()) ? look.data : undefined
  const title = l ? l.pack?.title || (l.plugins.length === 1 ? l.plugins[0]!.title : f.t("plugins.count", { count: l.plugins.length })) : repo
  const taken = l?.plugins.find((p) => p.here === "taken")
  const add = async () => {
    setBusy(true)
    try {
      const r: any = await call("plugins.add", { repo: l ? `${repo.split("@")[0]}@${l.commit}` : repo })
      if (r?.waitingForApproval) toast(r.message)
      else toast.success(r.message)
      changed()
      go("/plugins")
    } catch (e) {
      const err = e as CallError
      setFailed({ message: err.message, lines: ((err.detail as any)?.lines ?? []) as string[] })
    } finally {
      setBusy(false)
    }
  }
  return (
    <SubPage
      back={{ to: back, label: back.includes("browse") ? f.t("plugins.tabBrowse") : f.t("plugins.tabAdd") }}
      title={f.t("plugins.addTitle", { title })}
      description={l ? l.pack?.about || (l.plugins.length === 1 ? l.plugins[0]!.about : l.plugins.map((p) => p.title).join(", ")) : look.error ? undefined : f.t("plugins.reading")}
    >
      {look.error && <Problem title={f.t("plugins.couldNotRead")} text={look.error.message} />}
      {!l && !look.error && (
        <div className="flex justify-center py-6 text-muted-foreground">
          <Spinner />
        </div>
      )}
      {l && (
        <Card className="gap-4">
          <CardContent>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-base sm:text-sm">
              <dt className="text-muted-foreground">{f.t("plugins.madeBy")}</dt>
              <dd>{l.by}</dd>
              <dt className="text-muted-foreground">{f.t("plugins.brings")}</dt>
              <dd>{l.plugins.length === 1 ? l.plugins[0]!.parts : f.t("plugins.bringsMany", { count: l.plugins.length, list: l.plugins.map((p) => p.title).join(", ") })}</dd>
              <dt className="text-muted-foreground">{f.t("plugins.reaches")}</dt>
              <dd>{[...new Set(l.plugins.map((p) => p.reaches))].filter((r) => r !== "Nothing outside" || l.plugins.every((p) => p.reaches === r)).join("; ")}</dd>
              <dt className="text-muted-foreground">{f.t("plugins.from")}</dt>
              <dd className="min-w-0 break-words">
                {f.t("plugins.pinned", { from: l.from, commit: l.commit.slice(0, 7) })}
              </dd>
            </dl>
          </CardContent>
        </Card>
      )}
      {l && (
        <p className={TEXT}>
          {f.t("plugins.addNote", { business: frame.business, asks: l.asks ? "yes" : "no", pack: l.pack ? "yes" : "no" })}
        </p>
      )}
      {taken && <Problem title={f.t("plugins.taken", { business: frame.business, name: taken.name })} text={f.t("plugins.takenHint")} />}
      {failed && (
        <Problem
          title={failed.message}
          text={
            failed.lines
              .slice(0, 12)
              .join("\n")
              .trim() || undefined
          }
        />
      )}
      <PageFooter>
        <Button variant="outline" onClick={() => go(back)}>
          {f.t("common.cancel")}
        </Button>
        <Button disabled={!l || busy || !!taken} onClick={() => void add()}>
          {busy && <Spinner />}
          {l?.asks ? f.t("plugins.askAdmin") : f.t("plugins.add")}
        </Button>
      </PageFooter>
    </SubPage>
  )
}

/** The Add tab: the ways to add a plugin that are not Browse. Let your agent make one, or add one from a repo. */
function AddTab() {
  const { query, go } = useNav()
  const f = useFormat()
  const [v, setV] = React.useState("")
  const fromRepo = query.get("from") === "repo"
  const repoRef = React.useRef<HTMLInputElement>(null)
  React.useEffect(() => {
    if (!fromRepo) return
    repoRef.current?.scrollIntoView?.({ block: "center" })
    repoRef.current?.focus()
  }, [fromRepo])
  return (
    <div className="flex flex-col gap-6">
      <Card id="agent">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 [&_svg]:size-4">
            <Sparkles aria-hidden />
            {f.t("plugins.yourAgentMakes")}
          </CardTitle>
          <CardDescription>{f.t("plugins.yourAgentHint")}</CardDescription>
        </CardHeader>
        <CardContent>
          <MakeYourOwn />
        </CardContent>
      </Card>
      <Card id="repo">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 [&_svg]:size-4">
            <GitBranch aria-hidden />
            {f.t("sidebar.fromRepo")}
          </CardTitle>
          <CardDescription>{f.t("plugins.fromRepoHint")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              if (v.trim()) go(`/plugins?tab=add&repo=${encodeURIComponent(v.trim())}`)
            }}
          >
            <Field>
              <FieldLabel htmlFor="add-repo">{f.t("plugins.repo")}</FieldLabel>
              <Input id="add-repo" ref={repoRef} name="repo" value={v} onValueChange={(x: string) => setV(x)} placeholder={f.t("plugins.repoPlaceholder")} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
              <FieldDescription>{f.t("plugins.repoHint")}</FieldDescription>
            </Field>
            <div>
              <Button type="submit" variant="outline" disabled={!v.trim()}>
                {f.t("plugins.next")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}

function Browse() {
  const b = useTool<Browse>("plugins.browse")
  const { go } = useNav()
  const f = useFormat()
  const [find, setFind] = React.useState("")
  const [refreshing, setRefreshing] = React.useState(false)
  const again = async () => {
    setRefreshing(true)
    try {
      await call("plugins.browse", { refresh: true })
    } catch {}
    setRefreshing(false)
    b.reload()
  }
  const d = b.data
  const q = find.trim().toLowerCase()
  const list = (d?.list ?? []).filter((p) => !q || `${p.name} ${p.about} ${p.by}`.toLowerCase().includes(q))
  return (
    <div className="flex flex-col gap-4">
      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input type="search" aria-label={f.t("plugins.search")} placeholder={f.t("plugins.searchPlaceholder")} value={find} onValueChange={(x: string) => setFind(x)} className="pl-8" />
      </div>
      {b.error && <Problem title={b.error.message} />}
      {!d && !b.error && (
        <div className="flex justify-center py-6 text-muted-foreground">
          <Spinner />
        </div>
      )}
      {d?.offline && (
        <div className="flex flex-col items-start gap-2 rounded-xl border border-dashed p-4">
          <p className="text-sm font-medium">{f.t("plugins.offline")}</p>
          <p className={TEXT}>{f.t("plugins.offlineHint")}</p>
          <Button variant="outline" size="sm" disabled={refreshing} onClick={() => void again()}>
            {refreshing && <Spinner />}
            {f.t("plugins.tryAgain")}
          </Button>
        </div>
      )}
      {d?.stale && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-dashed px-3 py-2">
          <p className={cn(TEXT, "flex-1")}>{f.t("plugins.stale", { when: ago(d.at) })}</p>
          <Button variant="ghost" size="sm" disabled={refreshing} onClick={() => void again()}>
            <RefreshCw />
            {f.t("plugins.tryAgain")}
          </Button>
        </div>
      )}
      {d && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((p) => (
            <Card key={p.repo} className="gap-4 py-5">
              <div className="flex items-start gap-3 px-5">
                <Tile name={p.name} />
                <div className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate font-medium">{p.name}</span>
                  <span className="truncate text-xs text-muted-foreground">{f.t("plugins.by", { by: p.by })}</span>
                </div>
              </div>
              <p className="line-clamp-3 flex-1 px-5 text-sm text-muted-foreground">{p.about || f.t("plugins.noDescription")}</p>
              <div className="px-5">
                {p.added ? (
                  <span className="flex h-8 items-center gap-1.5 text-sm text-muted-foreground">
                    <Check className="size-4" />
                    {f.t("plugins.added")}
                  </span>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => go(`/plugins?tab=browse&repo=${encodeURIComponent(p.repo)}`)}>
                    <Plus />
                    {f.t("plugins.add")}
                  </Button>
                )}
              </div>
            </Card>
          ))}
          <Card className="gap-4 border-dashed py-5 shadow-none">
            <div className="flex items-start gap-3 px-5">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-dashed [&_svg]:size-5">
                <Sparkles />
              </span>
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="font-medium">{f.t("sidebar.agentMakes")}</span>
                <span className="text-xs text-muted-foreground">{f.t("plugins.describePlain")}</span>
              </div>
            </div>
            <p className="flex-1 px-5 text-sm text-muted-foreground">{f.t("plugins.nothingFits")}</p>
            <div className="flex flex-wrap gap-2 px-5">
              <Button size="sm" onClick={() => go("/plugins?tab=add")}>
                {f.t("plugins.describeIt")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => go("/plugins?tab=add&from=repo")}>
                {f.t("sidebar.fromRepo")}
              </Button>
            </div>
          </Card>
        </div>
      )}
      {d && !d.offline && list.length === 0 && <p className={TEXT}>{q ? f.t("plugins.noMatch") : f.t("plugins.noneTagged")}</p>}
    </div>
  )
}

function Installed({ data, reload }: { data: Listing; reload: () => void }) {
  const { frame } = useFrame()
  const { go } = useNav()
  const f = useFormat()
  const prefs = sidebarPrefs(frame)
  const flip = async (r: Row, on: boolean) => {
    try {
      const out: any = await call("plugins.switch", { plugin: r.name, on })
      toast.success(out.message)
      changed()
    } catch (e: any) {
      toast.error(e.message)
    }
    reload()
  }
  const sidebar = async (r: Row, show: boolean) => {
    try {
      await call("ui.sidebar", { ...prefs, hidden: show ? prefs.hidden.filter((h) => h !== r.name) : [...prefs.hidden, r.name] })
      changed()
      toast.success(show ? f.t("plugins.inSidebar", { title: r.title }) : f.t("plugins.underMore", { title: r.title }))
    } catch (e: any) {
      toast.error(e.message)
    }
  }
  if (!data.rows.length)
    return (
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LayoutGrid />
          </EmptyMedia>
          <EmptyTitle>{f.t("plugins.noPlugins")}</EmptyTitle>
          <EmptyDescription>{frame.me.role === "Guest" ? f.t("plugins.guestEmpty", { business: data.business }) : f.t("plugins.emptyHint")}</EmptyDescription>
        </EmptyHeader>
        {data.mayAdd && (
          <EmptyContent>
            <Button onClick={() => go("/plugins?tab=add")}>{f.t("frame.addPlugin")}</Button>
          </EmptyContent>
        )}
      </Empty>
    )
  return (
    <>
      <Card className="gap-0 divide-y py-0">
        {data.rows.map((p) => {
          const settings = frame.settings.find((s) => s.plugin === p.name)
          const hidden = prefs.hidden.includes(p.name)
          return (
            <div key={p.name} className="flex items-center gap-3 p-4">
              <Tile name={p.title} icon={p.icon} dashed={!p.shared} />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  {p.shared && p.on ? (
                    <Link to={`/${p.name}`} className="truncate font-medium underline-offset-4 hover:underline">
                      {p.title}
                    </Link>
                  ) : (
                    <span className="truncate font-medium">{p.title}</span>
                  )}
                  {!p.on && <Badge variant="secondary">{f.t("plugins.off")}</Badge>}
                  {p.state === "failed" && <Badge variant="destructive">{f.t("plugins.failed")}</Badge>}
                  {p.on && p.shared && hidden && <Badge variant="outline">{f.t("plugins.hidden")}</Badge>}
                </div>
                <p className={cn("line-clamp-2 text-sm text-muted-foreground", p.state === "failed" && "text-destructive")}>{p.line}</p>
              </div>
              {p.maySwitch && <Switch checked={p.on} onCheckedChange={(v: boolean) => void flip(p, v)} aria-label={f.t("plugins.switchLabel", { title: p.title })} />}
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={f.t("sidebar.itemMore", { title: p.title })} />}>
                  <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-48">
                  {settings && (
                    <DropdownMenuItem onClick={() => go(`/settings/${settings.id}`)}>
                      <SlidersHorizontal />
                      {f.t("frame.settings")}
                    </DropdownMenuItem>
                  )}
                  {p.shared && (
                    <DropdownMenuItem onClick={() => void sidebar(p, hidden)}>
                      {hidden ? <Eye /> : <EyeOff />}
                      {hidden ? f.t("plugins.showInSidebar") : f.t("plugins.hideFromSidebar")}
                    </DropdownMenuItem>
                  )}
                  {p.shared && (
                    <DropdownMenuItem onClick={() => go(`/${p.name}/details`)}>
                      <Info />
                      {f.t("frame.details")}
                    </DropdownMenuItem>
                  )}
                  {p.mayRemove && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onClick={() => go(`/${p.name}/details/remove`)}>
                        <Trash2 />
                        {f.t("plugins.removeMenu")}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )
        })}
      </Card>
    </>
  )
}

/** Remove a plugin: a page of its own at /<plugin>/details/remove, with what happens spelled out and a red button. */
export function RemovePage({ plugin }: { plugin: string }) {
  const { frame } = useFrame()
  const { go } = useNav()
  const f = useFormat()
  const l = useTool<Listing>("plugins.list")
  const [data, setData] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  if (l.error) return <Problem title={l.error.message} />
  if (!l.data) return null
  const row = l.data.rows.find((r) => r.name === plugin)
  const back = row?.shared ? { to: `/${plugin}/details`, label: f.t("frame.details") } : { to: "/plugins", label: f.t("frame.plugins") }
  if (!row || !row.mayRemove) return <SubPage back={back} title={f.t("plugins.removeAPlugin")}><Problem title={row ? f.t("plugins.cannotRemove", { title: row.title, ask: frame.ask }) : f.t("plugins.noSuch", { business: frame.business, name: plugin })} /></SubPage>
  return (
    <SubPage back={back} title={f.t("plugins.removeTitle", { title: row.title })} description={row.line}>
      <ConfirmCard
        title={f.t("plugins.removeConfirm", { title: row.title, business: frame.business })}
        description={f.t("plugins.removeHint", { business: frame.business })}
        action={
          <>
            <Button variant="outline" onClick={() => go(back.to)}>
              {f.t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  const r: any = await call("plugins.remove", { plugin: row.name, data })
                  toast.success(r.message)
                  changed()
                  go("/plugins")
                } catch (e: any) {
                  toast.error(e.message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              {busy && <Spinner />}
              {f.t("plugins.removeTitle", { title: row.title })}
            </Button>
          </>
        }
      >
        <label className="flex min-h-11 items-center gap-3 text-base sm:text-sm">
          <Checkbox name="data" checked={data} onCheckedChange={(v) => setData(v === true)} />
          {f.t("plugins.alsoData")}
        </label>
      </ConfirmCard>
    </SubPage>
  )
}

export function PluginsPage() {
  const { frame } = useFrame()
  const { query, go } = useNav()
  const f = useFormat()
  const l = useTool<Listing>("plugins.list")
  const asked = query.get("tab")
  const setTab = (t: string) => go(t === "installed" ? "/plugins" : `/plugins?tab=${t}`)
  const repo = query.get("repo")
  if (l.error) return <Problem title={l.error.message} />
  const d = l.data
  if (!d) return null
  const tab = (asked === "browse" && d.mayBrowse) || asked === "add" ? asked : "installed"
  const guest = !d.mayAdd
  if (repo && !guest) return <AddPage repo={repo} back={tab === "browse" ? "/plugins?tab=browse" : "/plugins?tab=add&from=repo"} />
  const shown = guest ? "installed" : tab
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={d.fresh && !guest ? f.t("plugins.firstTitle") : f.t("frame.plugins")}
        description={d.fresh && !guest ? f.t("plugins.firstHint", { business: frame.business }) : f.t("plugins.hint")}
        actions={!guest && (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button />}>
              <Plus />
              {f.t("frame.addPlugin")}
              <ChevronDown className="opacity-60" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {d.mayBrowse && <DropdownMenuItem onClick={() => setTab("browse")}>
                <LayoutGrid />
                <span className="grid">
                  <span>{f.t("command.browsePlugins")}</span>
                  <span className="text-xs text-muted-foreground">{f.t("plugins.browseHint")}</span>
                </span>
              </DropdownMenuItem>}
              <DropdownMenuItem onClick={() => setTab("add")}>
                <Sparkles />
                <span className="grid">
                  <span>{f.t("sidebar.agentMakes")}</span>
                  <span className="text-xs text-muted-foreground">{f.t("plugins.describePlain")}</span>
                </span>
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => go("/plugins?tab=add&from=repo")}>
                <GitBranch />
                <span className="grid">
                  <span>{f.t("sidebar.fromRepo")}</span>
                  <span className="text-xs text-muted-foreground">{f.t("plugins.oneOutside")}</span>
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      />
      {!guest && (
        <ViewTabs
          label={f.t("frame.plugins")}
          value={shown}
          onChange={setTab}
          options={[
            { value: "installed", label: f.t("plugins.tabInstalled"), count: d.count },
            ...(d.mayBrowse ? [{ value: "browse", label: f.t("plugins.tabBrowse") }] : []),
            { value: "add", label: f.t("plugins.tabAdd") },
          ]}
        />
      )}
      {shown === "browse" ? <Browse /> : shown === "add" ? <AddTab /> : <Installed data={d} reload={l.reload} />}
    </div>
  )
}
