// A GraphQL API as tools: one per field of its Query and Mutation types, read from the API's own description of itself
// (introspection), with the service's account. A tool's input is the field's arguments, plus "select": the fields to
// get back, in GraphQL, when not the ones picked here (its plain fields, a few levels deep). A query is View; a
// mutation is Send (Delete when its name says delete or remove) until someone labels it.
import { type Does, Refusal, type Schema } from "../../src/types.ts"
import type { Listed, Send } from "../accounts/wraps.ts"

/** Asks a GraphQL API for its types: their fields, arguments and what each returns, seven levels of wrapping deep. */
const TYPE = "kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } } } }"
export const INTROSPECTION = `query Describe { __schema { queryType { name } mutationType { name } types { kind name description fields(includeDeprecated: false) { name description args { name description type { ${TYPE} } defaultValue } type { ${TYPE} } } inputFields { name description type { ${TYPE} } defaultValue } enumValues(includeDeprecated: false) { name } possibleTypes { name } } } }`

type TypeRef = { kind: string; name: string | null; ofType: TypeRef | null }
type Field = { name: string; description?: string | null; args?: { name: string; description?: string | null; type: TypeRef; defaultValue?: string | null }[]; type: TypeRef }
type FullType = { kind: string; name: string; description?: string | null; fields?: Field[] | null; inputFields?: { name: string; description?: string | null; type: TypeRef; defaultValue?: string | null }[] | null; enumValues?: { name: string }[] | null }


/** "[String!]!": a type as written in a query. */
const written = (t: TypeRef): string => (t.kind === "NON_NULL" ? `${written(t.ofType!)}!` : t.kind === "LIST" ? `[${written(t.ofType!)}]` : String(t.name))
/** The named type inside its lists and non-nulls. */
const named = (t: TypeRef): TypeRef => (t.ofType ? named(t.ofType) : t)

const toolName = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "")
    .slice(0, 60)

/** The tools a GraphQL API's description makes: one per field of Query and Mutation. */
export function toolsOfGraphql(answer: any, labels: Record<string, Does> = {}): Listed[] {
  const schema = answer?.data?.__schema ?? answer?.__schema
  if (!schema?.types) throw new Error(answer?.errors?.[0]?.message ? `it did not describe itself: ${answer.errors[0].message}` : "it did not describe itself (introspection is off?)")
  const types = new Map<string, FullType>((schema.types as FullType[]).map((t) => [t.name, t]))

  /** A JSON Schema for an argument's type: input objects three levels deep, then any object. */
  const schemaOf = (t: TypeRef, depth = 0): Schema => {
    if (t.kind === "NON_NULL") return schemaOf(t.ofType!, depth)
    if (t.kind === "LIST") return { type: "array", items: schemaOf(t.ofType!, depth) }
    const full = types.get(String(t.name))
    switch (t.name) {
      case "Int":
        return { type: "integer" }
      case "Float":
        return { type: "number" }
      case "String":
      case "ID":
        return { type: "string" }
      case "Boolean":
        return { type: "boolean" }
    }
    if (full?.kind === "ENUM") return { type: "string", enum: (full.enumValues ?? []).map((v) => v.name) }
    if (full?.kind === "INPUT_OBJECT") {
      if (depth >= 3) return { type: "object", additionalProperties: true, ...(full.description ? { description: full.description.slice(0, 300) } : {}) }
      const properties: Record<string, Schema> = {}
      const required: string[] = []
      for (const f of full.inputFields ?? []) {
        properties[f.name] = { ...schemaOf(f.type, depth + 1), ...(f.description ? { description: f.description.slice(0, 300) } : {}) }
        if (f.type.kind === "NON_NULL" && f.defaultValue == null) required.push(f.name)
      }
      return { type: "object", properties, ...(required.length ? { required } : {}) }
    }
    // A custom scalar (DateTime, JSON): whatever the API takes.
    return {}
  }

  /** The fields to get back by default: plain fields, and those of the objects below, three levels and 40 fields at most. */
  const selectOf = (t: TypeRef): string => {
    let room = 40
    const walk = (n: TypeRef, depth: number): string => {
      const full = types.get(String(named(n).name))
      if (!full || (full.kind !== "OBJECT" && full.kind !== "INTERFACE" && full.kind !== "UNION")) return ""
      if (full.kind === "UNION") return "__typename"
      const parts: string[] = []
      for (const f of full.fields ?? []) {
        if (room <= 0) break
        // A field that needs an argument is left for "select".
        if ((f.args ?? []).some((a) => a.type.kind === "NON_NULL" && a.defaultValue == null)) continue
        const inner = types.get(String(named(f.type).name))
        if (!inner || inner.kind === "SCALAR" || inner.kind === "ENUM") {
          parts.push(f.name)
          room--
        } else if (depth < 3) {
          const sub = walk(f.type, depth + 1)
          if (sub) parts.push(`${f.name} { ${sub} }`)
        }
      }
      return parts.length ? parts.join(" ") : "__typename"
    }
    const full = types.get(String(named(t).name))
    return !full || full.kind === "SCALAR" || full.kind === "ENUM" ? "" : walk(t, 1)
  }

  const tools: Listed[] = []
  const taken = new Set<string>()
  for (const op of ["query", "mutation"] as const) {
    const root = types.get(String((op === "query" ? schema.queryType : schema.mutationType)?.name ?? ""))
    for (const f of root?.fields ?? []) {
      let name = toolName(f.name)
      if (!name) continue
      if (taken.has(name)) name = `${name}_${op}`.slice(0, 60)
      if (taken.has(name)) continue
      taken.add(name)
      const properties: Record<string, Schema> = {}
      const required: string[] = []
      for (const a of f.args ?? []) {
        properties[a.name] = { ...schemaOf(a.type), ...(a.description ? { description: a.description.slice(0, 500) } : {}) }
        if (a.type.kind === "NON_NULL" && a.defaultValue == null) required.push(a.name)
      }
      const select = selectOf(f.type)
      if (select && !properties.select) properties.select = { type: "string", description: `The fields to get back, in GraphQL: "id name owner { name }". Left out: ${select.slice(0, 300)}${select.length > 300 ? "…" : ""}` }
      // A query reads; a mutation changes something, and one named for deleting deletes.
      const does: { does: Does; guessed?: true } = labels[name] ? { does: labels[name] } : op === "query" ? { does: "View" } : /(^|_)(delete|remove|destroy|purge|archive)(_|$)/.test(name) ? { does: "Delete", guessed: true } : { does: "Send", guessed: true }
      tools.push({
        name,
        remote: f.name,
        ...does,
        about: `${String(f.description ?? "").trim() || `${op === "query" ? "Read" : "Change"} ${f.name}.`} (GraphQL ${op})`.slice(0, 1000),
        input: { type: "object", properties, ...(required.length ? { required } : {}) },
        graphql: { op, field: f.name, args: (f.args ?? []).map((a) => ({ name: a.name, type: written(a.type) })), select },
      })
    }
  }
  return tools
}

/**
 * Whether a selection stays inside its field: its braces close where they open, outside strings and comments, so it
 * cannot end the field and start another operation (a mutation behind a View tool).
 */
export function selectionStaysInside(s: string): boolean {
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === "#") {
      while (i < s.length && s[i] !== "\n" && s[i] !== "\r") i++
    } else if (s.startsWith('"""', i)) {
      const end = s.indexOf('"""', i + 3)
      if (end < 0) return false
      i = end + 2
    } else if (c === '"') {
      i++
      while (i < s.length && s[i] !== '"') {
        if (s[i] === "\\") i++
        if (s[i] === "\n") return false
        i++
      }
      if (i >= s.length) return false
    } else if (c === "{") depth++
    else if (c === "}" && --depth < 0) return false
  }
  return depth === 0
}

/**
 * Run one tool of a GraphQL API: one POST with the field, its arguments as variables, and the fields to get back (on a
 * line of their own, so a comment in them ends there), named as the one operation to run.
 */
export async function callGraphql(endpoint: string, t: Listed, input: Record<string, any>, account: string, send: Send): Promise<unknown> {
  const g = t.graphql!
  // "select" is the fields to get back, unless the field has an argument of that name.
  const ownSelect = !g.args.some((a) => a.name === "select")
  const { select: asked, ...rest } = input
  const args = ownSelect ? rest : input
  const select = ownSelect && typeof asked === "string" && asked.trim() && g.select ? asked.trim() : g.select
  if (select !== g.select && !selectionStaysInside(select)) throw new Refusal("bad_input", `"select" is the fields to get back, like "id name owner { name }": its braces must close where they open.`)
  const given = g.args.filter((a) => args[a.name] !== undefined)
  const vars = given.map((a) => `$${a.name}: ${a.type}`).join(", ")
  const call = given.map((a) => `${a.name}: $${a.name}`).join(", ")
  const query = `${g.op} Call${vars ? `(${vars})` : ""} { ${g.field}${call ? `(${call})` : ""}${select ? ` { ${select}\n}` : ""} }`
  const variables = Object.fromEntries(given.map((a) => [a.name, args[a.name]]))
  const r = await send(account, endpoint, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: Buffer.from(JSON.stringify({ query, variables, operationName: "Call" })).toString("base64"),
  })
  const text = await r.text()
  let j: any
  try {
    j = JSON.parse(text)
  } catch {
    if (r.status >= 300) throw new Refusal("failed", `${new URL(endpoint).host} answered ${r.status}: ${text.slice(0, 500)}`)
    throw new Refusal("failed", `${new URL(endpoint).host} did not answer in JSON: ${text.slice(0, 200)}`)
  }
  const errors = Array.isArray(j?.errors) ? j.errors.map((e: any) => String(e?.message ?? e)).slice(0, 5) : []
  const data = j?.data?.[g.field]
  if (r.status >= 300 || (errors.length && (data === undefined || data === null))) throw new Refusal("failed", `${new URL(endpoint).host} said: ${errors.join(" · ") || `${r.status} ${text.slice(0, 300)}`}`)
  // Part of it came back: the rest's errors with it.
  return errors.length ? { data, errors } : data
}
