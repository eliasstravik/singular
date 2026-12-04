// A form field: UI SDK's Field ties its label, description and error to the control inside it.
import * as React from "react"
import { Field as UiField, FieldDescription as UiDescription, FieldError as UiError, FieldGroup as UiGroup, FieldLabel as UiLabel, FieldLegend as UiLegend, FieldSet as UiSet } from "@ui-sdk/react/field"
import { cn } from "cn"
import { labelClass } from "./label"

type C<T> = Omit<React.ComponentProps<T extends React.JSXElementConstructor<any> ? T : never>, "className"> & { className?: string }

export function FieldSet({ className, ...props }: C<typeof UiSet>) {
  return <UiSet data-slot="field-set" className={cn("flex flex-col gap-6", className)} {...props} />
}
export function FieldLegend({ className, ...props }: C<typeof UiLegend>) {
  return <UiLegend data-slot="field-legend" className={cn("mb-3 text-base font-medium", className)} {...props} />
}
export function FieldGroup({ className, ...props }: C<typeof UiGroup>) {
  return <UiGroup data-slot="field-group" className={cn("flex w-full flex-col gap-6", className)} {...props} />
}
export function Field({ className, orientation = "vertical", ...props }: C<typeof UiField> & { orientation?: "vertical" | "horizontal" }) {
  return (
    <UiField
      data-slot="field"
      data-orientation={orientation}
      className={cn("group/field flex w-full gap-2 data-[invalid]:text-destructive", orientation === "horizontal" ? "flex-row items-center [&>[data-slot=field-label]]:flex-auto" : "flex-col [&>*]:w-full", className)}
      {...props}
    />
  )
}
export function FieldLabel({ className, ...props }: C<typeof UiLabel>) {
  return <UiLabel data-slot="field-label" className={cn(labelClass, "w-fit", className)} {...props} />
}
export function FieldDescription({ className, ...props }: C<typeof UiDescription>) {
  return <UiDescription data-slot="field-description" className={cn("text-sm leading-normal font-normal text-muted-foreground [&>a]:underline [&>a]:underline-offset-4", className)} {...props} />
}
export function FieldError({ className, ...props }: C<typeof UiError>) {
  return <UiError data-slot="field-error" className={cn("text-sm font-normal text-destructive", className)} {...props} />
}
