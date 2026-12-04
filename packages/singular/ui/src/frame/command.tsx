import { inChat } from "@/lib/api"
// Search (Ctrl K): go to any plugin, Approvals, Plugins or a Settings section, or switch the theme. UI SDK's Command in
// a Popover under the Search button that opened it, as shadcn's combobox: no backdrop, nothing blocks the page.
import * as React from "react"
import { Monitor, Moon, Puzzle, Search, Settings2, ShieldCheck, Sun } from "lucide-react"
import { Command, CommandEmpty, CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandList, CommandSeparator } from "@ui-sdk/react/command"
import { Popover, PopoverContent, PopoverTitle } from "@ui-sdk/react/popover"
import { useShortcut } from "@ui-sdk/react/shortcuts"
import { call } from "@/lib/api"
import { useFormat } from "@/lib/format"
import { useNav } from "@/lib/router"
import { applyTheme, useFrame } from "./data"
import { PluginIcon } from "./sidebar"

const ITEM =
  "relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground"
const LABEL = "px-2 py-1.5 text-xs font-medium text-muted-foreground"

/** The Search button on screen now, for Ctrl K: the sidebar's, or the header's on a phone. */
function shownSearch(): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>("[data-search]")]
  return all.find((e) => e.offsetParent !== null) ?? null
}

export function CommandMenu({ open, anchor, onOpenChange }: { open: boolean; anchor: HTMLElement | null; onOpenChange: (o: boolean, at?: HTMLElement | null) => void }) {
  const { frame } = useFrame()
  const { go } = useNav()
  const f = useFormat()
  useShortcut("mod+k", () => onOpenChange(!open, shownSearch()), { description: f.t("frame.search") })
  const run = (v: unknown) => {
    const s = String(v)
    onOpenChange(false)
    if (s.startsWith("go:")) go(s.slice(3))
    if (s.startsWith("theme:")) {
      const t = s.slice(6)
      applyTheme(t)
      void call("ui.set_pref", { key: "theme", value: t }).catch(() => {})
    }
  }
  const item = (value: string, icon: React.ReactNode, label: string, hint?: string) => (
    <CommandItem key={value} value={value} keywords={[label, hint ?? ""]} className={ITEM}>
      {icon}
      <span>{label}</span>
      {hint && <span className="ml-auto text-xs tracking-widest text-muted-foreground">{hint}</span>}
    </CommandItem>
  )
  return (
    <Popover open={open && !!anchor} onOpenChange={(o: boolean) => onOpenChange(o, anchor)} modal={false}>
      <PopoverContent anchor={anchor ?? undefined} align="start" sideOffset={6} collisionPadding={8} className="pop z-50 w-[min(28rem,calc(100vw-1rem))] overflow-hidden rounded-lg border bg-popover p-0 text-popover-foreground shadow-md outline-none">
        <PopoverTitle className="sr-only">{f.t("frame.search")}</PopoverTitle>
        <Command onAction={run} className="flex h-full w-full flex-col overflow-hidden rounded-md">
          <div className="flex h-12 items-center gap-2 border-b px-3">
            <Search className="size-4 shrink-0 opacity-50" aria-hidden />
            <CommandInput aria-label={f.t("command.searchLabel")} placeholder={f.t("command.searchPlaceholder")} className="flex h-10 w-full rounded-md bg-transparent py-3 text-sm outline-hidden placeholder:text-muted-foreground" />
          </div>
          <CommandEmpty className="py-6 text-center text-sm empty:hidden">{f.t("command.nothingFound")}</CommandEmpty>
          <CommandList className="max-h-[300px] scroll-py-1 overflow-x-hidden overflow-y-auto p-1">
            {frame.sidebar.length > 0 && (
              <CommandGroup>
                <CommandGroupLabel className={LABEL}>{f.t("frame.plugins")}</CommandGroupLabel>
                {frame.sidebar.map((p) => item(`go:/${p.name}`, <PluginIcon item={p} />, p.title))}
              </CommandGroup>
            )}
            <CommandSeparator className="-mx-1 h-px bg-border" />
            <CommandGroup>
              <CommandGroupLabel className={LABEL}>{f.t("command.pages")}</CommandGroupLabel>
              {frame.approvals !== undefined && item("go:/approvals", <ShieldCheck />, f.t("frame.approvals"), frame.approvals ? String(frame.approvals) : undefined)}
              {frame.plugins && item("go:/plugins", <Puzzle />, f.t("frame.plugins"))}
              {!inChat && frame.mode === "dev" && frame.pluginCatalog && frame.plugins && frame.me.role !== "Guest" && item("go:/plugins?tab=browse", <Puzzle />, f.t("command.browsePlugins"))}
              {frame.settings.map((s) => item(`go:/settings/${s.id}`, <Settings2 />, f.t("command.settingsSection", { title: s.title })))}
            </CommandGroup>
            <CommandSeparator className="-mx-1 h-px bg-border" />
            <CommandGroup>
              <CommandGroupLabel className={LABEL}>{f.t("command.theme")}</CommandGroupLabel>
              {item("theme:light", <Sun />, f.t("command.light"))}
              {item("theme:dark", <Moon />, f.t("command.dark"))}
              {item("theme:system", <Monitor />, f.t("command.system"))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
