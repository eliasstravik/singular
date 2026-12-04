import * as React from "react"
import { CheckIcon } from "lucide-react"
import { Checkbox as UiCheckbox, CheckboxIndicator } from "@ui-sdk/react/checkbox"
import { cn } from "cn"

export function Checkbox({ className, ...props }: Omit<React.ComponentProps<typeof UiCheckbox>, "className" | "children"> & { className?: string }) {
  return (
    <UiCheckbox
      data-slot="checkbox"
      className={cn(
        "peer flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input shadow-xs transition-shadow outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[checked]:border-primary data-[checked]:bg-primary data-[checked]:text-primary-foreground dark:bg-input/30 dark:data-[checked]:bg-primary",
        className,
      )}
      {...props}
    >
      <CheckboxIndicator data-slot="checkbox-indicator" className="flex items-center justify-center text-current transition-none">
        <CheckIcon className="size-3.5" />
      </CheckboxIndicator>
    </UiCheckbox>
  )
}
