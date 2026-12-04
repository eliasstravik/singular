// The hand-over button: opens the agent app the person picked in Settings, You, with the words filled in, using that
// app's own link; for "Other" it only copies. In a chat it puts the words into the conversation.
import { toast } from "@/components/ui/toast"
import { inChat } from "@/lib/api"
import * as bridge from "@/lib/bridge"

export const APPS = [
  { value: "claude", label: "Claude", link: (w: string) => `https://claude.ai/new?q=${encodeURIComponent(w)}` },
  { value: "claude-code", label: "Claude Code" },
  { value: "chatgpt", label: "ChatGPT", link: (w: string) => `https://chatgpt.com/?q=${encodeURIComponent(w)}` },
  { value: "codex", label: "Codex" },
  { value: "copy", label: "Other: copy" },
] as { value: string; label: string; link?: (w: string) => string }[]

export async function handOver(words: string, app: string) {
  if (inChat) {
    try {
      await bridge.say(words)
      return
    } catch {}
  }
  const a = APPS.find((x) => x.value === app)
  try {
    await navigator.clipboard?.writeText(words)
  } catch {}
  if (a?.link && !inChat) {
    window.open(a.link(words), "_blank", "noopener")
    return
  }
  toast.success(a && a.value !== "copy" ? `Copied. Paste it into ${a.label}.` : "Copied. Paste it into your agent app.")
}
