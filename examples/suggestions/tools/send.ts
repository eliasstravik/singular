// suggestions.send: drop a suggestion. Named in places.public.tools, so the public page may call it as "Someone outside".
import { tool } from "@eliasstravik/singular"

export default tool({
  does: "Edit",
  about: "Drop a suggestion in the box.",
  input: { type: "object", properties: { text: { type: "string", maxLength: 2000 } }, required: ["text"] },
  async run(input: { text: string }, ctx) {
    const text = String(input.text ?? "").trim()
    if (!text) throw new Error("Write a suggestion first.")
    const from = ctx.via === "public" ? "Someone outside" : ctx.person.name
    const row = await ctx.db.one(`insert into suggestions (text, from_whom) values ($1, $2) returning id, text, from_whom as "from", state, at`, [text.slice(0, 2000), from])
    await ctx.emit("sent", { id: row!.id })
    return row
  },
  activity: (_input, row: any) => `took a suggestion from ${row.from}`,
})
