// The sidebar, built on UI SDK parts in the measure of shadcn's sidebar (the one that collapses to icons): 16rem wide,
// 3rem as icons; Ctrl/⌘ B shows or hides it. No shadcn code: the same sizes, spacing, colours and states, done with
// Tailwind on UI SDK's Button and Tooltip. On a phone (and in a chat's narrow view) it is no drawer over the page: open,
// it takes the page's place, full width, with a Close button; going anywhere closes it. Nothing with a backdrop.
import * as React from "react"
import { PanelLeftIcon, XIcon } from "lucide-react"
import { Button as UiButton } from "@ui-sdk/react/button"
import { useShortcut } from "@ui-sdk/react/shortcuts"
import { cn } from "cn"
import { useIsMobile } from "@/lib/mobile"
import { useFormat } from "@/lib/format"
import { Button } from "./button"
import { Separator } from "./separator"
import { Tip } from "./tooltip"

const KEY = "singular-sidebar"

type Ctx = { state: "expanded" | "collapsed"; open: boolean; setOpen: (o: boolean) => void; openMobile: boolean; setOpenMobile: (o: boolean) => void; isMobile: boolean; toggleSidebar: () => void }
const SidebarContext = React.createContext<Ctx | null>(null)
export function useSidebar() {
  const c = React.useContext(SidebarContext)
  if (!c) throw new Error("useSidebar is used inside a SidebarProvider.")
  return c
}

export function SidebarProvider({ defaultOpen = true, className, style, children, ...props }: React.ComponentProps<"div"> & { defaultOpen?: boolean }) {
  const isMobile = useIsMobile()
  const [openMobile, setOpenMobile] = React.useState(false)
  const [open, setOpenState] = React.useState(() => {
    try {
      const v = localStorage.getItem(KEY)
      return v === null ? defaultOpen : v === "open"
    } catch {
      return defaultOpen
    }
  })
  const setOpen = React.useCallback((o: boolean) => {
    setOpenState(o)
    try {
      localStorage.setItem(KEY, o ? "open" : "closed")
    } catch {}
  }, [])
  const toggleSidebar = React.useCallback(() => (isMobile ? setOpenMobile((o) => !o) : setOpen(!open)), [isMobile, open, setOpen])
  useShortcut("mod+b", toggleSidebar, { description: useFormat().t("kit.showHideSidebar") })
  const state = open ? "expanded" : "collapsed"
  const value = React.useMemo<Ctx>(() => ({ state, open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar }), [state, open, setOpen, isMobile, openMobile, toggleSidebar])
  return (
    <SidebarContext.Provider value={value}>
      <div
        data-slot="sidebar-wrapper"
        style={{ "--sidebar-width": "16rem", "--sidebar-width-icon": "3rem", ...style } as React.CSSProperties}
        className={cn("group/sidebar-wrapper flex min-h-svh w-full has-data-[variant=inset]:bg-sidebar", className)}
        {...props}
      >
        {children}
      </div>
    </SidebarContext.Provider>
  )
}

export function Sidebar({ side = "left", variant = "sidebar", collapsible = "icon", className, children, ...props }: React.ComponentProps<"div"> & { side?: "left" | "right"; variant?: "sidebar" | "floating" | "inset"; collapsible?: "offcanvas" | "icon" | "none" }) {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar()
  const f = useFormat()
  if (collapsible === "none")
    return (
      <div data-slot="sidebar" className={cn("flex h-full w-(--sidebar-width) flex-col bg-sidebar text-sidebar-foreground", className)} {...props}>
        {children}
      </div>
    )
  if (isMobile) {
    if (!openMobile) return null
    return (
      <nav aria-label={f.t("kit.menu")} data-sidebar="sidebar" data-slot="sidebar" data-mobile="true" className={cn("flex min-h-svh w-full flex-col bg-sidebar text-sidebar-foreground", className)}>
        <div className="flex h-12 shrink-0 items-center justify-between px-4">
          <span className="text-sm font-medium text-sidebar-foreground/70">{f.t("kit.menu")}</span>
          <Button variant="ghost" size="icon" className="size-8" aria-label={f.t("kit.closeMenu")} onClick={() => setOpenMobile(false)}>
            <XIcon />
          </Button>
        </div>
        <div className="flex flex-1 flex-col">{children}</div>
      </nav>
    )
  }
  return (
    <div className="group peer hidden text-sidebar-foreground md:block" data-state={state} data-collapsible={state === "collapsed" ? collapsible : ""} data-variant={variant} data-side={side} data-slot="sidebar">
      <div
        data-slot="sidebar-gap"
        className={cn(
          "relative w-(--sidebar-width) bg-transparent transition-[width] duration-200 ease-linear",
          "group-data-[collapsible=offcanvas]:w-0",
          variant === "floating" || variant === "inset" ? "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]" : "group-data-[collapsible=icon]:w-(--sidebar-width-icon)",
        )}
      />
      <div
        data-slot="sidebar-container"
        className={cn(
          "fixed inset-y-0 z-10 hidden h-svh w-(--sidebar-width) transition-[left,right,width] duration-200 ease-linear md:flex",
          side === "left" ? "left-0 group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]" : "right-0 group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)]",
          variant === "floating" || variant === "inset"
            ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]"
            : "group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l",
          className,
        )}
        {...props}
      >
        <div data-sidebar="sidebar" data-slot="sidebar-inner" className="flex h-full w-full flex-col bg-sidebar group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:border group-data-[variant=floating]:border-sidebar-border group-data-[variant=floating]:shadow-sm">
          {children}
        </div>
      </div>
    </div>
  )
}

export function SidebarTrigger({ className, onClick, ...props }: React.ComponentProps<typeof Button>) {
  const { toggleSidebar } = useSidebar()
  const f = useFormat()
  return (
    <Button
      data-sidebar="trigger"
      data-slot="sidebar-trigger"
      variant="ghost"
      size="icon"
      aria-label={f.t("kit.toggleSidebar")}
      className={cn("size-7", className)}
      onClick={(e: React.MouseEvent<HTMLElement>) => {
        ;(onClick as any)?.(e)
        toggleSidebar()
      }}
      {...props}
    >
      <PanelLeftIcon />
    </Button>
  )
}

export function SidebarRail({ className, ...props }: Omit<React.ComponentProps<typeof UiButton>, "className"> & { className?: string }) {
  const { toggleSidebar } = useSidebar()
  const f = useFormat()
  return (
    <UiButton
      data-sidebar="rail"
      data-slot="sidebar-rail"
      aria-label={f.t("kit.toggleSidebar")}
      tabIndex={-1}
      onClick={toggleSidebar}
      title={f.t("kit.toggleSidebar")}
      className={cn(
        "absolute inset-y-0 z-20 hidden w-4 -translate-x-1/2 transition-all ease-linear group-data-[side=left]:-right-4 group-data-[side=right]:left-0 after:absolute after:inset-y-0 after:left-1/2 after:w-[2px] hover:after:bg-sidebar-border sm:flex",
        "in-data-[side=left]:cursor-w-resize in-data-[side=right]:cursor-e-resize",
        "[[data-side=left][data-state=collapsed]_&]:cursor-e-resize [[data-side=right][data-state=collapsed]_&]:cursor-w-resize",
        "group-data-[collapsible=offcanvas]:translate-x-0 group-data-[collapsible=offcanvas]:after:left-full hover:group-data-[collapsible=offcanvas]:bg-sidebar",
        "[[data-side=left][data-collapsible=offcanvas]_&]:-right-2 [[data-side=right][data-collapsible=offcanvas]_&]:-left-2",
        className,
      )}
      {...props}
    />
  )
}

export function SidebarInset({ className, ...props }: React.ComponentProps<"main">) {
  const { isMobile, openMobile } = useSidebar()
  return (
    <main
      data-slot="sidebar-inset"
      hidden={isMobile && openMobile}
      className={cn(
        "relative flex w-full min-w-0 flex-1 flex-col bg-background",
        "md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2",
        className,
      )}
      {...props}
    />
  )
}

export function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sidebar-header" data-sidebar="header" className={cn("flex flex-col gap-2 p-2", className)} {...props} />
}
export function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sidebar-footer" data-sidebar="footer" className={cn("flex flex-col gap-2 p-2", className)} {...props} />
}
export function SidebarSeparator({ className, ...props }: React.ComponentProps<typeof Separator>) {
  return <Separator data-slot="sidebar-separator" data-sidebar="separator" className={cn("mx-2 w-auto bg-sidebar-border", className)} {...props} />
}
export function SidebarContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sidebar-content" data-sidebar="content" className={cn("flex min-h-0 flex-1 flex-col gap-2 overflow-auto group-data-[collapsible=icon]:overflow-hidden", className)} {...props} />
}
export function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sidebar-group" data-sidebar="group" className={cn("relative flex w-full min-w-0 flex-col p-2", className)} {...props} />
}
export const sidebarGroupLabelClass =
  "flex h-8 shrink-0 items-center rounded-md px-2 text-xs font-medium text-sidebar-foreground/70 ring-sidebar-ring outline-hidden transition-[margin,opacity] duration-200 ease-linear focus-visible:ring-2 [&>svg]:size-4 [&>svg]:shrink-0 group-data-[collapsible=icon]:-mt-8 group-data-[collapsible=icon]:opacity-0"
export function SidebarGroupLabel({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sidebar-group-label" data-sidebar="group-label" className={cn(sidebarGroupLabelClass, className)} {...props} />
}
export function SidebarGroupContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="sidebar-group-content" data-sidebar="group-content" className={cn("w-full text-sm", className)} {...props} />
}
export function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return <ul data-slot="sidebar-menu" data-sidebar="menu" className={cn("flex w-full min-w-0 flex-col gap-1", className)} {...props} />
}
export function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return <li data-slot="sidebar-menu-item" data-sidebar="menu-item" className={cn("group/menu-item relative", className)} {...props} />
}

const MENU_BUTTON =
  "peer/menu-button flex w-full items-center gap-2 overflow-hidden rounded-md p-2 text-left text-sm ring-sidebar-ring outline-hidden transition-[width,height,padding] group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-2! hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 active:bg-sidebar-accent active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground data-[open]:hover:bg-sidebar-accent data-[open]:hover:text-sidebar-accent-foreground [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0"
const MENU_SIZE = { default: "h-8 text-sm", sm: "h-7 text-xs", lg: "h-12 text-sm group-data-[collapsible=icon]:p-0!" }
const MENU_VARIANT = {
  default: "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
  outline: "bg-background shadow-[0_0_0_1px_var(--sidebar-border)] hover:bg-sidebar-accent hover:text-sidebar-accent-foreground hover:shadow-[0_0_0_1px_var(--sidebar-accent)]",
}
export function sidebarMenuButtonClass({ size = "default", variant = "default", className }: { size?: keyof typeof MENU_SIZE; variant?: keyof typeof MENU_VARIANT; className?: string } = {}) {
  return cn(MENU_BUTTON, MENU_VARIANT[variant], MENU_SIZE[size], className)
}

type MenuButtonProps = Omit<React.ComponentProps<typeof UiButton>, "className"> & { className?: string; isActive?: boolean; size?: keyof typeof MENU_SIZE; variant?: keyof typeof MENU_VARIANT; tooltip?: string }
/** A row of the sidebar. With `render`, it draws as that element (a link); `tooltip` shows its name while the sidebar is icons. */
export function SidebarMenuButton({ isActive = false, variant = "default", size = "default", tooltip, className, ...props }: MenuButtonProps) {
  const { isMobile, state } = useSidebar()
  const button = <UiButton data-slot="sidebar-menu-button" data-sidebar="menu-button" data-size={size} data-active={isActive} className={sidebarMenuButtonClass({ size, variant, className })} {...props} />
  if (!tooltip) return button
  return (
    <Tip label={tooltip} side="right" hidden={state !== "collapsed" || isMobile}>
      {button}
    </Tip>
  )
}

export const sidebarMenuActionClass = (showOnHover?: boolean) =>
  cn(
    "absolute top-1.5 right-1 flex aspect-square w-5 items-center justify-center rounded-md p-0 text-sidebar-foreground ring-sidebar-ring outline-hidden transition-transform peer-hover/menu-button:text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 [&>svg]:size-4 [&>svg]:shrink-0",
    "after:absolute after:-inset-2 md:after:hidden",
    "peer-data-[size=sm]/menu-button:top-1 peer-data-[size=default]/menu-button:top-1.5 peer-data-[size=lg]/menu-button:top-2.5",
    "group-data-[collapsible=icon]:hidden",
    showOnHover && "group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 peer-data-[active=true]/menu-button:text-sidebar-accent-foreground data-[open]:opacity-100 md:opacity-0",
  )

export function SidebarMenuBadge({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-menu-badge"
      data-sidebar="menu-badge"
      className={cn(
        "pointer-events-none absolute right-1 flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-xs font-medium text-sidebar-foreground tabular-nums select-none",
        "peer-hover/menu-button:text-sidebar-accent-foreground peer-data-[active=true]/menu-button:text-sidebar-accent-foreground",
        "peer-data-[size=sm]/menu-button:top-1 peer-data-[size=default]/menu-button:top-1.5 peer-data-[size=lg]/menu-button:top-2.5",
        "group-data-[collapsible=icon]:hidden",
        className,
      )}
      {...props}
    />
  )
}
