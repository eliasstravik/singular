// The HTTP door's description: OpenAPI 3.1, made from the tools' own schemas, never written by hand. A tool's input
// schema drops in unchanged (OpenAPI 3.1 schemas are JSON Schema); so does what it answers, when it says (output).
import type { Schema, ToolInfo } from "../../src/types.ts"

/** The path one tool answers at. */
export const toolPath = (name: string) => {
  const dot = name.indexOf(".")
  return `/api/v1/tools/${name.slice(0, dot)}/${name.slice(dot + 1)}`
}

/** An operation id a generator can make a function of: notes_add. */
const opId = (name: string) => name.replace(/[^A-Za-z0-9]+/g, "_")

const PROBLEM = {
  description: "Why it did not run, as problem details (RFC 9457).",
  content: { "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } } },
}

export function describe(o: { title: string; version: string; address: string; tools: ToolInfo[]; approvals?: boolean }) {
  const paths: Record<string, unknown> = {}
  for (const t of [...o.tools].sort((a, b) => a.name.localeCompare(b.name))) {
    const input: Schema = t.input ?? { type: "object", properties: {} }
    const asks = ["Send", "Spend", "Delete"].includes(t.does) || t.asks
    paths[toolPath(t.name)] = {
      post: {
        operationId: opId(t.name),
        summary: t.about.split("\n")[0]!.slice(0, 200),
        description: t.about,
        tags: [t.plugin],
        "x-singular-does": t.does,
        parameters: [{ name: "Idempotency-Key", in: "header", required: false, description: "Send the same key again and the first answer comes back; it runs once.", schema: { type: "string", maxLength: 200 } }],
        requestBody: { required: !!input.required?.length, content: { "application/json": { schema: input } } },
        responses: {
          "200": { description: "It ran.", content: { "application/json": { schema: { type: "object", properties: { result: t.output ?? {} }, required: ["result"] } } } },
          ...(asks && o.approvals ? { "202": { description: "It waits for a person's yes. GET /api/v1/approvals/{id} says how it went.", content: { "application/json": { schema: { $ref: "#/components/schemas/Waiting" } } } } } : {}),
          "400": PROBLEM,
          "401": PROBLEM,
          "403": PROBLEM,
          "404": PROBLEM,
          "429": PROBLEM,
          default: PROBLEM,
        },
      },
    }
  }
  return {
    openapi: "3.1.0",
    info: { title: `${o.title}'s Singular`, version: o.version, description: "One call per tool, made from the tools' own schemas. Only what this caller may reach is listed." },
    servers: [{ url: o.address }],
    security: [{ bearer: [] }],
    paths,
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "A token from signing in through a client (a browser, a code or a key)." } },
      schemas: {
        Problem: {
          type: "object",
          properties: { type: { type: "string" }, title: { type: "string" }, status: { type: "integer" }, detail: { type: "string" }, code: { type: "string" } },
          required: ["title", "status"],
        },
        Waiting: { type: "object", properties: { waitingForApproval: { const: true }, id: { type: "string" }, message: { type: "string" } }, required: ["waitingForApproval", "id"] },
      },
    },
  }
}
