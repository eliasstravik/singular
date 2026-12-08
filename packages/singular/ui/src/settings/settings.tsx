// Settings: a page with its own list of sections (You, Business, Appearance, Members, Users, Accounts, Services, Mail, System,
// Clients, Skills, Saved programs, Calls, Activity),
// then under Plugins one page per plugin that has settings. On a phone the list is the first screen.
import { format, useFormat } from "@/lib/format"
import * as React from "react"
import { Activity as ActivityIcon, ArrowLeft, BookOpen, CalendarClock, Plug, Building2, ChevronRight, Contact, History, KeyRound, LifeBuoy, Mail as MailIcon, Palette, Server, Smartphone, User, Users as UsersIcon } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { inChat } from "@/lib/api"
import { Link, useNav } from "@/lib/router"
import { Problem, Screen } from "@/screen"
import { useFrame, type Frame, type Section } from "@/frame/data"
import { PluginIcon } from "@/frame/sidebar"
import { You } from "./you"
import { YouPage } from "./agents"
import { Appearance } from "./appearance"
import { Business } from "./business"
import { Members, MembersPage } from "./members"
import { Accounts, AddAccountPage, AddKeyPage, CutMinePage, MinePage, RemoveAccountPage, Services as ServiceSwitches } from "./accounts"
import { AddServicePage, RemoveServicePage, Services } from "./services"
import { System, SystemPage } from "./system"
import { Activity } from "./activity"
import { Calls } from "./calls"
import { Users, UsersPage } from "./users"
import { Mail } from "./mail"
import { Clients, ClientsPage } from "./clients"
import { Skills, SkillsPage } from "./skills"
import { Programs, ProgramsPage } from "./programs"

const ICONS: Record<string, React.ReactNode> = { help: <LifeBuoy />, you: <User />, business: <Building2 />, appearance: <Palette />, members: <UsersIcon />, users: <Contact />, mail: <MailIcon />, accounts: <KeyRound />, services: <Plug />, system: <Server />, clients: <Smartphone />, skills: <BookOpen />, programs: <CalendarClock />, calls: <History />, activity: <ActivityIcon /> }

/** The sections this person may open: the server's, with Business and Appearance added after You. */
export function sectionsOf(frame: Frame): Section[] {
  // The frame's own sections in the person's language; a plugin's by its own title.
  const t = format().t
  const named = (s: Section): Section => (s.plugin ? s : { ...s, title: t(`section.${s.id}`) === `section.${s.id}` ? s.title : t(`section.${s.id}`) })
  const own = frame.settings.filter((s) => !s.plugin).map(named)
  const extra: Section[] = [{ id: "business", title: t("section.business") }, ...(inChat ? [] : [{ id: "appearance", title: t("section.appearance") }])]
  const at = own.findIndex((s) => s.id === "you") + 1
  return [...own.slice(0, at), ...extra, ...own.slice(at), { id: "help", title: t("section.help") }, ...frame.settings.filter((s) => s.plugin)]
}

export function SettingsPage({ section, page, id: sub }: { section?: string; page?: string; id?: string }) {
  const { frame } = useFrame()
  const f = useFormat()
  const { go } = useNav()
  const list = sectionsOf(frame)
  const base = list.filter((s) => !s.plugin)
  const plugins = list.filter((s) => s.plugin)
  const s = section ? list.find((x) => x.id === section) : undefined
  const id = s?.id ?? "you"
  const item = (x: Section) => {
    const here = !!section && x.id === section
    const sidebarItem = frame.sidebar.find((p) => p.name === x.plugin)
    return (
      <li key={x.id}>
        <Link
          to={`/settings/${x.id}`}
          aria-current={here || (!section && x.id === "you") ? "page" : undefined}
          className={cn(
            "flex h-10 w-full items-center gap-2 rounded-md px-2 text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/50 md:h-8 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
            "md:aria-[current=page]:bg-accent md:aria-[current=page]:font-medium",
          )}
        >
          {x.plugin ? <PluginIcon item={sidebarItem ?? { title: x.title }} /> : ICONS[x.id]}
          <span className="flex-1 truncate">{x.title}</span>
          <ChevronRight className="md:hidden" />
        </Link>
      </li>
    )
  }
  return (
    <div className="flex flex-col gap-6">
      <h1 className={cn("text-2xl font-semibold tracking-tight", section && "max-md:hidden")}>{f.t("frame.settings")}</h1>
      <div className="grid gap-8 md:grid-cols-[200px_1fr]">
        <aside className={cn(section && "max-md:hidden")}>
          <nav aria-label={f.t("settings.sections")} className="grid gap-4">
            <ul className="grid gap-0.5">{base.map(item)}</ul>
            {plugins.length > 0 && (
              <div>
                <div className="px-2 pb-1 text-xs font-medium text-muted-foreground">{f.t("frame.plugins")}</div>
                <ul className="grid gap-0.5">{plugins.map(item)}</ul>
              </div>
            )}
          </nav>
        </aside>
        <div className={cn("min-w-0", !section && "max-md:hidden")}>
          {section && !page && (
            <Button variant="ghost" size="sm" className="-ml-2 mb-3 md:hidden" onClick={() => go("/settings")}>
              <ArrowLeft />
              {f.t("frame.settings")}
            </Button>
          )}
          {section && !s ? (
            <Problem title={f.t("settings.cantOpen", { ask: frame.ask })} />
          ) : page && !s?.plugin ? (
            <SettingsSubPage section={id} page={page} id={sub} />
          ) : id === "help" ? (
            <Help />
          ) : id === "you" ? (
            <You />
          ) : id === "business" ? (
            <Business />
          ) : id === "appearance" ? (
            <Appearance />
          ) : id === "members" ? (
            <Members />
          ) : id === "users" && !s?.plugin ? (
            <Users />
          ) : id === "mail" && !s?.plugin ? (
            <Mail />
          ) : id === "accounts" && !s?.plugin ? (
            <>
              <Accounts />
              {(frame.me.role === "Owner" || frame.me.role === "Admin") && <ServiceSwitches />}
            </>
          ) : id === "services" && !s?.plugin ? (
            <Services />
          ) : id === "system" ? (
            <System />
          ) : id === "clients" && !s?.plugin ? (
            <Clients />
          ) : id === "skills" && !s?.plugin ? (
            <Skills />
          ) : id === "programs" && !s?.plugin ? (
            <Programs />
          ) : id === "calls" && !s?.plugin ? (
            <Calls />
          ) : id === "activity" && !s?.plugin ? (
            <Activity />
          ) : s?.plugin && s.view ? (
            <Screen info={{ plugin: s.plugin, view: s.view, title: s.title, inChat, expanded: true }} />
          ) : null}
        </div>
      </div>
    </div>
  )
}

/** Help: ask your agent. A section of its own, where it used to be a pop-up. */
export function Help() {
  const f = useFormat()
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">{f.t("settings.helpTitle")}</h3>
      <p className="max-w-[65ch] text-base text-pretty text-muted-foreground sm:text-sm">{f.t("settings.helpText")}</p>
    </section>
  )
}

/** A page of its own under a Settings section (/settings/<section>/<page>/<id>): what used to be a pop-up. */
export function SettingsSubPage({ section, page, id }: { section: string; page: string; id?: string }) {
  if (section === "members") return <MembersPage page={page} id={id} />
  if (section === "accounts" && page === "add") return <AddAccountPage />
  if (section === "accounts" && page === "key") return <AddKeyPage />
  if (section === "accounts" && page === "mine") return <MinePage />
  if (section === "accounts" && page === "remove") return <RemoveAccountPage id={id} />
  if (section === "accounts" && page === "cut") return <CutMinePage />
  if (section === "services" && page === "add") return <AddServicePage />
  if (section === "services" && page === "remove") return <RemoveServicePage name={id} />
  if (section === "users") return <UsersPage page={page} id={id} />
  if (section === "system") return <SystemPage page={page} />
  if (section === "clients") return <ClientsPage page={page} id={id} />
  if (section === "skills") return <SkillsPage page={page} id={id} />
  if (section === "programs") return <ProgramsPage page={page} id={id} />
  if (section === "you") return <YouPage page={page} id={id} />
  return <Problem title={format().t("settings.noSuchPage")} />
}
