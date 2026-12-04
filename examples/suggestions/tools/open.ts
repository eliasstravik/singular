// suggestions.open: how many are open; the sidebar shows it as the count beside the page.
import { tool } from "@eliasstravik/singular"

export default tool({
  does: "View",
  about: "How many suggestions are open.",
  run: async (_input, ctx) => Number((await ctx.db.one("select count(*) as n from suggestions where state = 'open'"))!.n),
})
