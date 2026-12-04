import * as React from "react"
import { Popover as UiPopover, PopoverClose as UiClose, PopoverContent as UiContent, PopoverDescription as UiDescription, PopoverTitle as UiTitle, PopoverTrigger as UiTrigger } from "@ui-sdk/react/popover"
import { cn } from "cn"

type C<T> = Omit<React.ComponentProps<T extends React.JSXElementConstructor<any> ? T : never>, "className"> & { className?: string }

export const Popover = UiPopover
export const PopoverTrigger = UiTrigger
export const PopoverClose = UiClose
export function PopoverContent({ className, align = "center", sideOffset = 4, ...props }: C<typeof UiContent>) {
  return <UiContent data-slot="popover-content" align={align} sideOffset={sideOffset} className={cn("pop z-50 w-72 rounded-md border bg-popover p-4 text-popover-foreground shadow-md outline-hidden", className)} {...props} />
}
export function PopoverTitle({ className, ...props }: C<typeof UiTitle>) {
  return <UiTitle data-slot="popover-title" className={cn("font-medium", className)} {...props} />
}
export function PopoverDescription({ className, ...props }: C<typeof UiDescription>) {
  return <UiDescription data-slot="popover-description" className={cn("text-sm text-muted-foreground", className)} {...props} />
}
