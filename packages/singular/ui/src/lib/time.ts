import { format } from "./format"

/** When, in a few words, in the person's language: "just now", "5 minutes ago", "yesterday", "Monday", "3 Nov". */
export function ago(iso: string | undefined | null, now = Date.now()): string {
  return format().ago(iso, now)
}

export function initials(name: string): string {
  const parts = name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean)
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? parts[parts.length - 1]![0] : "")).toUpperCase()
}
