import * as React from "react"
import { Tooltip as UiTooltip, TooltipContent as UiContent, TooltipTrigger as UiTrigger } from "@ui-sdk/react/tooltip"
import { cn } from "cn"

type C<T> = Omit<React.ComponentProps<T extends React.JSXElementConstructor<any> ? T : never>, "className"> & { className?: string }

export const Tooltip = UiTooltip
export const TooltipTrigger = UiTrigger
/** Kept for screens written for an older kit: UI SDK's tooltips need no provider. */
export function TooltipProvider({ children }: { children?: React.ReactNode; delayDuration?: number }) {
  return <>{children}</>
}
export function TooltipContent({ className, sideOffset = 4, ...props }: C<typeof UiContent>) {
  return <UiContent data-slot="tooltip-content" sideOffset={sideOffset} className={cn("pop z-50 w-fit rounded-md bg-foreground px-3 py-1.5 text-xs text-balance text-background", className)} {...props} />
}
/** A tooltip around one element: <Tip label="Search"><Button …/></Tip>. */
export function Tip({ label, side = "top", children, hidden }: { label: React.ReactNode; side?: "top" | "right" | "bottom" | "left"; children: React.ReactElement; hidden?: boolean }) {
  if (hidden) return children
  return (
    <UiTooltip>
      <UiTrigger render={children} />
      <TooltipContent side={side}>{label}</TooltipContent>
    </UiTooltip>
  )
}
