// Telling someone when something fails on the real one. Every failure is a line in the log (JSON, level "error"); when
// SINGULAR_ALERT_URL is set, it is also posted there as JSON (any service that takes a webhook: a chat's incoming
// webhook, an uptime service, your own). The owners and admins are mailed by the base's own failures (a backup, an
// update, the restore check), and see them in Activity.

export type Alert = { title: string; detail: string; source: string; requestId?: string }

/** Post one failure to SINGULAR_ALERT_URL, if set: never throws, never waits more than 5 seconds. */
export async function alertOut(a: Alert, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const to = env.SINGULAR_ALERT_URL
  if (!to) return false
  try {
    const r = await fetch(to, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: env.SINGULAR_PROJECT ?? "singular", at: new Date().toISOString(), text: `${a.title}: ${a.detail}`, ...a }),
      signal: AbortSignal.timeout(5000),
    })
    return r.ok
  } catch {
    return false
  }
}

/** The host SINGULAR_ALERT_URL posts to, for the vault's list of allowed hosts. */
export function alertHost(env: NodeJS.ProcessEnv = process.env): string[] {
  try {
    return env.SINGULAR_ALERT_URL ? [new URL(env.SINGULAR_ALERT_URL).host] : []
  } catch {
    return []
  }
}
