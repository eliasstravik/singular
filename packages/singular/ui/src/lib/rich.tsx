// A message with elements in it (a link, a bold word, a code snippet): f.t gives words only, so each element goes in as
// a mark in its place in the sentence and comes back out as itself. The sentence stays one message, in one order a
// translation may change.
import * as React from "react"
import type { Format } from "./format"

/** f.t(id, values) with parts that are elements: withParts(f, "agents.addHint", { name }, { link: <a href="…">{f.t("agents.here")}</a> }). */
export function withParts(f: Format, id: string, values: Record<string, unknown>, parts: Record<string, React.ReactNode>): React.ReactNode {
  const marks = Object.fromEntries(Object.keys(parts).map((k) => [k, `\u0001${k}\u0001`]))
  const pieces = f.t(id, { ...values, ...marks }).split(/\u0001(\w+)\u0001/)
  return pieces.map((p, i) => <React.Fragment key={i}>{i % 2 ? parts[p] : p}</React.Fragment>)
}
