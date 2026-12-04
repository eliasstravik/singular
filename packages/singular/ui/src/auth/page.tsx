// The pages a person meets before they are in: sign in, the second step, an invitation, the owner link, an old
// link, letting an agent in. Each is plain data from Singular; the form posts as a plain form.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "cn"
import { useFormat } from "@/lib/format"

type Field = { name: string; label: string; type?: string; value?: string; checked?: boolean; readonly?: boolean; required?: boolean; autocomplete?: string; minlength?: number; code?: boolean; autofocus?: boolean }
type PageButton = { action: string; label: string; hidden?: Record<string, string>; outline?: boolean; danger?: boolean }
export type PageState = {
  title: string
  mark?: string
  lead?: string
  error?: string
  form?: { action: string; hidden?: Record<string, string>; fields: Field[]; buttons: { label: string; name?: string; value?: string; outline?: boolean }[] }
  qr?: { svg: string; key: string }
  foot?: string
  link?: { href: string; label: string }
  alt?: { href: string; label: string }[]
  back?: { href: string; label: string }
  sections?: { title: string; rows: { title: string; sub?: string; button?: PageButton }[]; empty?: string }[]
  buttons?: PageButton[]
  script?: string
}

/** A button that posts a small form of its own. */
function PostButton({ b, className }: { b: PageButton; className?: string }) {
  return (
    <form method="post" action={b.action} className={className}>
      {Object.entries(b.hidden ?? {}).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <Button type="submit" variant={b.danger ? "destructive" : b.outline ? "outline" : "default"} className="w-full">
        {b.label}
      </Button>
    </form>
  )
}

const T = "text-base text-pretty sm:text-sm"

export function AuthPage({ page }: { page: PageState }) {
  const fmt = useFormat()
  React.useEffect(() => {
    document.title = page.title
  }, [page.title])
  React.useEffect(() => {
    if (!page.script || !page.script.startsWith("/") || page.script.startsWith("//")) return
    const s = document.createElement("script")
    s.src = page.script
    document.body.appendChild(s)
    return () => s.remove()
  }, [page.script])
  const f = page.form
  return (
    <div className="flex min-h-dvh flex-col items-center bg-background px-4 py-8 sm:pt-[12vh]">
      <main className={cn("flex w-full flex-col gap-6", page.sections?.length ? "max-w-md" : "max-w-xs")}>
        {page.back && (
          <a href={page.back.href} className={cn(T, "text-muted-foreground hover:text-foreground")}>
            ← {page.back.label}
          </a>
        )}
        <div className="flex flex-col items-center gap-3 text-center">
          {page.mark && <span className="flex size-9 items-center justify-center rounded-lg bg-primary text-base font-semibold text-primary-foreground">{page.mark.trim()[0]?.toUpperCase()}</span>}
          <h1 className="text-xl font-semibold tracking-tight text-balance">{page.title}</h1>
          {page.lead && <p className={cn(T, "text-muted-foreground")}>{page.lead}</p>}
        </div>
        {page.error && (
          <p role="alert" className={cn(T, "text-center text-destructive")}>
            {page.error}
          </p>
        )}
        {f && (
          <form method="post" action={f.action} className={cn("flex flex-col gap-3", page.qr && "items-center")}>
            {Object.entries(f.hidden ?? {}).map(([k, v]) => (
              <input key={k} type="hidden" name={k} value={v} />
            ))}
            {page.qr && (
              <>
                <div role="img" aria-label={fmt.t("auth.codeToScan")} className="size-36 overflow-hidden rounded-lg border bg-white p-1.5 [&_svg]:block [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: page.qr.svg }} />
                <p className="text-center font-mono text-[0.8125rem] break-all text-muted-foreground">{fmt.t("auth.orTypeKey", { key: page.qr.key })}</p>
              </>
            )}
            {f.fields.map((x) =>
              x.type === "checkbox" ? (
                <label key={x.name} className={cn(T, "flex items-start gap-2 text-left")}>
                  <input type="checkbox" name={x.name} value="yes" defaultChecked={x.checked} required={x.required} className="mt-1 size-4 accent-primary" />
                  <span>{x.label}</span>
                </label>
              ) : (
              <Input
                key={x.name}
                name={x.name}
                type={x.type ?? "text"}
                aria-label={x.label}
                placeholder={x.code ? "000000" : x.label}
                defaultValue={x.value}
                readOnly={x.readonly}
                required={x.required}
                autoComplete={x.autocomplete}
                minLength={x.minlength}
                autoFocus={x.autofocus}
                {...(x.code ? { inputMode: "numeric" as const, pattern: "[0-9 ]*", maxLength: 7 } : {})}
                className={cn("max-sm:text-base", x.code && "text-center tracking-widest tabular-nums", page.qr && "w-full", x.readonly && "text-muted-foreground")}
              />
              ),
            )}
            <div className={cn("flex gap-2", page.qr && "w-full")}>
              {f.buttons.map((b) => (
                <Button key={b.label} type="submit" variant={b.outline ? "outline" : "default"} name={b.name} value={b.value} className="flex-1">
                  {b.label}
                </Button>
              ))}
            </div>
            {page.foot && <p className={cn(T, "text-center text-muted-foreground")}>{page.foot}</p>}
            {!!page.alt?.length && (
              <div className="flex flex-col gap-2 border-t pt-4">
                {page.alt.map((a) => (
                  <Button key={a.href} variant="outline" render={<a href={a.href} />}>
                    {a.label}
                  </Button>
                ))}
              </div>
            )}
          </form>
        )}
        {page.sections?.map((sec) => (
          <section key={sec.title} className="flex flex-col gap-3 rounded-xl border p-4">
            <h2 className="text-sm font-medium">{sec.title}</h2>
            {sec.rows.length ? (
              sec.rows.map((r, i) => (
                <div key={i} className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className={cn(T, "truncate")}>{r.title}</div>
                    {r.sub && <div className={cn(T, "text-muted-foreground")}>{r.sub}</div>}
                  </div>
                  {r.button && <PostButton b={r.button} className="flex-none" />}
                </div>
              ))
            ) : (
              <p className={cn(T, "text-muted-foreground")}>{sec.empty ?? fmt.t("auth.nothingYet")}</p>
            )}
          </section>
        ))}
        {page.buttons?.map((b) => <PostButton key={b.action + b.label} b={b} />)}
        {!f && page.foot && <p className={cn(T, "text-center text-muted-foreground")}>{page.foot}</p>}
        {page.link && <Button variant="outline" render={<a href={page.link.href} />}>{page.link.label}</Button>}
      </main>
    </div>
  )
}
