import * as React from "react"
import { CircleIcon } from "lucide-react"
import { Radio, RadioGroup as UiGroup, RadioIndicator } from "@ui-sdk/react/radio"
import { cn } from "cn"

export function RadioGroup({ className, ...props }: Omit<React.ComponentProps<typeof UiGroup>, "className"> & { className?: string }) {
  return <UiGroup data-slot="radio-group" className={cn("grid gap-3", className)} {...props} />
}
export function RadioGroupItem({ className, ...props }: Omit<React.ComponentProps<typeof Radio>, "className" | "children"> & { className?: string }) {
  return (
    <Radio
      data-slot="radio-group-item"
      className={cn(
        "aspect-square size-4 shrink-0 rounded-full border border-input text-primary shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 dark:bg-input/30",
        className,
      )}
      {...props}
    >
      <RadioIndicator data-slot="radio-group-indicator" className="relative flex items-center justify-center">
        <CircleIcon className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 fill-primary" />
      </RadioIndicator>
    </Radio>
  )
}
