// Pick one from a list. UI SDK Select: `value`, `onValueChange`; each item has a value and a label.
import * as React from "react"
import { CheckIcon, ChevronDownIcon } from "lucide-react"
import { Select as UiSelect, SelectContent as UiContent, SelectGroup as UiGroup, SelectGroupLabel, SelectItem as UiItem, SelectItemIndicator, SelectSeparator as UiSeparator, SelectTrigger as UiTrigger, SelectValue as UiValue } from "@ui-sdk/react/select"
import { cn } from "cn"
import { popupClass } from "./popup"

type C<T> = Omit<React.ComponentProps<T extends React.JSXElementConstructor<any> ? T : never>, "className"> & { className?: string }

export const Select = UiSelect
export function SelectGroup(props: C<typeof UiGroup>) {
  return <UiGroup data-slot="select-group" {...props} />
}
export function SelectValue({ className, ...props }: C<typeof UiValue>) {
  return <UiValue data-slot="select-value" className={cn("line-clamp-1 flex items-center gap-2 data-[placeholder]:text-muted-foreground", className)} {...props} />
}
export function SelectTrigger({ className, size = "default", children, ...props }: C<typeof UiTrigger> & { size?: "sm" | "default" }) {
  return (
    <UiTrigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "flex w-fit items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive data-[size=default]:h-9 data-[size=sm]:h-8 dark:bg-input/30 dark:hover:bg-input/50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        className,
      )}
      {...props}
    >
      {(children as React.ReactNode) ?? <SelectValue />}
      <ChevronDownIcon className="size-4 opacity-50" aria-hidden />
    </UiTrigger>
  )
}
export function SelectContent({ className, sideOffset = 4, align = "start", ...props }: C<typeof UiContent>) {
  return <UiContent data-slot="select-content" sideOffset={sideOffset} align={align} className={cn(popupClass, "max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto", className)} {...props} />
}
export function SelectLabel({ className, ...props }: C<typeof SelectGroupLabel>) {
  return <SelectGroupLabel data-slot="select-label" className={cn("px-2 py-1.5 text-xs text-muted-foreground", className)} {...props} />
}
export function SelectItem({ className, children, ...props }: C<typeof UiItem>) {
  return (
    <UiItem
      data-slot="select-item"
      className={cn(
        "relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    >
      <span className="absolute right-2 flex size-3.5 items-center justify-center">
        <SelectItemIndicator>
          <CheckIcon className="size-4" />
        </SelectItemIndicator>
      </span>
      {children as React.ReactNode}
    </UiItem>
  )
}
export function SelectSeparator({ className, ...props }: C<typeof UiSeparator>) {
  return <UiSeparator data-slot="select-separator" className={cn("pointer-events-none -mx-1 my-1 h-px bg-border", className)} {...props} />
}
