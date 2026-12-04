// Tabs: UI SDK's Tabs (roving focus, arrow keys), in shadcn's look.
import * as React from "react"
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control"
import { Tabs as UiTabs, TabsList as UiList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs"
import { cn } from "cn"

type C<T> = Omit<React.ComponentProps<T extends React.JSXElementConstructor<any> ? T : never>, "className"> & { className?: string }

export function Tabs({ className, ...props }: C<typeof UiTabs>) {
  return <UiTabs data-slot="tabs" className={cn("flex flex-col gap-2", className)} {...props} />
}
export const tabsListClass = "inline-flex h-9 w-fit max-w-full items-center justify-center overflow-x-auto rounded-lg bg-muted p-[3px] text-muted-foreground"
export const tabClass =
  "inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-sm font-medium whitespace-nowrap text-foreground transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[selected]:bg-background data-[selected]:shadow-sm dark:text-muted-foreground dark:data-[selected]:border-input dark:data-[selected]:bg-input/30 dark:data-[selected]:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
export function TabsList({ className, ...props }: C<typeof UiList>) {
  return <UiList data-slot="tabs-list" className={cn(tabsListClass, className)} {...props} />
}
export function TabsTrigger({ className, ...props }: C<typeof TabsTab>) {
  return <TabsTab data-slot="tabs-trigger" className={cn(tabClass, className)} {...props} />
}
export function TabsContent({ className, ...props }: C<typeof TabsPanel>) {
  return <TabsPanel data-slot="tabs-content" className={cn("flex-1 outline-none", className)} {...props} />
}

type Opt = { value: string; label: React.ReactNode; count?: number }

/** A row of tabs that switches a view, with an optional count on each. */
export function ViewTabs({ value, onChange, options, label, stretch }: { value: string; onChange: (v: string) => void; options: Opt[]; label: string; stretch?: boolean }) {
  return (
    <UiTabs value={value} onValueChange={(v: unknown) => onChange(String(v))}>
      <UiList aria-label={label} className={cn(tabsListClass, stretch && "flex w-full")}>
        {options.map((o) => (
          <TabsTab key={o.value} value={o.value} className={cn(tabClass, "px-3")}>
            {o.label}
            {o.count ? <span className="text-muted-foreground tabular-nums">{o.count}</span> : null}
          </TabsTab>
        ))}
      </UiList>
    </UiTabs>
  )
}

/** Pick one of a few options. UI SDK SegmentedControl (a radio group with one tab stop). */
export function Segmented({ value, onChange, options, label }: { value: string; onChange: (v: string) => void; options: Opt[]; label: string }) {
  return (
    <SegmentedControl aria-label={label} value={value} onValueChange={(v: unknown) => v != null && onChange(String(v))} className={cn(tabsListClass, "gap-0.5")}>
      {options.map((o) => (
        <SegmentedControlItem key={o.value} value={o.value} className={cn(tabClass, "px-3 data-[checked]:bg-background data-[checked]:shadow-sm dark:data-[checked]:border-input dark:data-[checked]:bg-input/30 dark:data-[checked]:text-foreground")}>
          {o.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  )
}
