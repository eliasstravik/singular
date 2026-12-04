import * as React from "react"
import { Separator as UiSeparator } from "@ui-sdk/react/separator"
import { cn } from "cn"

export function Separator({ className, orientation = "horizontal", ...props }: Omit<React.ComponentProps<typeof UiSeparator>, "className"> & { className?: string }) {
  return <UiSeparator data-slot="separator" orientation={orientation} className={cn("shrink-0 bg-border data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px", className)} {...props} />
}
