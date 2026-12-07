// A tool's question mid-call (ctx.ask), on the page itself: a small card with its form, above what the page shows,
// never a pop-up. Answer runs the call again with it; Skip lets the call fail. lib/api.ts holds what waits.
import * as React from "react"
import { CheckIcon as IconCheck, XIcon as IconX } from "lucide-react"
import { cn } from "cn"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { onQuestions, type Question } from "@/lib/api"
import { useFormat } from "@/lib/format"

/** Every question that waits for the person's answer, newest last. Nothing when none waits. */
export function Questions({ className }: { className?: string }) {
  const [list, setList] = React.useState<Question[]>([])
  React.useEffect(() => onQuestions((q) => setList([...q])), [])
  if (!list.length) return null
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      {list.map((q) => (
        <QuestionCard key={q.id} q={q} />
      ))}
    </div>
  )
}

function QuestionCard({ q }: { q: Question }) {
  const t = useFormat().t
  const [values, setValues] = React.useState<Record<string, string>>({})
  const set = (n: string, v: string) => setValues((x) => ({ ...x, [n]: v }))
  const missing = q.fields.some((f) => f.required !== false && !(values[f.name] ?? "").trim())
  return (
    <section data-slot="question-card" className="flex flex-col gap-4 rounded-xl border bg-card p-4 text-card-foreground shadow-sm" aria-label={q.question}>
      <header className="flex flex-col gap-1">
        <p className="text-xs text-muted-foreground">{t("question.asks", { tool: q.tool })}</p>
        <h2 className="text-base font-medium">{q.question}</h2>
      </header>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!missing) q.answer(values)
        }}
      >
        {q.fields.map((f) => (
          <div key={f.name} className="flex flex-col gap-1.5">
            <label htmlFor={`q-${q.id}-${f.name}`} className="text-sm font-medium">
              {f.label}
            </label>
            {f.kind === "choice" && f.options?.length ? (
              <div role="radiogroup" aria-label={f.label} className="flex flex-wrap gap-2">
                {f.options.map((o) => (
                  <Button key={o} type="button" size="sm" variant={values[f.name] === o ? "default" : "outline"} aria-pressed={values[f.name] === o} onClick={() => set(f.name, o)}>
                    {o}
                  </Button>
                ))}
              </div>
            ) : (
              <Input id={`q-${q.id}-${f.name}`} inputMode={f.kind === "number" ? "decimal" : undefined} value={values[f.name] ?? ""} onChange={(e) => set(f.name, e.target.value)} autoComplete="off" className="max-sm:text-base" />
            )}
          </div>
        ))}
        <footer className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={() => q.answer(null)}>
            <IconX />
            {t("question.skip")}
          </Button>
          <Button type="submit" disabled={missing}>
            <IconCheck />
            {t("question.answer")}
          </Button>
        </footer>
      </form>
    </section>
  )
}
