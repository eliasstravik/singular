import * as React from "react"
import { Label as UiLabel } from "@ui-sdk/react/label"
import { cn } from "cn"

export const labelClass = "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50"

export function Label({ className, ...props }: Omit<React.ComponentProps<typeof UiLabel>, "className"> & { className?: string }) {
  return <UiLabel data-slot="label" className={cn(labelClass, className)} {...props} />
}
