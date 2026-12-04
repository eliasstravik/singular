// A page of its own, where another app would open a pop-up: a back link, a title and the line under it, the body, and
// its buttons at the bottom. Singular has no pop-ups with a form or a yes: they look wrong in a chat's small view and
// on a phone. A form or a question gets its own address in the same tab instead, in shadcn's settings-page look
// (a heading, a muted line, a separator, then the form). A yes to something that cannot be undone is a card on that
// page with the consequence spelled out and a red button (ConfirmCard).
import * as React from "react"
import { ArrowLeft } from "lucide-react"
import { cn } from "cn"
import { Link } from "@/lib/router"

/** The top of a page of its own: a back link, its title, the line under it, and buttons to the right. */
export function PageHeader({ back, title, description, actions, className }: { back?: { to: string; label: string }; title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; className?: string }) {
  return (
    <div data-slot="page-header" className={cn("flex flex-col gap-3", className)}>
      {back && (
        <Link to={back.to} data-slot="page-back" className="inline-flex w-fit items-center gap-1.5 rounded-sm text-base text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 sm:text-sm [&_svg]:size-4">
          <ArrowLeft aria-hidden />
          {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h1 data-slot="page-title" className="text-2xl font-semibold tracking-tight text-balance [overflow-wrap:anywhere]">
            {title}
          </h1>
          {description && <p className="max-w-[65ch] text-base text-pretty text-muted-foreground sm:text-sm">{description}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  )
}

/** A page of its own: its header, then the body, at a readable width. */
export function SubPage({ back, title, description, actions, children, className }: React.ComponentProps<typeof PageHeader> & { children?: React.ReactNode }) {
  return (
    <div data-slot="sub-page" className={cn("mx-auto flex w-full max-w-2xl flex-col gap-6", className)}>
      <PageHeader back={back} title={title} description={description} actions={actions} />
      {children}
    </div>
  )
}

/** The buttons at the bottom of a page's form: the main one last; stacked on a phone, the main one on top. */
export function PageFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="page-footer" className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)} {...props} />
}

/**
 * Asking before something that cannot be undone, on the page itself: what happens, spelled out, and a red button.
 * shadcn's danger-zone card: a red edge, the title, the consequence, anything to tick or type, then the button.
 */
export function ConfirmCard({ title, description, children, action, className }: { title: React.ReactNode; description?: React.ReactNode; children?: React.ReactNode; action: React.ReactNode; className?: string }) {
  return (
    <section data-slot="confirm-card" className={cn("flex flex-col gap-4 rounded-xl border border-destructive/40 bg-card p-6 text-card-foreground shadow-sm", className)}>
      <div className="grid gap-1.5">
        <h2 className="leading-none font-semibold">{title}</h2>
        {description && <div className="max-w-[65ch] text-base text-pretty text-muted-foreground sm:text-sm">{description}</div>}
      </div>
      {children}
      <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-end">{action}</div>
    </section>
  )
}
