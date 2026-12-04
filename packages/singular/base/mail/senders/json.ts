// Any service that takes Mail's own shape: { from, to: [..], subject, text, html, headers }, its key as a bearer token.
import type { Sender } from "./types.ts"

export default {
  id: "json",
  title: "Any service (Mail's own JSON)",
  api: "",
  header: "Authorization: Bearer {key}",
  body: (m) => ({ from: m.from, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}), headers: m.headers }),
} satisfies Sender
