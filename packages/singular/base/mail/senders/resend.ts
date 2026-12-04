// Resend: POST https://api.resend.com/emails, its key as a bearer token (resend.com/docs/api-reference/emails/send-email).
import type { Sender } from "./types.ts"

export default {
  id: "resend",
  title: "Resend",
  api: "https://api.resend.com/emails",
  header: "Authorization: Bearer {key}",
  body: (m) => ({ from: m.from, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}), headers: m.headers }),
} satisfies Sender
