// The sidebar: the business on top, Add plugin and Search, the plugins in groups (with More for hidden ones), and you
// at the bottom with Approvals, Plugins and Settings in your menu. It folds to icons, and on a phone it takes the
// page while open (no drawer over it).
import { format, roleName } from "@/lib/format"
import * as React from "react"
import { ChevronRight, ChevronsUpDown, CirclePlus, Eye, EyeOff, Folder, FolderPlus, GitBranch, LayoutGrid, LifeBuoy, LogOut, MoreHorizontal, Puzzle, Search, Settings2, ShieldCheck, Sparkles, SlidersHorizontal } from "lucide-react"
import { cn } from "cn"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@/components/ui/collapsible"
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuHeader, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { PageFooter, SubPage } from "@/components/ui/page"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  sidebarGroupLabelClass,
  sidebarMenuActionClass,
  useSidebar,
} from "@/components/ui/sidebar"
import { Tip } from "@/components/ui/tooltip"
import { toast } from "@/components/ui/toast"
import { call, changed, inChat } from "@/lib/api"
import { Link, useNav } from "@/lib/router"
import { initials } from "@/lib/time"
import * as icons from "@/icons"
import { brandOf, sidebarPrefs, useFrame, type SidebarItem, type SidebarPrefs } from "./data"
import { where } from "./where"

/** The plugin's own icon, from the kit's list, or its first letter in a small square. */
export function PluginIcon({ item, className }: { item: { title: string; icon?: string; problem?: string }; className?: string }) {
  const I = item.icon ? (icons as Record<string, React.ComponentType<{ className?: string }>>)[item.icon] : undefined
  if (I) return <I className={className} />
  return (
    <span aria-hidden className={cn("flex size-4 shrink-0 items-center justify-center rounded-[4px] text-[0.625rem] leading-none font-semibold", item.problem ? "bg-destructive/15 text-destructive" : "bg-sidebar-foreground/12", className)}>
      {(item.title.trim()[0] ?? "?").toUpperCase()}
    </span>
  )
}

/** The business's mark: its logo, or its colour (or the sidebar's own) with its first letter. */
export function BusinessMark({ className }: { className?: string }) {
  const { frame } = useFrame()
  const b = brandOf(frame)
  return (
    <div className={cn("flex aspect-square size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-sidebar-primary text-sidebar-primary-foreground", className)} style={b.color && !b.logo ? { backgroundColor: b.color, color: readableOn(b.color) } : undefined}>
      {b.logo ? <img src={b.logo} alt="" className="size-full object-cover" /> : <span className="text-sm font-semibold">{(b.name.trim()[0] ?? "S").toUpperCase()}</span>}
    </div>
  )
}

/** Black or white text, whichever reads better on a colour. */
export function readableOn(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return "white"
  const n = parseInt(m[1]!, 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.4 ? "oklch(0.145 0 0)" : "white"
}

/** The top: the business, as shadcn's team header, without a switcher (one business per Singular). */
function BusinessHeader() {
  const { frame } = useFrame()
  const { setOpenMobile } = useSidebar()
  const b = brandOf(frame)
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size="lg" render={<Link to="/" onClick={() => setOpenMobile(false)} />} aria-label={format().t("sidebar.home", { name: b.name })}>
          <BusinessMark />
          <div className="grid flex-1 text-left text-sm leading-tight">
            <span className="truncate font-medium">{b.name}</span>
            {b.tagline ? <span className="truncate text-xs">{b.tagline}</span> : null}
          </div>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

/** Add plugin (a menu) and Search, as dashboard-01's Quick Create row. */
function QuickRow({ onSearch }: { onSearch: (at: HTMLElement) => void }) {
  const { frame } = useFrame()
  const { go } = useNav()
  const { setOpenMobile } = useSidebar()
  const mayAdd = !inChat && frame.mode === "dev" && frame.plugins && frame.me.role !== "Guest"
  const nav = (to: string) => {
    setOpenMobile(false)
    go(to)
  }
  return (
    <SidebarGroup>
      <SidebarGroupContent className="flex flex-col gap-2">
        <SidebarMenu>
          <SidebarMenuItem className="flex items-center gap-2">
            {mayAdd ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <SidebarMenuButton
                      tooltip={format().t("frame.addPlugin")}
                      className="min-w-8 bg-primary text-primary-foreground duration-200 ease-linear hover:bg-primary/90 hover:text-primary-foreground active:bg-primary/90 active:text-primary-foreground data-[open]:bg-primary/90 data-[open]:text-primary-foreground"
                    />
                  }
                >
                  <CirclePlus />
                  <span>{format().t("frame.addPlugin")}</span>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-(--anchor-width) min-w-56 rounded-lg">
                  {frame.pluginCatalog && <DropdownMenuItem onClick={() => nav("/plugins?tab=browse")}>
                    <LayoutGrid />
                    {format().t("command.browsePlugins")}
                  </DropdownMenuItem>}
                  <DropdownMenuItem onClick={() => nav("/plugins?tab=add")}>
                    <Sparkles />
                    {format().t("sidebar.agentMakes")}
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => nav("/plugins?tab=add&from=repo")}>
                    <GitBranch />
                    {format().t("sidebar.fromRepo")}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => nav("/plugins")}>
                    <Puzzle />
                    {format().t("sidebar.managePlugins")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <SidebarMenuButton tooltip={format().t("frame.search")} variant="outline" data-search="" onClick={(e: React.MouseEvent<HTMLElement>) => onSearch(e.currentTarget)} className="text-muted-foreground">
                <Search />
                <span>{format().t("frame.search")}</span>
              </SidebarMenuButton>
            )}
            {mayAdd && (
              <Tip label={format().t("sidebar.searchTip")} side="bottom">
                <Button size="icon" variant="outline" aria-label={format().t("frame.search")} data-search="" onClick={(e: React.MouseEvent<HTMLElement>) => onSearch(e.currentTarget)} className="size-8 group-data-[collapsible=icon]:opacity-0">
                  <Search />
                </Button>
              </Tip>
            )}
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}

const groupOf = (p: SidebarItem, prefs: SidebarPrefs) => prefs.groups[p.name] ?? p.category ?? format().t("frame.plugins")

async function savePrefs(next: SidebarPrefs) {
  try {
    await call("ui.sidebar", next)
    changed()
  } catch (e: any) {
    toast.error(e.message)
  }
}

/** A plugin's row menu: open it, its settings, move it to a group, hide or show it. Shows on hover, as nav-projects'. */
function RowMenu({ item, groups, prefs }: { item: SidebarItem; groups: string[]; prefs: SidebarPrefs }) {
  const { frame } = useFrame()
  const { go } = useNav()
  const { isMobile, setOpenMobile } = useSidebar()
  const hidden = prefs.hidden.includes(item.name)
  const here = groupOf(item, prefs)
  const settings = frame.settings.find((s) => s.plugin === item.name)
  const nav = (to: string) => {
    setOpenMobile(false)
    go(to)
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger data-sidebar="menu-action" aria-label={format().t("sidebar.itemMore", { title: item.title })} className={sidebarMenuActionClass(true)}>
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-48 rounded-lg" side={isMobile ? "bottom" : "right"} align={isMobile ? "end" : "start"}>
        <DropdownMenuItem onClick={() => nav(`/${item.name}`)}>
          <Folder />
          {format().t("sidebar.open")}
        </DropdownMenuItem>
        {settings && (
          <DropdownMenuItem onClick={() => nav(`/settings/${settings.id}`)}>
            <SlidersHorizontal />
            {format().t("frame.settings")}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <div className="px-2 py-1 text-xs text-muted-foreground">{format().t("frame.moveTo")}</div>
        {groups
          .filter((g) => g !== here)
          .map((g) => (
            <DropdownMenuItem key={g} onClick={() => void savePrefs({ ...prefs, groups: { ...prefs.groups, [item.name]: g } })}>
              <Folder />
              {g}
            </DropdownMenuItem>
          ))}
        <DropdownMenuItem onClick={() => nav(`/${item.name}/details/group`)}>
          <FolderPlus />
          {format().t("sidebar.newGroupMenu")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {hidden ? (
          <DropdownMenuItem onClick={() => void savePrefs({ ...prefs, hidden: prefs.hidden.filter((h) => h !== item.name) })}>
            <Eye />
            {format().t("sidebar.show")}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            onClick={() => {
              void savePrefs({ ...prefs, hidden: [...prefs.hidden, item.name] }).then(() => toast(format().t("sidebar.underMore", { title: item.title })))
            }}
          >
            <EyeOff />
            {format().t("sidebar.hide")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PluginRow({ item, active, groups, prefs }: { item: SidebarItem; active: boolean; groups: string[]; prefs: SidebarPrefs }) {
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarMenuItem>
      <SidebarMenuButton tooltip={item.title} isActive={active} render={<Link to={`/${item.name}`} onClick={() => setOpenMobile(false)} aria-current={active ? "page" : undefined} />}>
        <PluginIcon item={item} />
        <span>{item.title}</span>
      </SidebarMenuButton>
      {item.count ? <SidebarMenuBadge className={cn(!item.problem && "max-md:right-7 md:group-focus-within/menu-item:opacity-0 md:group-hover/menu-item:opacity-0 md:group-has-[[data-open]]/menu-item:opacity-0")}>{item.count}</SidebarMenuBadge> : null}
      {!item.problem && <RowMenu item={item} groups={groups} prefs={prefs} />}
    </SidebarMenuItem>
  )
}

/** One group of plugins, folding open and shut by its name (shadcn's collapsible group). Always open as icons. */
function PluginGroup({ name, children }: { name: string; children: React.ReactNode }) {
  const { state, isMobile } = useSidebar()
  const [open, setOpen] = React.useState(true)
  const icons = state === "collapsed" && !isMobile
  return (
    <Collapsible open={open || icons} onOpenChange={(o: boolean) => setOpen(o)} className="group/collapsible">
      <SidebarGroup className="py-0">
        <CollapsibleTrigger className={cn(sidebarGroupLabelClass, "group/label w-full text-sm text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground")}>
          {name}
          <ChevronRight className="ml-auto transition-transform group-data-[open]/label:rotate-90" />
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <SidebarGroupContent>
            <SidebarMenu aria-label={name}>{children}</SidebarMenu>
          </SidebarGroupContent>
        </CollapsiblePanel>
      </SidebarGroup>
    </Collapsible>
  )
}

/** New group: a page of its own at /<plugin>/details/group. Makes the group and moves the plugin into it. */
export function NewGroupPage({ plugin }: { plugin: string }) {
  const { frame } = useFrame()
  const { go } = useNav()
  const [name, setName] = React.useState("")
  const prefs = sidebarPrefs(frame)
  const item = frame.sidebar.find((s) => s.name === plugin)
  const title = item?.title ?? plugin
  const back = `/${plugin}`
  return (
    <SubPage back={{ to: back, label: title }} title={format().t("sidebar.newGroup")} description={format().t("sidebar.newGroupHint", { title })}>
      <form
        className="flex flex-col gap-6"
        onSubmit={async (e) => {
          e.preventDefault()
          const g = name.trim()
          if (!g) return
          await savePrefs({ ...prefs, made: prefs.made.includes(g) ? prefs.made : [...prefs.made, g], groups: { ...prefs.groups, [plugin]: g } })
          toast.success(format().t("sidebar.movedTo", { title, group: g }))
          go(back)
        }}
      >
        <Field>
          <FieldLabel htmlFor="group-name">{format().t("sidebar.groupName")}</FieldLabel>
          <Input id="group-name" value={name} onValueChange={(v: string) => setName(v)} placeholder={format().t("sidebar.groupPlaceholder")} maxLength={40} autoFocus />
        </Field>
        <PageFooter>
          <Button variant="outline" type="button" onClick={() => go(back)}>
            {format().t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!name.trim()}>
            {format().t("sidebar.createAndMove", { title })}
          </Button>
        </PageFooter>
      </form>
    </SubPage>
  )
}

function Plugins() {
  const { frame } = useFrame()
  const { path } = useNav()
  const at = where(path, frame.sidebar)
  const prefs = sidebarPrefs(frame)
  const [more, setMore] = React.useState(false)
  const active = (p: SidebarItem) => (at.kind === "plugin" || at.kind === "details" || at.kind === "home") && at.plugin === p.name
  const shown = frame.sidebar.filter((p) => !prefs.hidden.includes(p.name))
  const hidden = frame.sidebar.filter((p) => prefs.hidden.includes(p.name))
  const groups = [...new Set([...frame.sidebar.map((p) => groupOf(p, prefs)), ...prefs.made])]
  return (
    <>
      {groups.map((g) => {
        const list = shown.filter((p) => groupOf(p, prefs) === g)
        if (!list.length) return null
        return (
          <PluginGroup key={g} name={g}>
            {list.map((p) => (
              <PluginRow key={p.name} item={p} active={active(p)} groups={groups} prefs={prefs} />
            ))}
          </PluginGroup>
        )
      })}
      {hidden.length > 0 && (
        <SidebarGroup className="py-0 group-data-[collapsible=icon]:hidden">
          <SidebarMenu>
            {more && hidden.map((p) => <PluginRow key={p.name} item={p} active={active(p)} groups={groups} prefs={prefs} />)}
            <SidebarMenuItem>
              <SidebarMenuButton className="text-sidebar-foreground/70" aria-expanded={more} onClick={() => setMore(!more)}>
                <MoreHorizontal className="text-sidebar-foreground/70" />
                <span>{more ? format().t("frame.less") : format().t("frame.more")}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      )}
    </>
  )
}

/** You, at the bottom: shadcn's nav-user. A dot on the avatar while approvals wait; the count is in the menu. */
function NavUser() {
  const f = format()
  const { frame, signedIn } = useFrame()
  const { go } = useNav()
  const { isMobile, setOpenMobile } = useSidebar()
  const waiting = frame.approvals ?? 0
  const nav = (to: string) => {
    setOpenMobile(false)
    go(to)
  }
  const who = (dot: boolean) => (
    <>
      <span className="relative shrink-0">
        <Avatar className="h-8 w-8 rounded-lg">
          <AvatarFallback className="rounded-lg">{initials(frame.me.name)}</AvatarFallback>
        </Avatar>
        {dot && waiting > 0 && <span data-slot="approvals-dot" aria-hidden className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-destructive ring-2 ring-sidebar" />}
      </span>
      <div className="grid flex-1 text-left text-sm leading-tight">
        <span className="truncate font-medium">{frame.me.name}</span>
        <span className="truncate text-xs">{frame.me.email ?? roleName(f, frame.me.role)}</span>
      </div>
    </>
  )
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger render={<SidebarMenuButton size="lg" aria-label={waiting ? format().t("frame.youWaiting", { count: waiting }) : format().t("frame.you")} className="data-[open]:bg-sidebar-accent data-[open]:text-sidebar-accent-foreground" />}>
            {who(true)}
            <ChevronsUpDown className="ml-auto size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-(--anchor-width) min-w-56 rounded-lg" side={isMobile ? "bottom" : "right"} align="end" sideOffset={4}>
            <DropdownMenuHeader className="p-0 font-normal">
              <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">{who(false)}</div>
            </DropdownMenuHeader>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {frame.approvals !== undefined && (
                <DropdownMenuItem onClick={() => nav("/approvals")}>
                  <ShieldCheck />
                  {format().t("frame.approvals")}
                  {waiting > 0 && (
                    <span data-slot="approvals-count" className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-xs font-medium text-white tabular-nums">
                      {waiting}
                    </span>
                  )}
                </DropdownMenuItem>
              )}
              {frame.plugins && (
                <DropdownMenuItem onClick={() => nav("/plugins")}>
                  <Puzzle />
                  {format().t("frame.plugins")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onClick={() => nav("/settings")}>
                <Settings2 />
                {format().t("frame.settings")}
              </DropdownMenuItem>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => nav("/settings/help")}>
              <LifeBuoy />
              {format().t("sidebar.getHelp")}
            </DropdownMenuItem>
            {signedIn && !inChat && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => (document.getElementById("sign-out-form") as HTMLFormElement | null)?.requestSubmit()}>
                  <LogOut />
                  {format().t("frame.signOut")}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}

export function AppSidebar({ onSearch }: { onSearch: (at: HTMLElement) => void }) {
  const { path, query } = useNav()
  const { setOpenMobile } = useSidebar()
  // On a phone the open sidebar takes the page's place: going anywhere shows the page again.
  const at = `${path}?${query}`
  React.useEffect(() => setOpenMobile(false), [at])
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <BusinessHeader />
      </SidebarHeader>
      <SidebarContent>
        <QuickRow onSearch={onSearch} />
        <Plugins />
      </SidebarContent>
      <SidebarFooter>
        <NavUser />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}

