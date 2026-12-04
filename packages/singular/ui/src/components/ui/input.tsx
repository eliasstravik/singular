import * as React from "react"
import { Input as UiInput } from "@ui-sdk/react/input"
import { cn } from "cn"

export const inputClass =
  "flex h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-base shadow-xs transition-[color,box-shadow] outline-none selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40"

/** A one-line text field. UI SDK Input: `onChange` gets the event, `onValueChange` the text. */
export function Input({ className, ...props }: Omit<React.ComponentProps<typeof UiInput>, "className"> & { className?: string }) {
  return <UiInput data-slot="input" className={cn(inputClass, className)} {...props} />
}
