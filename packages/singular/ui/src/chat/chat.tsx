// Singular inside a chat app: one screen at a time, each with Expand; expanded (full screen, or a side panel beside the
// chat), the whole Singular with its own navigation: on a deployed Singular, its own site in a frame where the chat
// app allows it, else drawn here. And the approval card: who asks, what it does, what exactly, then yes or no. The
// screen on show offers its tools to the chat's agent (app tools, lib/app-tools.ts).
import * as React from "react"
import { Check, ExternalLink, Maximize2, Minimize2, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { answer, call, changed, onAsk, onChange, setChatKeys, type Ask } from "@/lib/api"
import * as bridge from "@/lib/bridge"
import * as appTools from "@/lib/app-tools"
import { inputFor, screenTools } from "@/lib/screen-tools"
import { Router, useNav } from "@/lib/router"
import { Screen } from "@/screen"
import { FrameData, setHostTheme, useFrame } from "@/frame/data"
import { Shell, where } from "@/frame/frame"
import { ApprovalsPage } from "@/approvals/page"
import { PluginsPage } from "@/plugins/plugins"
import { You } from "@/settings/you"
import { Members } from "@/settings/members"
import { Accounts } from "@/settings/accounts"
import { System } from "@/settings/system"
import { Activity } from "@/settings/activity"
import { ExpandCtx } from "@/frame/plugin"
import { answeredLine, effect, inputRows, isActivation, StandingChoice, useStanding, type ApprovalView } from "@/approvals/approval"
import { Appearance } from "@/settings/appearance"
import { Business } from "@/settings/business"
import { Help, SettingsSubPage, sectionsOf } from "@/settings/settings"
import { DetailsPage } from "@/frame/details"
import { useFormat } from "@/lib/format"

type Given = {
  screen?: { plugin: string; view: string; title: string; code?: string; css?: string; input?: any; tools?: { name: string; does: string; about: string; input?: any }[] }
  /** One of the frame's own pages: Approvals, Plugins, a Settings section. */
  page?: { name: string; title: string; path: string }
  approval?: ApprovalView
  key?: string
  /** Card keys for what waits for the person, so their own click in this page answers it. */
  keys?: Record<string, string>
  business?: string
  link?: string
}

/**
 * What a tool's answer asks this page to draw. Singular's own part of the answer (_meta.singular) first; a chat app
 * that passes on only the structured answer still gets the screen or page it names, fetched through the connection.
 */
function givenFrom(r: any): Given {
  const own = r?._meta?.singular as Given | undefined
  if (own) return own
  const s = r?.structuredContent ?? {}
  if (s.page && typeof s.path === "string") return { page: { name: s.page, title: s.title ?? s.page, path: s.path }, link: s.link }
  if (s.plugin && s.view) return { screen: { plugin: s.plugin, view: s.view, title: s.title ?? s.plugin }, link: s.link }
  return {}
}

function Mark({ name }: { name?: string }) {
  return <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-primary text-[0.6875rem] font-semibold text-primary-foreground">{(name?.trim()[0] ?? "S").toUpperCase()}</span>
}

function hostStyles(ctx?: bridge.HostContext) {
  if (!ctx) return
  if (ctx.theme) setHostTheme(ctx.theme)
  for (const [k, v] of Object.entries(ctx.styles?.variables ?? {})) if (k.startsWith("--") && typeof v === "string") document.documentElement.style.setProperty(k, v)
}

/** The site inside the chat's page: where it is, its one-time sign-in. */
type Embed = { origin: string; url: string; ticket: string }

/** Room the chat app leaves at the edges (a side panel's edge beside the conversation, a phone's notch). */
function insets(c: bridge.HostContext): React.CSSProperties {
  const i = c.safeAreaInsets
  return i ? { paddingTop: i.top, paddingRight: i.right, paddingBottom: i.bottom, paddingLeft: i.left } : {}
}

export function Chat() {
  const f = useFormat()
  const [given, setGiven] = React.useState<Given | null>(null)
  const [mode, setMode] = React.useState<string>("inline")
  const [ready, setReady] = React.useState(false)
  const [host, setHost] = React.useState<bridge.HostContext>({})
  const [asks, setAsks] = React.useState<Ask[]>([])
  const [embed, setEmbed] = React.useState<Embed | "no" | undefined>()
  React.useEffect(() => {
    // The page's tools for the chat app's agent: answered from the start.
    appTools.serve()
    bridge.on("ui/notifications/tool-result", (p) => {
      const r = p?.structuredContent !== undefined || p?._meta ? p : (p?.result ?? p)
      const g = givenFrom(r)
      setChatKeys(g.keys, g.link)
      setAsks([])
      setGiven(g)
    })
    bridge.on("ui/notifications/host-context-changed", (p) => {
      hostStyles(p)
      setHost({ ...bridge.context() })
      if (p?.displayMode) setMode(p.displayMode)
    })
    bridge
      .connect()
      .then((c) => {
        hostStyles(c)
        setHost({ ...c })
        if (c.displayMode) setMode(c.displayMode)
      })
      .catch(() => {})
      .finally(() => setReady(true))
    bridge.reportSize()
    return onAsk((a) => setAsks((x) => [...x.filter((y) => y.approval.id !== a.approval.id), a]))
  }, [])
  // Inline, the chat app sizes the frame to the page: no scrollbar of its own. Expanded, the page scrolls.
  React.useEffect(() => {
    document.documentElement.style.overflow = mode === "fullscreen" ? "" : "hidden"
  }, [mode])
  // What is on show, for an agent's search: a frame's own page has no tools of its own.
  React.useEffect(() => {
    if (given?.page) appTools.setShown({ title: given.page.title })
  }, [given?.page?.path])
  // Called straight from the click: a chat app may refuse a request that does not follow the person's own click.
  const expand = () => {
    const asked = bridge.displayMode("fullscreen")
    // A deployed Singular opens its own site, signed in, where the chat app allows the frame.
    if (embed === undefined && bridge.capabilities().sandbox?.csp?.frameDomains?.length !== 0)
      void bridge
        .callTool("embed", { path: startPath(given) })
        .then((r) => setEmbed(r.structuredContent?.available && r._meta?.singular?.embed?.ticket ? r._meta.singular.embed : "no"))
        .catch(() => setEmbed("no"))
    void asked.then((r) => setMode(r.mode))
  }
  const back = async () => {
    const r = await bridge.displayMode("inline")
    setMode(r.mode)
    // A sign-in is used once: the next Expand asks for a new one.
    if (embed !== "no") setEmbed(undefined)
  }
  const canExpand = bridge.canExpand()
  if (!given) return ready ? null : <span className="sr-only">{f.t("chat.loading")}</span>
  if (mode === "fullscreen" && (given.screen || given.page)) {
    if (embed && embed !== "no") return <Site embed={embed} business={given.business} onBack={back} onFail={() => setEmbed("no")} style={insets(host)} />
    return (
      <div style={insets(host)}>
        <ExpandCtx.Provider value={{ expanded: true }}>
          <FrameData signedIn={false} loading={<Loading />}>
            <Router start={startPath(given)}>
              <Shell onBack={back} />
            </Router>
          </FrameData>
        </ExpandCtx.Provider>
      </div>
    )
  }
  const cards = asks.map((a) => <ApprovalCard key={a.approval.id} a={a.approval} k={a.key} business={a.business ?? given.business} />)
  if (given.approval && given.key) return <ApprovalCard a={given.approval} k={given.key} business={given.business} />
  if (given.page)
    return (
      <div className="flex flex-col gap-2">
        <section className="overflow-hidden rounded-xl border bg-background" aria-label={given.page.title}>
          <FrameData signedIn={false} loading={<Loading />}>
            <Router start={given.page.path}>
              <PageInChat business={given.business} expand={canExpand ? expand : undefined} />
            </Router>
          </FrameData>
        </section>
        {cards}
      </div>
    )
  if (given.screen)
    return (
      <div className="flex flex-col gap-2">
        <section className="overflow-hidden rounded-xl border bg-background" aria-label={given.screen.title}>
          <div className="flex h-10 items-center gap-2 border-b pr-1 pl-3">
            <Mark name={given.business} />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">
              <span className="text-muted-foreground">{given.business} · </span>
              {given.screen.title}
            </span>
            {canExpand && <ExpandButton onClick={expand} />}
          </div>
          <div className="p-3">
            <Screen
              info={{ plugin: given.screen.plugin, view: given.screen.view, title: given.screen.title, input: given.screen.input, inChat: true, expanded: false, expand: canExpand ? expand : undefined }}
              given={given.screen.code ? { code: given.screen.code, css: given.screen.css ?? "", tools: given.screen.tools } : undefined}
            />
          </div>
        </section>
        {cards}
      </div>
    )
  return null
}

function ExpandButton({ onClick }: { onClick: () => void }) {
  const f = useFormat()
  return (
    <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onClick}>
      <Maximize2 />
      {f.t("chat.expand")}
    </Button>
  )
}

/** Where the whole Singular opens, expanded: the page or screen that was on show. */
function startPath(given: Given | null) {
  if (given?.page) return given.page.path
  if (given?.screen) return `/${given.screen.plugin}${given.screen.view ? `/${given.screen.view}` : ""}`
  return "/"
}

/**
 * The whole site, inside the chat's page: Singular's own address in a frame, signed in with the one-time sign-in
 * this page hands it. Where the chat app does not let the frame load (it allows only some connections to show
 * sites), nothing comes back from it in time, and the screens are drawn here instead. While it is open, the screen it
 * shows offers its tools to the chat's agent from here, and it hears of every change.
 */
function Site({ embed, business, onBack, onFail, style }: { embed: Embed; business?: string; onBack: () => void; onFail: () => void; style?: React.CSSProperties }) {
  const f = useFormat()
  const frame = React.useRef<HTMLIFrameElement>(null)
  const [inside, setInside] = React.useState(false)
  const [at, setAt] = React.useState<string>()
  const owner = React.useId()
  React.useEffect(() => {
    let heard = false
    const t = setTimeout(() => !heard && onFail(), 8000)
    const on = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow || e.origin !== embed.origin) return
      const m = e.data ?? {}
      if (m.type === "singular:embed-ready") {
        heard = true
        frame.current.contentWindow!.postMessage({ type: "singular:ticket", ticket: embed.ticket }, embed.origin)
      } else if (m.type === "singular:embed-in") setInside(true)
      else if (m.type === "singular:embed-failed") onFail()
      else if (m.type === "singular:at" && typeof m.path === "string") {
        heard = true
        setInside(true)
        setAt(m.path)
      }
    }
    window.addEventListener("message", on)
    const off = onChange(() => frame.current?.contentWindow?.postMessage({ type: "singular:changed" }, embed.origin))
    return () => {
      clearTimeout(t)
      window.removeEventListener("message", on)
      off()
    }
  }, [embed.url, embed.ticket])
  // The tools of the plugin screen the site shows.
  React.useEffect(() => {
    const [plugin, view] = (at ?? "").split("/").filter(Boolean)
    if (!plugin || ["approvals", "plugins", "settings", "sign-in", "join", "agent", "p", "_ui"].includes(plugin)) {
      appTools.setTools(owner, undefined)
      if (at) appTools.setShown({ title: plugin ? plugin[0]!.toUpperCase() + plugin.slice(1) : (business ?? "Singular") })
      return
    }
    let live = true
    bridge
      .callTool("screen", { view: view ? `${plugin}.${view}` : plugin })
      .then((r) => {
        const s = r.structuredContent
        if (!live || r.isError || !s?.tools) return
        const tools = screenTools({ title: s.title }, s.tools)
        appTools.setTools(owner, tools.map((x) => appTools.entry(x, (args) => call(x.tool!, inputFor(x, args)))))
        appTools.setShown({ title: s.title, plugin: s.plugin, view: s.view })
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [at])
  React.useEffect(() => () => appTools.setTools(owner, undefined), [])
  return (
    <div className="flex h-dvh flex-col bg-background" style={style}>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b pr-1 pl-3">
        <Mark name={business} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{business}</span>
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => void bridge.openLink(`${embed.origin}${at ?? "/"}`).catch(() => {})}>
          <ExternalLink />
          {f.t("chat.open")}
        </Button>
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onBack}>
          <Minimize2 />
          {f.t("common.back")}
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        {!inside && (
          <div className="absolute inset-0 flex items-center justify-center text-muted-foreground">
            <Spinner />
          </div>
        )}
        <iframe ref={frame} src={embed.url} title={business ?? "Singular"} className={`size-full border-0 ${inside ? "" : "opacity-0"}`} />
      </div>
    </div>
  )
}

const SECTIONS: Record<string, () => React.ReactNode> = { you: You, business: Business, appearance: Appearance, members: Members, accounts: Accounts, system: System, activity: Activity, help: Help }

/** One of the frame's own pages in the chat, with the same top line as a plugin's screen; a link in it moves within. */
function PageInChat({ business, expand }: { business?: string; expand?: () => void }) {
  const f = useFormat()
  const { frame } = useFrame()
  const { path } = useNav()
  const at = where(path, frame.sidebar)
  const item = at.kind === "plugin" ? frame.sidebar.find((x) => x.name === at.plugin) : undefined
  const section = at.kind === "settings" ? sectionsOf(frame).find((x) => x.id === (at.section ?? "you")) : undefined
  const detailsOf = at.kind === "details" ? frame.sidebar.find((x) => x.name === at.plugin) : undefined
  const title = at.kind === "approvals" ? "Approvals" : at.kind === "plugins" ? "Plugins" : at.kind === "details" ? (detailsOf?.title ?? at.plugin) : section ? (section.id === "you" ? "Settings" : section.title) : (item?.title ?? frame.business)
  const Section = section && !section.plugin ? SECTIONS[section.id] : undefined
  return (
    <>
      <div className="flex h-10 items-center gap-2 border-b pr-1 pl-3">
        <Mark name={business ?? frame.business} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          <span className="text-muted-foreground">{business ?? frame.business} · </span>
          {title}
        </span>
        {expand && <ExpandButton onClick={expand} />}
      </div>
      <div className="p-3">
        {at.kind === "approvals" ? (
          <ApprovalsPage />
        ) : at.kind === "plugins" ? (
          <PluginsPage />
        ) : at.kind === "details" ? (
          <DetailsPage plugin={at.plugin} page={at.page} />
        ) : at.kind === "settings" && section && !section.plugin && at.page ? (
          <SettingsSubPage section={section.id} page={at.page} id={at.id} />
        ) : Section ? (
          <Section />
        ) : section?.plugin && section.view ? (
          <Screen info={{ plugin: section.plugin, view: section.view, title: section.title, inChat: true, expanded: false, expand }} />
        ) : item ? (
          <Screen info={{ plugin: item.name, view: at.kind === "plugin" && at.view ? at.view : (item.view ?? ""), title: item.title, inChat: true, expanded: false, expand }} />
        ) : (
          <p className="text-sm text-muted-foreground">{f.t("chat.expandToSee")}</p>
        )}
      </div>
    </>
  )
}

function Loading() {
  return (
    <div className="flex min-h-40 items-center justify-center text-muted-foreground">
      <Spinner />
    </div>
  )
}

/**
 * The approval card in the chat: the same record as on the Approvals page, as a yes or no. Only the person's own click
 * here answers it (it needs the card's own key, which agents never get); answered anywhere, it reads answered here.
 */
function ApprovalCard({ a, k, business }: { a: ApprovalView; k: string; business?: string }) {
  const f = useFormat()
  const [now, setNow] = React.useState<ApprovalView>(a)
  const [busy, setBusy] = React.useState<"yes" | "no" | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const stand = useStanding(a)
  const go = async (yes: boolean) => {
    setBusy(yes ? "yes" : "no")
    setError(null)
    try {
      setNow(await answer(a.id, yes, "chat", k, undefined, yes ? stand.value : undefined))
      changed()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(null)
    }
  }
  // Answered somewhere else (the Approvals page, the page it is about, the machine): read it again while it waits, so
  // this card reads answered too.
  const waiting = now.state === "waiting"
  React.useEffect(() => {
    if (!waiting) return
    let gone = false
    const look = async () => {
      if (gone || document.visibilityState === "hidden") return
      try {
        const l = await call<{ waiting: ApprovalView[]; answered: ApprovalView[]; sent?: ApprovalView[] }>("approvals.list", {})
        const found = [...(l.answered ?? []), ...(l.sent ?? [])].find((x) => x.id === a.id && x.state !== "waiting")
        if (found && !gone) setNow(found)
      } catch {}
    }
    const t = setInterval(look, 4000)
    const off = onChange(() => void look())
    return () => {
      gone = true
      clearInterval(t)
      off()
    }
  }, [waiting, a.id])
  const rows = inputRows(a)
  return (
    <section data-slot="approval-card" className="flex flex-col gap-4 rounded-xl border bg-card p-4 text-card-foreground shadow-sm" aria-label={f.t("chat.approvalLabel", { title: a.title })}>
      <header className="flex items-start gap-3">
        <Mark name={business} />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h2 className="leading-snug font-semibold text-pretty">{a.title}</h2>
          <p className="text-sm text-muted-foreground">
            {a.via === "agent" ? f.t("chat.agentAsks", { plugin: a.plugin }) : f.t("chat.personAsks", { name: a.askedBy, plugin: a.plugin })}
          </p>
        </div>
        <Badge variant="outline" className="shrink-0">
          {a.kind}
        </Badge>
      </header>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">{f.t("approvals.whatHappens")}</dt>
        <dd className="min-w-0 text-pretty">{a.kind === "Trigger" ? a.about : `${effect(a)}.`}</dd>
        {isActivation(a) && <>
          <dt className="text-muted-foreground">{f.t("approvals.changes")}</dt>
          <dd className="min-w-0 break-words whitespace-pre-wrap">{a.about}</dd>
        </>}
        {a.spend !== undefined && (
          <>
            <dt className="text-muted-foreground">{f.t("approvals.mostItSpends")}</dt>
            <dd className="min-w-0 tabular-nums">{f.money(a.spend, "USD")}</dd>
          </>
        )}
        <dt className="text-muted-foreground">{f.t("approvals.tool")}</dt>
        <dd className="min-w-0 font-mono text-[0.8125rem] break-all">{a.tool}</dd>
        {rows.length > 0 && (
          <>
            <dt className="text-muted-foreground">{f.t("approvals.input")}</dt>
            <dd className="min-w-0">
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md border bg-muted/40 p-2.5 font-mono text-[0.8125rem]">
                {rows.slice(0, 8).map(([key, v]) => (
                  <React.Fragment key={key}>
                    <dt className="text-muted-foreground">{key}</dt>
                    <dd className="min-w-0 break-words whitespace-pre-wrap">{v.length > 300 ? v.slice(0, 300) + "…" : v}</dd>
                  </React.Fragment>
                ))}
              </dl>
            </dd>
          </>
        )}
      </dl>
      {now.state !== "waiting" ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          {now.state === "declined" ? <X className="size-4 shrink-0" /> : <Check className="size-4 shrink-0 text-success" />}
          {now.state === "declined" && now.where !== "withdrawn" ? f.t("chat.nothingDone", { line: answeredLine(now, a.asker) }) : answeredLine(now, a.asker)}
        </p>
      ) : (
        <>
        {a.mayStand && <StandingChoice id={a.id} s={stand} />}
        <div className="flex gap-2 sm:justify-end">
          <Button variant="outline" className="flex-1 sm:flex-none" disabled={!!busy} onClick={() => void go(false)}>
            {busy === "no" ? <Spinner /> : <X />}
            {f.t("approvals.deny")}
          </Button>
          <Button className="flex-1 sm:flex-none" disabled={!!busy || stand.bad} onClick={() => void go(true)}>
            {busy === "yes" ? <Spinner /> : <Check />}
            {f.t("approvals.approve")}
          </Button>
        </div>
        </>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </section>
  )
}
