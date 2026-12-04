// Postmark: POST https://api.postmarkapp.com/email, its server token in X-Postmark-Server-Token
// (postmarkapp.com/developer/api/email-api). Headers go as a list of { Name, Value }.
import type { Sender } from "./types.ts"

export default {
  id: "postmark",
  title: "Postmark",
  api: "https://api.postmarkapp.com/email",
  header: "X-Postmark-Server-Token: {key}",
  body: (m) => ({
    From: m.from,
    To: m.to,
    Subject: m.subject,
    TextBody: m.text,
    ...(m.html ? { HtmlBody: m.html } : {}),
    Headers: Object.entries(m.headers).map(([Name, Value]) => ({ Name, Value })),
    MessageStream: "outbound",
  }),
} satisfies Sender
