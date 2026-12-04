// The web app's frame: shadcn's sidebar that folds to icons (the business, the plugins, you), and the page beside it
// under a header with the sidebar's toggle and where you are.
import * as React from "react"
import { Minimize2, Search } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar"
import { changed, inChat } from "@/lib/api"
import { useFormat } from "@/lib/format"
import { appPlugin, nameApp } from "@/lib/install"
import { Link, useNav } from "@/lib/router"
import { ApprovalsPage } from "@/approvals/page"
import { SettingsPage, sectionsOf } from "@/settings/settings"
import { PluginsPage } from "@/plugins/plugins"
import { brandOf, useFrame } from "./data"
import { PluginPage, usePluginPage } from "./plugin"
import { DetailsPage } from "./details"
import { Home } from "./home"
import { AppSidebar } from "./sidebar"
import { CommandMenu } from "./command"
import { DETAIL_PAGES, SETTINGS_PAGES, where } from "./where"

export { where }

type Crumb = { title: string; to?: string }

function Crumbs({ items }: { items: Crumb[] }) {
  const f = useFormat()
  return (
    <nav aria-label={f.t("frame.breadcrumb")} className="min-w-0">
      <ol className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm break-words text-muted-foreground sm:gap-2.5">
        {items.map((c, i) => {
          const last = i === items.length - 1
          return (
            <React.Fragment key={i}>
              <li className={cn("inline-flex min-w-0 items-center gap-1.5", !last && "hidden md:inline-flex")}>
                {last ? (
                  // biome-ignore lint/a11y/useFocusableInteractive: the current page in a breadcrumb, as shadcn marks it
                  <span role="link" aria-disabled="true" aria-current="page" className="truncate font-normal text-foreground">
                    {c.title}
                  </span>
                ) : (
                  <Link to={c.to ?? "/"} className="truncate transition-colors hover:text-foreground">
                    {c.title}
                  </Link>
                )}
              </li>
              {!last && (
                <li role="presentation" aria-hidden="true" className="hidden md:block [&>svg]:size-3.5">
                  <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m9 18 6-6-6-6" />
                  </svg>
                </li>
              )}
            </React.Fragment>
          )
        })}
      </ol>
    </nav>
  )
}

export function Shell({ onBack }: { onBack?: () => void }) {
  const { frame, signedIn } = useFrame()
  const { path, query } = useNav()
  const f = useFormat()
  const [search, setSearchState] = React.useState<{ open: boolean; at: HTMLElement | null }>({ open: false, at: null })
  const setSearch = (open: boolean, at?: HTMLElement | null) => setSearchState((s) => ({ open, at: at === undefined ? s.at : at }))
  const at = where(path, frame.sidebar)
  const pluginName = at.kind === "plugin" || at.kind === "home" ? at.plugin : undefined
  const page = usePluginPage(pluginName, at.kind === "plugin" ? at.view : undefined)
  const item = frame.sidebar.find((s) => s.name === (at.kind === "details" ? at.plugin : pluginName))
  const onPlugins = at.kind === "plugins" || (at.kind === "home" && !pluginName && !!frame.plugins && frame.me.role !== "Guest")
  const business = brandOf(frame).name
  const section = at.kind === "settings" ? sectionsOf(frame).find((s) => s.id === at.section) : undefined
  const settingsPage = at.kind === "settings" && at.section && at.page ? SETTINGS_PAGES[at.section]?.[at.page] : undefined
  const settingsTitle = settingsPage ? f.t(settingsPage) : undefined
  const tab = query.get("tab")
  const crumbs: Crumb[] =
    at.kind === "approvals"
      ? [{ title: f.t("frame.approvals") }]
      : at.kind === "settings"
        ? section
          ? settingsPage
            ? [{ title: f.t("frame.settings"), to: "/settings" }, { title: section.title, to: `/settings/${section.id}` }, { title: settingsTitle! }]
            : [{ title: f.t("frame.settings"), to: "/settings" }, { title: section.title }]
          : at.section === "help"
            ? [{ title: f.t("frame.settings"), to: "/settings" }, { title: f.t("section.help") }]
            : [{ title: f.t("frame.settings") }]
        : onPlugins
          ? query.get("repo")
            ? [{ title: f.t("frame.plugins"), to: "/plugins" }, { title: tab === "browse" ? f.t("plugins.tabBrowse") : f.t("plugins.tabAdd"), to: `/plugins?tab=${tab === "browse" ? "browse" : "add"}` }, { title: f.t("frame.addAPlugin") }]
            : tab === "browse" || tab === "add"
              ? [{ title: f.t("frame.plugins"), to: "/plugins" }, { title: tab === "browse" ? f.t("plugins.tabBrowse") : f.t("plugins.tabAdd") }]
              : [{ title: f.t("frame.plugins") }]
          : at.kind === "details"
            ? at.page && DETAIL_PAGES[at.page]
              ? [{ title: item?.title ?? at.plugin, to: `/${at.plugin}` }, ...(at.page === "remove" ? [{ title: f.t("frame.details"), to: `/${at.plugin}/details` }] : []), { title: f.t(DETAIL_PAGES[at.page]!) }]
              : [{ title: item?.title ?? at.plugin, to: `/${at.plugin}` }, { title: f.t("frame.details") }]
            : [{ title: item?.title ?? page.info?.title ?? business }]
  const title = crumbs[crumbs.length - 1]!.title
  React.useEffect(() => {
    if (!inChat) document.title = title === business ? business : f.t("frame.documentTitle", { title, business })
  }, [title, business, f])
  // The app this page installs as: a plugin's own page names that plugin's app, any other page the whole Singular.
  const appFor = at.kind === "details" ? at.plugin : pluginName && page.info?.app && page.info.name === pluginName && at.kind === "plugin" ? pluginName : undefined
  const logo = brandOf(frame).logo
  React.useEffect(() => {
    if (!inChat) nameApp(appFor, logo)
  }, [appFor, logo])
  // A nudge came while the app is open: read again. The app's icon shows the count while approvals wait.
  React.useEffect(() => {
    if (inChat || !("serviceWorker" in navigator)) return
    const on = (e: MessageEvent) => e.data?.singular === "waiting" && changed()
    navigator.serviceWorker.addEventListener("message", on)
    return () => navigator.serviceWorker.removeEventListener("message", on)
  }, [])
  React.useEffect(() => {
    if (inChat) return
    const n = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> }
    if (frame.approvals) n.setAppBadge?.(frame.approvals).catch(() => {})
    else n.clearAppBadge?.().catch(() => {})
  }, [frame.approvals])
  // Opened as one plugin's own app: only that plugin's page, without the sidebar.
  const single = !inChat && !!pluginName && appPlugin() === pluginName
  const wide = at.kind === "plugin" || (at.kind === "home" && !!pluginName)
  return (
    <SidebarProvider>
      {!single && <AppSidebar onSearch={(el) => setSearch(true, el)} />}
      <SidebarInset>
        <header className="flex h-16 shrink-0 items-center gap-2 transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12">
          <div className="flex min-w-0 flex-1 items-center gap-2 px-4">
            {!single && (
              <>
                <SidebarTrigger className="-ml-1" />
                <Separator orientation="vertical" className="mr-2 data-[orientation=vertical]:h-4" />
              </>
            )}
            <Crumbs items={crumbs} />
          </div>
          <div className={cn("flex shrink-0 items-center gap-1 pr-4", inChat && "max-[400px]:pr-2")}>
            {page.actions}
            {!single && (
              <Button variant="ghost" size="icon" className="size-7 md:hidden" aria-label={f.t("frame.search")} data-search="" onClick={(e: React.MouseEvent<HTMLElement>) => setSearch(true, e.currentTarget)}>
                <Search />
              </Button>
            )}
            {onBack && (
              <Button variant="ghost" size="sm" onClick={onBack}>
                <Minimize2 />
                <span className="max-sm:sr-only">{f.t("frame.backToChat")}</span>
              </Button>
            )}
          </div>
        </header>
        {signedIn && !inChat && <form id="sign-out-form" method="post" action="/sign-in/out" hidden />}
        <div className={cn("flex flex-1 flex-col gap-4 p-4 pt-0", inChat && "max-[400px]:px-2")} {...page.surface}>
          <div className={cn("w-full", !wide && "mx-auto max-w-5xl lg:pt-2")}>
            {at.kind === "approvals" ? (
              <ApprovalsPage />
            ) : at.kind === "settings" ? (
              <SettingsPage section={at.section} page={at.page} id={at.id} />
            ) : at.kind === "details" ? (
              <DetailsPage plugin={at.plugin} page={at.page} />
            ) : pluginName ? (
              <PluginPage page={page} />
            ) : onPlugins ? (
              <PluginsPage />
            ) : (
              <Home />
            )}
          </div>
        </div>
      </SidebarInset>
      {!single && <CommandMenu open={search.open} anchor={search.at} onOpenChange={setSearch} />}
    </SidebarProvider>
  )
}

/** A business's first letter in a small square, where there is no frame around (a public page). */
export function Mark({ name, className }: { name: string; className?: string }) {
  return <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground", className)}>{(name.trim()[0] ?? "S").toUpperCase()}</span>
}
