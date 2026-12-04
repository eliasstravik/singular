// suggestions.remove: delete one for good. A Delete tool: when an agent calls it, its person says yes first.
import { tool } from "@eliasstravik/singular"

export default tool({
  does: "Delete",
  about: "Delete a suggestion for good.",
  input: { type: "object", properties: { id: { type: "number" } }, required: ["id"] },
  async run(input: { id: number }, ctx) {
    const gone = await ctx.db.query("delete from suggestions where id = $1 returning id", [input.id])
    if (!gone.length) throw new Error(`There is no suggestion ${input.id}.`)
    return { removed: input.id }
  },
})
