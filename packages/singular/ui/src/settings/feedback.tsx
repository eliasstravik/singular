// Feedback on Singular: the person writes it and hands it to their agent, which files it as an issue in the repo the
// config names. The same as tools.agent.feedback, which an agent uses first. Nothing is sent from here.
import * as React from "react"
import { Copy, ExternalLink } from "lucide-react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Segmented } from "@/components/ui/tabs"
import { call } from "@/lib/api"
import { handOver } from "@/lib/handover"
import { useFrame } from "@/frame/data"
import { useFormat } from "@/lib/format"
import { Block } from "./parts"

const KINDS = { problem: "feedback.kindProblem", idea: "feedback.kindIdea", praise: "feedback.kindPraise" }

export function Feedback() {
  const { frame } = useFrame()
  const f = useFormat()
  const [text, setText] = React.useState("")
  const [kind, setKind] = React.useState("problem")
  const [busy, setBusy] = React.useState(false)
  const hand = async (copyOnly: boolean) => {
    setBusy(true)
    try {
      const r: any = await call("agent.feedback", { text, kind })
      if (copyOnly) {
        await navigator.clipboard?.writeText(r.prompt)
        toast.success(f.t("feedback.copied"))
      } else await handOver(r.prompt, frame.prefs.handover)
      setText("")
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Block title={f.t("feedback.title")} hint={f.t("feedback.hint")}>
      <div>
        <Segmented label={f.t("feedback.kind")} value={kind} onChange={setKind} options={Object.entries(KINDS).map(([value, id]) => ({ value, label: f.t(id) }))} />
      </div>
      <Textarea name="feedback" aria-label={f.t("feedback.text")} value={text} onValueChange={(x: string) => setText(x)} rows={3} placeholder={f.t("feedback.placeholder")} className="max-sm:text-base" />
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy || !text.trim()} onClick={() => void hand(false)}>
          <ExternalLink />
          {f.t("feedback.handOver")}
        </Button>
        <Button variant="outline" disabled={busy || !text.trim()} onClick={() => void hand(true)}>
          <Copy />
          {f.t("parts.copy")}
        </Button>
      </div>
    </Block>
  )
}
