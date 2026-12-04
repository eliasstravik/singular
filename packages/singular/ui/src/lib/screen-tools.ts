// The tools a screen offers in a chat (its app tools), worked out from what it shows: every tool of its plugin the
// person may use, scoped to the screen. Where the screen was opened on one record (its input names it, like
// { id: 7 }), a tool that takes that field gets it from the screen: "edit this row" needs no id. Kept free of the page
// so it is tested on its own.

/** A plugin's tool, as Singular lists it for a screen. */
export type PluginTool = { name: string; does: string; about: string; input?: any }

/** One tool a screen offers the chat app: the MCP tool list's shape, and how the page runs it. */
export type AppTool = {
  name: string
  title?: string
  description: string
  inputSchema: any
  annotations?: Record<string, unknown>
  /** The plugin tool it runs, with the fields the screen fills in. */
  tool?: string
  bound?: Record<string, unknown>
}

/** At most this many: a chat app may drop every tool of a page that offers more. */
export const MAX_TOOLS = 64
const ASKS: Record<string, string> = { Send: "sends", Spend: "spends", Delete: "deletes" }

/** A name a chat app takes: letters, digits, dot, underscore and dash, up to 128. */
export const okName = (n: string) => /^[A-Za-z0-9_.-]{1,128}$/.test(n)

/** The fields of the screen's input that pick one record: plain values, not the answer a chat showed it with. */
export function boundFrom(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (k === "result") continue
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") out[k] = v
  }
  return out
}

/** The app tools for one open screen: its plugin's tools, scoped to the record it shows. */
export function screenTools(screen: { title: string; input?: unknown }, tools: PluginTool[]): AppTool[] {
  const on = boundFrom(screen.input)
  const out: AppTool[] = []
  for (const t of tools) {
    if (!okName(t.name)) continue
    const schema = t.input && typeof t.input === "object" && t.input.type === "object" ? structuredClone(t.input) : { type: "object", properties: {} }
    const props: Record<string, any> = (schema.properties ??= {})
    const bound: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(on)) {
      if (!(k in props)) continue
      bound[k] = v
      props[k] = { ...props[k], description: `${props[k]?.description ? `${props[k].description} ` : ""}Left out: the one on the screen (${JSON.stringify(v)}).`.trim() }
    }
    if (Array.isArray(schema.required)) {
      schema.required = schema.required.filter((r: string) => !(r in bound))
      if (!schema.required.length) delete schema.required
    }
    const ask = ASKS[t.does]
    const lines = [
      t.about.trim(),
      `On the ${screen.title} screen the person has open: it runs as them, and the screen shows the change.${Object.keys(bound).length ? ` For the one on the screen (${Object.entries(bound).map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(", ")}) unless you say otherwise.` : ""}`,
      ...(ask ? [`It ${ask}, so the person says yes first: it answers { waitingForApproval, id } and the approval card shows.`] : []),
    ]
    out.push({
      name: t.name,
      title: t.about.replace(/\.$/, "").slice(0, 80),
      description: lines.join("\n"),
      inputSchema: schema,
      annotations: { readOnlyHint: t.does === "View", destructiveHint: t.does === "Delete", openWorldHint: t.does === "Send" || t.does === "Spend" },
      tool: t.name,
      ...(Object.keys(bound).length ? { bound } : {}),
    })
    if (out.length >= MAX_TOOLS) break
  }
  return out
}

/** A tool's input as the plugin tool gets it: the screen's fields first, the caller's over them. */
export const inputFor = (t: AppTool, args: unknown) => ({ ...(t.bound ?? {}), ...(args && typeof args === "object" ? (args as object) : {}) })
