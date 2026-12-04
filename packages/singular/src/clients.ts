// clients/<name>/client.json: everything that uses a Singular from outside (a desktop app, a phone app, a station, a
// connector, another system) is a client, declared in one plain file, read without running
// anything. A folder starting with _ (clients/_shared) is shared code, not a client.
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Ajv } from "ajv"
import { brand } from "./brand.ts"

export type ClientKind = "desktop" | "phone" | "station" | "connector" | "system" | "tv" | "extension" | "other"
export type ClientFor = "members" | "device"

export type ClientFile = {
  name: string
  title: string
  about?: string
  kind: ClientKind
  for: ClientFor
  reach?: { plugins?: string[]; tools?: string[]; readOnly?: boolean }
  id?: string
  returns?: string[]
  offers?: string[]
  unattended?: string[]
  origins?: string[]
  skills?: string[]
  words?: string
  /** A phone client's Apple team id, for the file that proves its https return address is the app's own. */
  appleTeam?: string
  /** A phone client's Android signing certificates (SHA-256), for the same file on Android. */
  androidFingerprints?: string[]
}

export const KINDS: ClientKind[] = ["desktop", "phone", "station", "connector", "system", "tv", "extension", "other"]

/** The kinds with a starter package: the rest are only the file (and a recipe in the skill). */
export const STARTERS: ClientKind[] = ["desktop", "phone", "station"]

/** How each kind signs in: in the system's browser, with a code shown on the device, or with a key. */
export function signsInBy(c: Pick<ClientFile, "kind" | "for">): "browser" | "code" | "key" {
  if (c.kind === "system") return "key"
  if (c.for === "device" || c.kind === "station" || c.kind === "tv" || c.kind === "other") return "code"
  return "browser"
}

/**
 * Device powers. Where the web has a name, that name; then the few it lacks. A station names its own (open-door),
 * one file each in its orders/ folder: any lower-case name is a power that station offers.
 */
export const POWERS: Record<string, string> = {
  camera: "use the camera",
  microphone: "use the microphone",
  geolocation: "know where the device is",
  bluetooth: "talk to Bluetooth devices nearby",
  nfc: "read and write NFC tags",
  notifications: "show notices on the device",
  usb: "talk to USB devices",
  serial: "talk to serial devices",
  "system-audio": "hear the computer's own sound",
  background: "keep running in the background",
  print: "print",
}

/** A power in words: "use the camera", or for a station's own order "open-door". */
export const powerWords = (p: string) => POWERS[p] ?? `run "${p}"`

export const CLIENT_SCHEMA = JSON.parse(fs.readFileSync(new URL("../client.schema.json", import.meta.url), "utf8"))
const ajv = new Ajv({ allErrors: true, strict: false })
const checkSchema = ajv.compile(CLIENT_SCHEMA)

/** The problems with one client.json, one plain line each (empty when it is good). */
export function clientProblems(data: unknown, folder?: string): string[] {
  if (!data || typeof data !== "object" || Array.isArray(data)) return ["It must be one object."]
  const c = data as Record<string, any>
  const out = new Set<string>()
  if (!checkSchema(data))
    for (const e of checkSchema.errors ?? []) {
      const segs = e.instancePath.split("/").slice(1)
      const at = segs.join(".")
      if (e.keyword === "required") out.add(`"${e.params.missingProperty}" is missing.`)
      else if (e.keyword === "additionalProperties") out.add(`"${at ? `${at}.` : ""}${e.params.additionalProperty}" is not a field of client.json.`)
      else {
        const top = segs[0] ?? ""
        let said: string | undefined = CLIENT_SCHEMA.properties[top]?.["x-problem"]
        if (top === "reach" && segs[1]) said = CLIENT_SCHEMA.properties.reach.properties[segs[1]]?.["x-problem"] ?? said
        out.add(String(said ?? `"${at}" ${e.message}.`).replaceAll("{value}", String(segs.reduce((o: any, k) => o?.[k], c))))
      }
    }
  if (c.name === "command-line") out.add(`"command-line" is the ${brand.command} command's own name: pick another.`)
  if (folder && typeof c.name === "string" && c.name !== folder) out.add(`"name" is "${c.name}" but its folder is clients/${folder}/: they are the same.`)
  // What one schema cannot say: how the fields fit the kind.
  const by = typeof c.kind === "string" && typeof c.for === "string" ? signsInBy(c as ClientFile) : undefined
  if (c.for === "device" && c.kind !== "station" && c.kind !== "other") out.add(`"for": "device" is for a station (or other on-site device) that acts as itself.`)
  if (c.kind === "system" && c.for !== "members") out.add(`A system acts for the team: "for": "members" (it uses a key).`)
  if (by === "browser" && ["desktop", "phone", "extension"].includes(c.kind) && !(c.returns ?? []).length) out.add(`A ${c.kind} client signs in in the system's browser, so it says where that comes back to: "returns": ["…"].`)
  if (c.unattended?.length && c.kind !== "system") out.add(`"unattended" is for a system: a person's own tap in an app needs no list.`)
  if (c.reach?.tools && c.reach?.plugins) {
    const odd = c.reach.tools.find((t: string) => !c.reach.plugins.includes(t.split(".")[0]))
    if (odd) out.add(`"reach.tools" names ${odd}, outside "reach.plugins".`)
  }
  return [...out]
}

export class ClientError extends Error {}

/** One client's file, read and checked. */
export function readClient(dir: string): ClientFile {
  const file = path.join(dir, "client.json")
  let data: unknown
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"))
  } catch (e: any) {
    throw new ClientError(e?.code === "ENOENT" ? `There is no client.json in ${dir}.` : `client.json is not valid JSON: ${e.message}`)
  }
  const problems = clientProblems(data, path.basename(dir))
  if (problems.length) throw new ClientError(`clients/${path.basename(dir)}/client.json: ${problems.join(" ")}`)
  return data as ClientFile
}

/** The clients folders in a repo, by name (a folder starting with _ is shared code). */
export function clientDirs(root: string): string[] {
  const d = path.join(root, "clients")
  if (!fs.existsSync(d)) return []
  return fs
    .readdirSync(d, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith("_") && !e.name.startsWith(".") && fs.existsSync(path.join(d, e.name, "client.json")))
    .map((e) => e.name)
    .sort()
}

/** Every client in a repo, with the problems of those that do not read. */
export function readClients(root: string): { clients: ClientFile[]; problems: { name: string; problem: string }[] } {
  const clients: ClientFile[] = []
  const problems: { name: string; problem: string }[] = []
  for (const name of clientDirs(root))
    try {
      clients.push(readClient(path.join(root, "clients", name)))
    } catch (e: any) {
      problems.push({ name, problem: e.message })
    }
  return { clients, problems }
}

/**
 * What the owner says yes to: who signs in, what it reaches, its powers, where its sign-in comes back to, and a
 * system's unattended tools and origins. A change to any of it asks again; a new title or about does not.
 */
export function guarded(c: ClientFile) {
  const sorted = (xs?: string[]) => (xs ? [...xs].sort() : undefined)
  return {
    kind: c.kind,
    for: c.for,
    reach: c.reach ? { plugins: sorted(c.reach.plugins), tools: sorted(c.reach.tools), readOnly: !!c.reach.readOnly } : null,
    offers: sorted(c.offers) ?? [],
    returns: sorted(c.returns) ?? [],
    unattended: sorted(c.unattended) ?? [],
    events: [],
    origins: sorted(c.origins) ?? [],
    widget: null,
    connector: null,
    id: c.id ?? null,
  }
}

export const guardHash = (c: ClientFile) => createHash("sha256").update(JSON.stringify(guarded(c))).digest("hex").slice(0, 32)

/** In a sentence, what a client reaches. */
export function reachWords(c: ClientFile, looking: "you" | "its people" = "its people"): string {
  const r = c.reach ?? {}
  const parts = [r.plugins ? `only ${r.plugins.join(", ")}` : `every plugin ${looking} use`, ...(r.tools ? [`only the tools ${r.tools.join(", ")}`] : []), ...(r.readOnly ? ["view only"] : [])]
  return parts.join(" · ")
}
