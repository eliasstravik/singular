// The public page /p/suggestions: anyone with the link drops a suggestion. It may call only suggestions.send. A
// visitor reads none of the business's tools, so the page's words come straight from the plugin's own message file.
import { Button, call, Label, Textarea, toast } from "@eliasstravik/singular/kit"
import { useState } from "react"
import words from "../messages/en.json"

const t = (id: keyof typeof words) => words[id]

export default function Box() {
  const [text, setText] = useState("")
  const [sent, setSent] = useState(false)
  if (sent)
    return (
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold">{t("suggestions.thanks")}</h1>
        <p className="text-muted-foreground">{t("suggestions.inTheBox")}</p>
        <Button variant="outline" className="self-start" onClick={() => (setText(""), setSent(false))}>
          {t("suggestions.sendAnother")}
        </Button>
      </div>
    )
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault()
        try {
          await call("suggestions.send", { text })
          setSent(true)
        } catch (err: any) {
          toast.error(err.message)
        }
      }}
    >
      <h1 className="text-xl font-semibold">{t("suggestions.box")}</h1>
      <Label htmlFor="text">{t("suggestions.question")}</Label>
      <Textarea id="text" value={text} maxLength={2000} rows={5} onChange={(e) => setText(e.target.value)} />
      <Button type="submit" className="self-start" disabled={!text.trim()}>
        {t("suggestions.send")}
      </Button>
    </form>
  )
}
