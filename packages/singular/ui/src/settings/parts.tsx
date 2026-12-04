import * as React from "react"
import { Copy } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { useFormat } from "@/lib/format"

/** A section's title and the line under it. */
export function Head({ title, sub }: { title: string; sub?: React.ReactNode }) {
  return (
    <div className="mb-5 grid gap-1">
      <h2 className="text-lg font-semibold">{title}</h2>
      {sub && <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">{sub}</p>}
    </div>
  )
}

export function Block({ title, hint, children }: { title: string; hint?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t py-6 first:border-t-0 first:pt-0">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-medium">{title}</h3>
        {hint && <p className="max-w-[65ch] text-sm text-pretty text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

export function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
      {rows.map(([k, v]) => (
        <React.Fragment key={k}>
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="min-w-0 break-words">{v}</dd>
        </React.Fragment>
      ))}
    </dl>
  )
}

export function CopyRow({ value, label }: { value: string; label?: string }) {
  const f = useFormat()
  return (
    <div className="flex w-full max-w-md min-w-0 items-center gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 truncate font-mono text-[0.8125rem]">{value}</code>
      <Button variant="ghost" size="sm" onClick={() => void copy(value, label ?? f.t("parts.copied"))}>
        <Copy />
        {f.t("parts.copy")}
      </Button>
    </div>
  )
}

export async function copy(text: string, said: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(said)
  } catch {
    toast(`${said.replace(/ copied\.?/i, "")}: ${text}`, { duration: 20000 })
  }
}
