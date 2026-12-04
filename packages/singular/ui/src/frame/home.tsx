// The front page when there is no plugin yet: what a plugin is, and the words to ask an agent for one.
import * as React from "react"
import { Copy } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useFormat } from "@/lib/format"
import { useFrame } from "./data"

const EXAMPLES = ["home.exampleInvoices", "home.exampleRooms", "home.exampleReceipts"]

export function Home() {
  const { frame } = useFrame()
  const f = useFormat()
  const START = f.t("home.start")
  const [words, setWords] = React.useState(START)
  const guest = frame.me.role === "Guest"
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold tracking-tight text-balance">{guest ? f.t("home.guestTitle", { business: frame.business }) : f.t("home.title", { business: frame.business })}</h2>
        <p className="text-base text-pretty text-muted-foreground sm:text-sm">
          {guest ? f.t("home.guestHint") : f.t("home.hint")}
        </p>
      </div>
      {!guest && (
        <>
          <Textarea name="prompt" aria-label={f.t("home.askLabel")} value={words} onChange={(e) => setWords(e.target.value)} rows={2} className="font-mono text-[0.8125rem] max-sm:text-base" />
          <ul className="flex flex-wrap gap-2">
            {EXAMPLES.map((x) => (
              <li key={x}>
                <Button variant="outline" size="sm" className="h-auto min-h-7 py-1 text-left whitespace-normal" onClick={() => setWords(f.t("home.startWith", { start: START, example: f.t(x) }))}>
                  {f.t(x)}
                </Button>
              </li>
            ))}
          </ul>
          <div>
            <Button
              variant="outline"
              disabled={words.trim().length <= START.trim().length}
              onClick={() => {
                void navigator.clipboard?.writeText(words)
                toast.success(f.t("home.copied"))
              }}
            >
              <Copy />
              {f.t("home.copy")}
            </Button>
          </div>
          <p className="text-base text-pretty text-muted-foreground sm:text-sm">{f.t("home.after")}</p>
        </>
      )}
    </div>
  )
}
