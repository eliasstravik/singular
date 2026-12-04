// Checks a tool's input against the JSON Schema the tool gives, with Ajv (the standard JSON Schema checker, with its
// formats), and says each problem in one plain line. One rule differs from JSON Schema's default: an object takes only
// the fields it names, unless it says `additionalProperties: true`.
import { Ajv, type ErrorObject, type ValidateFunction } from "ajv"
import addFormatsModule from "ajv-formats"
import type { Schema } from "./types.ts"

const TYPES = ["object", "string", "number", "integer", "boolean", "array", "null"]

const ajv = new Ajv({ allErrors: true, strict: false, coerceTypes: false, useDefaults: false, validateFormats: true })
;((addFormatsModule as any).default ?? addFormatsModule)(ajv)

/** Compiled checkers, by the schema object a tool gave. */
const compiled = new WeakMap<object, ValidateFunction>()

/** An object takes only the fields it names unless it says otherwise: written into a copy before Ajv compiles it. */
function closed(s: any): any {
  if (!s || typeof s !== "object") return s
  if (Array.isArray(s)) return s.map(closed)
  const out: any = {}
  for (const [k, v] of Object.entries(s)) {
    if (k === "properties" && v && typeof v === "object") out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, closed(pv)]))
    else if (k === "enum" || k === "const" || k === "default" || k === "examples") out[k] = v
    else out[k] = closed(v)
  }
  const isObject = out.type === "object" || (Array.isArray(out.type) && out.type.includes("object")) || (out.type === undefined && out.properties)
  if (isObject && out.additionalProperties === undefined) out.additionalProperties = false
  return out
}

function validator(schema: Schema): ValidateFunction {
  let v = compiled.get(schema)
  if (!v) {
    v = ajv.compile(closed(schema))
    compiled.set(schema, v)
  }
  return v
}

export function inputProblems(schema: Schema | undefined, value: unknown, at = "input"): string[] {
  if (!schema) return value === undefined || (isObject(value) && Object.keys(value).length === 0) ? [] : [`This tool takes no input.`]
  const v = validator(schema)
  if (v(value)) return []
  return plainWords(v.errors ?? [], schema, at)
}

/** Ajv's errors as plain lines: one per problem, the place first. Inside a failed oneOf/anyOf, only that one line. */
function plainWords(errors: ErrorObject[], schema: Schema, at: string): string[] {
  const choices = errors.filter((e) => e.keyword === "oneOf" || e.keyword === "anyOf").map((e) => e.schemaPath)
  const out: string[] = []
  for (const e of errors) {
    // Inside a failed oneOf/anyOf: its one line says it.
    if (choices.some((c) => e.schemaPath.startsWith(c + "/"))) continue
    const where = at + e.instancePath.split("/").slice(1).map((p) => (/^\d+$/.test(p) ? `[${p}]` : `.${p.replace(/~1/g, "/").replace(/~0/g, "~")}`)).join("")
    const p: any = e.params
    const sub = subSchema(schema, e.schemaPath)
    let line: string
    switch (e.keyword) {
      case "required":
        line = `${where}.${p.missingProperty} is missing.`
        break
      case "additionalProperties": {
        const names = Object.keys(sub?.properties ?? {})
        line = `${where}.${p.additionalProperty} is not something this tool takes${names.length ? ` (it takes: ${names.join(", ")})` : ""}.`
        break
      }
      case "type": {
        const types: string[] = String(p.type).split(",")
        line = `${where} must be ${types.map(typeWords).join(" or ")}.`
        break
      }
      case "enum":
        line = `${where} must be one of ${(p.allowedValues as unknown[]).map((x) => JSON.stringify(x)).join(", ")}.`
        break
      case "const":
        line = `${where} must be ${JSON.stringify(p.allowedValue)}.`
        break
      case "pattern":
        line = `${where} is not in the right form (it must match ${p.pattern}).`
        break
      case "format":
        line = `${where} must be ${FORMAT_WORDS[p.format] ?? `in the ${p.format} form`}.`
        break
      case "minLength":
        line = `${where} must be at least ${p.limit} character${p.limit === 1 ? "" : "s"}.`
        break
      case "maxLength":
        line = `${where} must be at most ${p.limit} characters.`
        break
      case "minimum":
      case "exclusiveMinimum":
        line = `${where} must be ${e.keyword === "minimum" ? "at least" : "more than"} ${p.limit}.`
        break
      case "maximum":
      case "exclusiveMaximum":
        line = `${where} must be ${e.keyword === "maximum" ? "at most" : "less than"} ${p.limit}.`
        break
      case "minItems":
        line = `${where} must have at least ${p.limit} item${p.limit === 1 ? "" : "s"}.`
        break
      case "maxItems":
        line = `${where} must have at most ${p.limit} items.`
        break
      case "uniqueItems":
        line = `${where} must not repeat an item (items ${p.j} and ${p.i} are the same).`
        break
      case "oneOf":
      case "anyOf": {
        const forms = ((sub as any)?.[e.keyword] as any[] | undefined)?.map(formWords).filter(Boolean) ?? []
        line = e.keyword === "oneOf" && p.passingSchemas ? `${where} fits more than one of its forms; it must fit exactly one.` : `${where} must be one of its forms${forms.length ? `: ${forms.join("; or ")}` : ""}.`
        break
      }
      default:
        line = `${where} ${e.message ?? "is not right"}.`
    }
    if (!out.includes(line)) out.push(line)
  }
  return out
}

const FORMAT_WORDS: Record<string, string> = {
  email: "an email address",
  uri: "a web address",
  url: "a web address",
  date: "a date, like 2026-12-02",
  "date-time": "a date and time, like 2026-12-02T09:30:00Z",
  time: "a time, like 09:30:00",
  uuid: "an id in the UUID form",
  ipv4: "an IPv4 address",
  ipv6: "an IPv6 address",
  hostname: "a host name",
}

/** A form of a oneOf/anyOf in words: its type, its fixed value, or its required fields. */
function formWords(s: any): string {
  if (!s || typeof s !== "object") return ""
  if (s.const !== undefined) return JSON.stringify(s.const)
  if (s.enum) return s.enum.map((x: unknown) => JSON.stringify(x)).join(" or ")
  const t = Array.isArray(s.type) ? s.type.map(typeWords).join(" or ") : s.type ? typeWords(s.type) : ""
  if (s.required?.length) return `${t || "an object"} with ${s.required.join(", ")}`
  if (s.format) return FORMAT_WORDS[s.format] ?? t
  return t
}

/** The part of the schema an error's schemaPath points at (the object holding the failed keyword). */
function subSchema(schema: any, schemaPath: string): any {
  const parts = schemaPath.replace(/^#\/?/, "").split("/").filter(Boolean).slice(0, -1)
  let s = schema
  for (const p of parts) s = s?.[decodeURIComponent(p.replace(/~1/g, "/").replace(/~0/g, "~"))]
  return s
}

/** Problems with a schema itself, for `singular check`. */
export function schemaProblems(schema: unknown, at = "input"): string[] {
  if (!isObject(schema)) return [`${at} must be a JSON Schema object.`]
  const s = schema as Schema
  const out: string[] = []
  const types = Array.isArray(s.type) ? s.type : s.type === undefined ? [] : [s.type]
  if (Array.isArray(s.type) && !s.type.length) out.push(`${at}.type is an empty list: name one type or more.`)
  for (const t of types) if (!TYPES.includes(t)) out.push(`${at}.type "${t}" is not one of ${TYPES.join(", ")} (or a list of them, like ["number", "null"]).`)
  if (s.properties) for (const [k, v] of Object.entries(s.properties)) out.push(...schemaProblems(v, `${at}.${k}`))
  if (s.items) out.push(...schemaProblems(s.items, `${at}[]`))
  if (s.required && (!Array.isArray(s.required) || s.required.some((r) => !s.properties?.[r]))) out.push(`${at}.required names a field that is not in properties.`)
  // Anything else JSON Schema would not take (a bad pattern, an unknown format): Ajv says it.
  if (!out.length && at === "input")
    try {
      ajv.compile(closed(schema))
    } catch (e: any) {
      out.push(`${at}: ${String(e?.message ?? e).split("\n")[0]}`)
    }
  return out
}

function typeWords(t: string): string {
  return ({ object: "an object", string: "text", number: "a number", integer: "a whole number", boolean: "true or false", array: "a list", null: "null" } as Record<string, string>)[t] ?? t
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}
