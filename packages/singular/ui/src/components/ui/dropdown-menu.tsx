// A menu of actions. UI SDK's Menu, under the names a shadcn screen knows. An item's onClick runs when it is chosen.
import * as React from "react"
import { CheckIcon, ChevronRightIcon } from "lucide-react"
import { Menu, MenuCheckboxItem, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIndicator, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@ui-sdk/react/menu"
import { cn } from "cn"
import { itemClass, popupClass } from "./popup"

type C<T> = Omit<React.ComponentProps<T extends React.JSXElementConstructor<any> ? T : never>, "className"> & { className?: string }

export const DropdownMenu = Menu
export const DropdownMenuTrigger = MenuTrigger
export const DropdownMenuSub = MenuSub

export function DropdownMenuContent({ className, sideOffset = 4, ...props }: C<typeof MenuContent>) {
  return <MenuContent data-slot="dropdown-menu-content" sideOffset={sideOffset} className={cn(popupClass, "max-h-(--available-height) min-w-[8rem] overflow-x-hidden overflow-y-auto", className)} {...props} />
}
export function DropdownMenuGroup(props: C<typeof MenuGroup>) {
  return <MenuGroup data-slot="dropdown-menu-group" {...props} />
}
type ItemProps = Omit<C<typeof MenuItem>, "onClick"> & { inset?: boolean; variant?: "default" | "destructive"; onClick?: () => void }
export function DropdownMenuItem({ className, inset, variant = "default", onClick, onSelect, ...props }: ItemProps) {
  return (
    <MenuItem
      data-slot="dropdown-menu-item"
      data-inset={inset || undefined}
      data-variant={variant}
      destructive={variant === "destructive"}
      onSelect={(...a: any[]) => {
        ;(onSelect as any)?.(...a)
        onClick?.()
      }}
      className={cn(
        itemClass,
        "data-[inset]:pl-8 data-[variant=destructive]:text-destructive data-[variant=destructive]:data-[highlighted]:bg-destructive/10 data-[variant=destructive]:data-[highlighted]:text-destructive dark:data-[variant=destructive]:data-[highlighted]:bg-destructive/20 data-[variant=destructive]:*:[svg]:!text-destructive",
        className,
      )}
      {...props}
    />
  )
}
export function DropdownMenuCheckboxItem({ className, children, ...props }: C<typeof MenuCheckboxItem>) {
  return (
    <MenuCheckboxItem data-slot="dropdown-menu-checkbox-item" className={cn(itemClass, "pl-8", className)} {...props}>
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <MenuItemIndicator>
          <CheckIcon className="size-4" />
        </MenuItemIndicator>
      </span>
      {children as React.ReactNode}
    </MenuCheckboxItem>
  )
}
export function DropdownMenuLabel({ className, inset, ...props }: C<typeof MenuGroupLabel> & { inset?: boolean }) {
  return <MenuGroupLabel data-slot="dropdown-menu-label" data-inset={inset || undefined} className={cn("px-2 py-1.5 text-sm font-medium data-[inset]:pl-8", className)} {...props} />
}
/** Text at the top of a menu that is not an item (who you are, say). */
export function DropdownMenuHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dropdown-menu-header" className={cn("px-2 py-1.5 text-sm font-medium", className)} {...props} />
}
export function DropdownMenuSeparator({ className, ...props }: C<typeof MenuSeparator>) {
  return <MenuSeparator data-slot="dropdown-menu-separator" className={cn("-mx-1 my-1 h-px bg-border", className)} {...props} />
}
export function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="dropdown-menu-shortcut" className={cn("ml-auto text-xs tracking-widest text-muted-foreground", className)} {...props} />
}
export function DropdownMenuSubTrigger({ className, inset, children, ...props }: C<typeof MenuSubTrigger> & { inset?: boolean }) {
  return (
    <MenuSubTrigger data-slot="dropdown-menu-sub-trigger" data-inset={inset || undefined} className={cn(itemClass, "data-[open]:bg-accent data-[open]:text-accent-foreground data-[inset]:pl-8", className)} {...props}>
      {children as React.ReactNode}
      <ChevronRightIcon className="ml-auto size-4" />
    </MenuSubTrigger>
  )
}
export function DropdownMenuSubContent({ className, ...props }: C<typeof MenuSubContent>) {
  return <MenuSubContent data-slot="dropdown-menu-sub-content" className={cn(popupClass, "min-w-[8rem] shadow-lg", className)} {...props} />
}
