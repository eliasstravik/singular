// suggestions.tidy: every Monday at 07:00, done suggestions older than 30 days leave the list (they stay in the table).
import { trigger } from "@eliasstravik/singular"

export default trigger({
  title: "Tidy away old done suggestions",
  on: { schedule: "0 7 * * 1" },
  does: "Edit",
  about: "hides done suggestions after 30 days",
  async run(job, ctx) {
    const tidied = await job.step("tidy", () => ctx.db.query("update suggestions set state = 'tidied' where state = 'done' and done_at < now() - interval '30 days' returning id"))
    return tidied.length ? `${tidied.length} tidied away` : "nothing to tidy"
  },
})
