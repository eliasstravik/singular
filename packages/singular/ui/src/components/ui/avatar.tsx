import * as React from "react"
import { Avatar as UiAvatar, AvatarFallback as UiFallback, AvatarImage as UiImage } from "@ui-sdk/react/avatar"
import { cn } from "cn"

type C<T> = Omit<React.ComponentProps<T extends React.JSXElementConstructor<any> ? T : never>, "className"> & { className?: string }

export function Avatar({ className, ...props }: C<typeof UiAvatar>) {
  return <UiAvatar data-slot="avatar" className={cn("relative flex size-8 shrink-0 overflow-hidden rounded-full", className)} {...props} />
}
export function AvatarImage({ className, ...props }: C<typeof UiImage>) {
  return <UiImage data-slot="avatar-image" className={cn("aspect-square size-full object-cover", className)} {...props} />
}
export function AvatarFallback({ className, ...props }: C<typeof UiFallback>) {
  return <UiFallback data-slot="avatar-fallback" className={cn("flex size-full items-center justify-center rounded-full bg-muted text-xs", className)} {...props} />
}
