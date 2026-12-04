// The sending services Mail knows by name. Another is one more small file here.
import json from "./json.ts"
import postmark from "./postmark.ts"
import resend from "./resend.ts"
import type { Sender } from "./types.ts"

export const SENDERS: Record<string, Sender> = Object.fromEntries([json, resend, postmark].map((s) => [s.id, s]))
export type { Out, Sender } from "./types.ts"
