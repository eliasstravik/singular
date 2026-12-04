// What a plugin imports: `import { tool } from "@eliasstravik/singular"`.
import type { ChannelDef, PluginDef, ToolDef, TriggerDef } from "./types.ts"

export { brand } from "./brand.ts"
export * from "./types.ts"

/** One tool: one file in a plugin's tools/ folder, its default export. */
export function tool<I = any, O = any>(def: ToolDef<I, O>): ToolDef<I, O> {
  return def
}

/** The code of a plugin that gives something to the others (named by `main` in its manifest). */
export function plugin(def: PluginDef): PluginDef {
  return def
}

/** One trigger: one file in a plugin's triggers/ folder, its default export. */
export function trigger<I = any>(def: TriggerDef<I>): TriggerDef<I> {
  return def
}

/** One live channel: one file in a plugin's channels/ folder, its default export. */
export function channel(def: ChannelDef): ChannelDef {
  return def
}

