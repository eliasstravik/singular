// The page /suggestions: the open ones, each with Done and Delete; in a chat, the same screen with at most five rows.
// In a chat it offers its plugin's tools to the agent by itself, and one of its own: filter, which only the screen
// can do (the agent narrows what the person sees).
import { useState } from "react"
import { Badge, Button, call, Empty, EmptyDescription, EmptyHeader, EmptyTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, toast, useAppTool, usePluginFormat, useScreen, useTool } from "@eliasstravik/singular/kit"

type Suggestion = { id: number; text: string; from: string; state: string; at: string }

export default function List() {
  const { input, plugin } = useScreen()
  const f = usePluginFormat(plugin)
  const live = useTool<Suggestion[]>("suggestions.list", {})
  // In a chat, the agent's own call is the answer to show.
  const all = ((input as any)?.result as Suggestion[] | undefined) ?? live.data ?? []
  const [words, setWords] = useState("")
  const rows = words ? all.filter((s) => s.text.toLowerCase().includes(words.toLowerCase())) : all
  useAppTool(
    "filter",
    { description: "Show only the suggestions whose text has these words (empty: all of them again).", input: { type: "object", properties: { words: { type: "string" } } } },
    ({ words }: { words?: string }) => {
      setWords(words ?? "")
      const w = (words ?? "").toLowerCase()
      return { showing: all.filter((s) => s.text.toLowerCase().includes(w)).length, of: all.length }
    },
  )
  const act = async (tool: string, id: number, said: string) => {
    try {
      await call(tool, { id })
      toast.success(said)
      live.reload()
    } catch (e: any) {
      toast.error(e.message)
    }
  }
  if (!live.loading && !all.length)
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>{f.t("suggestions.noneOpen")}</EmptyTitle>
          <EmptyDescription>{f.t("suggestions.noneOpenHint")}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  return (
    <>
      {words && (
        <p className="pb-2 text-sm text-muted-foreground">
          {f.t("suggestions.filtered", { shown: rows.length, all: all.length, words })}{" "}
          <button type="button" className="underline underline-offset-4" onClick={() => setWords("")}>
            {f.t("suggestions.showAll")}
          </button>
        </p>
      )}
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{f.t("suggestions.suggestion")}</TableHead>
          <TableHead className="w-0" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((s) => (
          <TableRow key={s.id}>
            <TableCell className="whitespace-normal">
              <div>{s.text}</div>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                {s.from === "Someone outside" ? <Badge variant="outline">{s.from}</Badge> : s.from}
                <span className="whitespace-nowrap">{new Date(s.at).toLocaleDateString()}</span>
              </div>
            </TableCell>
            <TableCell>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={() => act("suggestions.done", s.id, f.t("suggestions.markedDone"))}>
                  {f.t("suggestions.done")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => confirm(f.t("suggestions.deleteConfirm")) && act("suggestions.remove", s.id, f.t("suggestions.deleted"))}>
                  {f.t("suggestions.delete")}
                </Button>
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
    </>
  )
}
