// suggestions.list: the open suggestions, newest first (with done ones too when asked).
import { tool } from "@eliasstravik/singular"

export default tool({
  does: "View",
  about: "The open suggestions, newest first. With done: true, the done ones too.",
  input: { type: "object", properties: { done: { type: "boolean" } } },
  run: (input: { done?: boolean }, ctx) =>
    ctx.db.query(`select id, text, from_whom as "from", state, at from suggestions where state = 'open' ${input?.done ? "or state = 'done'" : ""} order by at desc limit 200`),
})
