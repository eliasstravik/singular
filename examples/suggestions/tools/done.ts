// suggestions.done: mark one done (or open again).
import { tool } from "@eliasstravik/singular"

export default tool({
  does: "Edit",
  about: "Mark a suggestion done, or open again with open: true.",
  input: { type: "object", properties: { id: { type: "number" }, open: { type: "boolean" } }, required: ["id"] },
  async run(input: { id: number; open?: boolean }, ctx) {
    const row = await ctx.db.one(
      `update suggestions set state = $2, done_at = case when $2 = 'done' then now() else null end where id = $1 and state <> 'tidied' returning id, state`,
      [input.id, input.open ? "open" : "done"],
    )
    if (!row) throw new Error(`There is no suggestion ${input.id}.`)
    return row
  },
})
