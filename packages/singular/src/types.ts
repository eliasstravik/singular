// The words a plugin is written in. Everything here is plain data or a plain function.

/** What a tool does, said by the tool itself: Activity names it, and a read-only or narrowed agent link reaches only some. */
export const DOES = ["View", "Edit", "Send", "Spend", "Delete"] as const
export type Does = (typeof DOES)[number]

export const ROLES = ["Owner", "Admin", "Member", "Guest"] as const
export type Role = (typeof ROLES)[number]

/**
 * Who is acting. An agent is its person: same role, same rights. kind says which side they are on: a member works at
 * the business (the default when it is left out), a user is someone the business serves (an account on its Site, never
 * a role in the team's app), a device is a station on site acting as itself (paired by the owner or an admin, with a
 * name and a place). Only a member's role means anything: a user or a device always carries "Guest" and is refused
 * by kind before any role is asked.
 */
export type Person = { id: string; name: string; role: Role; kind?: PersonKind }
export type PersonKind = "member" | "user" | "device"

/** A user (someone the business serves), as a tool sees them: ctx.user, set only when a user makes the call. */
export type UserCtx = {
  id: string
  name: string
  email: string | null
  language: string
  /** The users this user may act for (themselves first: a parent, then their children), and the groups they are in. */
  ids: string[]
  groups: string[]
  /** Has the user given this consent ("news"), and not taken it back? */
  consents: { has: (what: string) => Promise<boolean> }
}

/**
 * How a call came in: a person's own click or command, their agent through the connection, or someone outside on one
 * of the plugin's public pages (no member's rights: only the tools its manifest names under places.public).
 */
export type Via = "person" | "agent" | "public"

/** A private link a public page was opened with: the page it is for, and what the plugin kept with it. */
export type PrivateLink = { page: string; data: unknown; endsAt?: string }

/** One field of a question a tool asks its person mid-call. */
export type QuestionField = { name: string; label: string; kind?: "text" | "choice" | "number"; options?: string[]; required?: boolean }
/** A small question a tool asks its person mid-call: the call goes on with the answer. */
export type Question = { key?: string; question: string; fields?: QuestionField[] }
/** A person's answers, by question key, then field name. */
export type Answers = Record<string, Record<string, string>>

export type Mode = "dev" | "real"

/** A small JSON Schema: what a tool takes. */
export type SchemaType = "object" | "string" | "number" | "integer" | "boolean" | "array" | "null"
export type Schema = {
  /** One type, or a list of them: ["number", "null"] takes a number or null (to clear a field). */
  type?: SchemaType | SchemaType[]
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  enum?: unknown[]
  const?: unknown
  description?: string
  /** An object takes only the fields it names unless this is true. */
  additionalProperties?: boolean
  /** The rest of JSON Schema, checked by Ajv: forms to choose from, text forms and lengths, number ranges. */
  oneOf?: Schema[]
  anyOf?: Schema[]
  pattern?: string
  format?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  exclusiveMinimum?: number
  exclusiveMaximum?: number
  minItems?: number
  maxItems?: number
  uniqueItems?: boolean
  default?: unknown
  title?: string
}

/** What a tool's run gets besides its input: the person, and whatever the running plugins give each plugin. */
export type ToolCtx = {
  person: Person
  plugin: string
  mode: Mode
  /** How the call came in: the person, or their agent. */
  via: Via
  /** Set when a trigger's job made the call (plugin.trigger): on the maker's one yes, as the member who started the job from a tool, else as its maker. */
  trigger?: string
  /** Set when someone outside called from a public page opened with a private link: what the plugin kept with it. */
  link?: PrivateLink
  /** A base plugin's only: the agent pass the call came through, so a login it uses is written down with it (and a saved program is kept with it). */
  pass?: Pass
  /** What another plugin offers by name (Members offers "people"), or undefined when it is not here. */
  need: <T = any>(name: string) => T | undefined
  /** From Storage: this plugin's own tables. */
  db: Db
  /** From Storage: this plugin's own files. */
  files: Files
  /**
   * Ask the person something small and go on with the answer: { field: value }. The first time, the call stops here
   * with a needs_answer refusal that carries the question (the web app shows it as a form, a chat asks it, an agent
   * asks its person); then the call runs again from the start with the answer, so do nothing that cannot run twice
   * before asking.
   */
  ask: (q: Question) => Promise<Record<string, string>>
  /** From Triggers: tell this plugin's event triggers (and other plugins' that listen) that something happened. */
  emit?: (event: string, data?: unknown) => Promise<void>
  /** From Users: who the user is, when a user (someone the business serves) makes the call. */
  user?: UserCtx
  /** From Live: tell every open page listening on a channel of this plugin ("table.7") that something happened. */
  live?: { send: (channel: string, event: string, data?: unknown) => Promise<void> }
  /** From Mail: send an email to a user or an address, queued and retried. */
  mail?: { send: (to: string | { user: string }, m: { kind: "needed" | "news"; subject: string; text: string; html?: string }) => Promise<{ queued: boolean; id?: string; why?: string }> }
  /** From Users: tell a user something: a nudge on their installed app when they have one, else an email. */
  notify?: (user: string, n: { title: string; body: string; link?: string }) => Promise<{ by: "nudge" | "mail" | "none" }>
  /** From Clients: who the device is, when a station makes the call (ctx.person.kind is "device"). */
  device?: { id: string; name: string; client: string; place: string | null }
  /**
   * From Clients: send an order to a device signed in through a client that offers it ("front-desk", "open-door"),
   * and wait for its answer, at most `within` ("10 seconds", the default 30). Only with the owner's yes to the
   * plugin's "device:<power>" permission. It fails at its time: a door must not open ten minutes late.
   */
  devices?: {
    send: (device: string, power: string, input?: unknown, opts?: { within?: string | number }) => Promise<unknown>
    list: () => Promise<{ id: string; name: string; client: string; place: string | null; online: boolean }[]>
  }
  /** From Accounts: requests with an account's key, sent by the vault. Only accounts named in plugin.json. */
  accounts?: {
    fetch: (account: string, url: string, init?: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array }) => Promise<Response>
    ready: (account: string) => Promise<boolean>
  }
  /**
   * From Storage: a shared rate limit named in plugin.json ("limits": { "blitz": { "calls": 10, "per": "second" } }).
   * wait(name) takes a turn and waits until it comes (answers the ms it waited): every job and box on the database
   * shares the turns. A request through the account of the same name waits by itself.
   */
  limits?: { wait: (name: string) => Promise<number> }
  /**
   * From the Agent connection: run a program the plugin keeps (a saved workflow) in the sandbox, with only the functions
   * it gives, by name. Given an id, the run is kept: taken up again (after a restart, a step tried again), it gets the
   * answers its calls had and makes none twice. See docs/agents.md, "A plugin's programs".
   */
  sandbox?: SandboxCtx
  [given: string]: unknown
}

export type ToolDef<I = any, O = any> = {
  roles?: readonly Role[]
  does: Does
  about: string
  input?: Schema
  /** What it answers, as a JSON Schema (optional): the HTTP description and a client's types say it. */
  output?: Schema
  run: (input: I, ctx: ToolCtx) => O | Promise<O>
  /**
   * Its line in Activity, in a few words after who did it ("sent 12 invoices"). Every Edit, Send, Spend and Delete
   * gets a line, by default the tool's own words; false only for a change to the person's own view (marking read).
   */
  activity?: false | ((input: I, result: O) => string)
  /** Its label was guessed, not set (a wrapped tool nobody labelled): check lists it, so its maker sets it once. */
  guessed?: true
  /**
   * Who sees and calls it, when not everyone its roles allow: a service added at runtime shows only to the people who
   * hold one of its accounts (everyone's, or their own). Search leaves it out for the others, and a call is refused.
   */
  shown?: (person: Person) => boolean
}

/** One plugin's corner of the database. Every statement runs as the plugin's own role, in its own schema. */
// ---------- the sandbox, for plugins (base/agent/programs.ts) ----------

export type ProgramLimits = {
  /** The whole run, calls included, in milliseconds: at most an hour. */
  ms?: number
  /** Calls to its functions in one run: at most 1,000. */
  calls?: number
  /** The program's own memory, in bytes: at most 64 MB. */
  memory?: number
  /** Its answer, as JSON: past this the run fails (too_big). At most 24,000 characters. */
  answer?: number
}

export type ProgramRun = {
  /** The program: an async function called with input, `async (row) => { … }`, or a body with return. */
  code: string
  /** What it is called with (JSON). */
  input?: unknown
  /** The only functions it may call, as globals by these names. Each gets the program's arguments (JSON). */
  functions: Record<string, (...args: any[]) => unknown>
  /** Keep the run under this id (in this plugin): taken up again with the same id, no call is made twice. */
  id?: string
  limits?: ProgramLimits
}

export type ProgramRan = ({ ok: true; result: unknown; logs: string[]; truncated?: boolean } | { ok: false; error: { code: string; message: string; detail?: unknown }; logs: string[] }) & {
  /** Calls made to the functions this time. */
  made: number
  /** Calls answered from the run's record (taken up again), not made. */
  replayed: number
  /** The run had finished before: its answer, given again without running. */
  kept?: boolean
}

export type SandboxCtx = {
  /** Run a program with only these functions. Throws only what a function threw that is not an Error (a trigger's pause), or not_running when Singular stops; the run is then taken up again with the same id. */
  run: (o: ProgramRun) => Promise<ProgramRan>
  /** A kept run: how far it got. */
  get: (id: string) => Promise<{ id: string; state: "running" | "done" | "failed"; result?: unknown; error?: unknown; calls: number; startedAt: string; endedAt?: string } | undefined>
  /** Let go of a kept run and its record: the same id starts afresh. */
  forget: (id: string) => Promise<void>
}

export type Db = {
  query: <T = any>(sql: string, params?: unknown[]) => Promise<T[]>
  one: <T = any>(sql: string, params?: unknown[]) => Promise<T | undefined>
  /** Several statements, all or nothing. */
  tx: <T>(fn: (db: TxDb) => Promise<T>) => Promise<T>
  /**
   * Step outside the row rules on purpose: the plugin's own rights, for a statement that must see other people's rows
   * (counting the bookings of a full class). `singular check` lists every use, so a reviewer reads those lines.
   */
  asPlugin: Pick<Db, "query" | "one">
}
export type TxDb = Pick<Db, "query" | "one"> & { asPlugin: Pick<Db, "query" | "one"> }

export type FileInfo = { handle: string; name: string; type: string; size: number; at: string }

/** One plugin's files. A file is known by its handle; another plugin's handle finds nothing. */
export type Files = {
  save: (data: Uint8Array | string, opts?: { name?: string; type?: string }) => Promise<FileInfo>
  read: (handle: string) => Promise<(FileInfo & { data: Buffer }) | undefined>
  info: (handle: string) => Promise<FileInfo | undefined>
  remove: (handle: string) => Promise<boolean>
  list: () => Promise<FileInfo[]>
  /**
   * An address a browser fetches the file from, good for `seconds` (default 300): straight from object storage when
   * Singular keeps files there, else from Singular itself. Undefined when there is no such file.
   */
  link: (handle: string, opts?: { seconds?: number }) => Promise<string | undefined>
  /**
   * An address a browser sends one file to with PUT (and the header it sends), good for `seconds` (default 600): a big
   * file goes straight to object storage, never through a tool. Then `done(handle)` keeps it, checking its size.
   */
  uploadLink: (opts?: { name?: string; type?: string; maxBytes?: number; seconds?: number }) => Promise<{ handle: string; url: string; method: "PUT"; headers: Record<string, string> }>
  /** Keep a file a browser sent to an uploadLink: its size is checked, and it is listed from now on. */
  done: (handle: string) => Promise<FileInfo>
}

/** A running plugin as the others see it. */
export type PluginInfo = {
  runtime?: import("./runtime.ts").Runtime
  wall?: "os" | "node"
  revision?: string
  sourceDir?: string
  name: string
  title: string
  dir: string
  /** Where it came from: the base pack, a folder in the repo, or a package. */
  from: "base" | "repo" | "package"
  state: "running" | "failed"
  problem?: string
  /** Tools and other things it names in its manifest that nothing here offers yet. */
  missing: string[]
}

/** What a plugin with code (`main` in its manifest) gets when it starts. */
export type PluginCtx = {
  name: string
  root: string
  mode: Mode
  /** This Singular's own data folder (dev: .singular/ in the repo). */
  dataDir: string
  log: import("./logline.ts").Log
  /** Give every plugin something on its tool context, made for that plugin (and, in a tool call, for its person): ctx.<field>. */
  give: (field: string, make: (plugin: PluginInfo, call?: { person: Person; via: Via; trigger?: string; as?: RunsAs; lock?: RunsAs; does?: Does; pass?: Pass }) => unknown) => void
  /** Run for every plugin as it loads, and again each time it reloads, before its tools answer. A throw stops it loading. */
  onLoad: (fn: (plugin: PluginInfo) => Promise<void> | void) => void
  /** Run once, when every plugin has loaded at start (their tools answer). */
  onStarted: (fn: () => void) => void
  /** Add lines to `singular check` for every plugin: what is wrong, one line each. */
  onCheck: (fn: (plugin: PluginInfo) => Promise<string[]> | string[]) => void
  plugins: () => PluginInfo[]
  /** What another plugin gives this plugin (Storage's "db", say), for its own code outside a tool call. */
  from: <T = any>(field: string) => T
  /** Offer something to the other plugins' code by name; they reach it with need(name). */
  provide: (name: string, value: unknown) => void
  need: <T = any>(name: string) => T | undefined
  /** Add a tool from code, as a tools/ file would. */
  tool: (name: string, def: ToolDef) => void
  /** Take away a tool added from code (a service removed at runtime). */
  untool: (name: string) => void
  /** Run before every tool call, for every plugin; a throw (a Refusal) stops the call. Members checks Share here. */
  guard: (fn: (call: CallInfo) => Promise<void> | void) => void
  /** Run after every tool call that ran (not a dry run, not one a guard stopped), with how it went. Activity writes here. */
  after: (fn: (call: CallInfo, outcome: CallOutcome) => Promise<void> | void) => void
  /** A tool's context for one plugin, as a person: what a trigger's job runs with (its starter's or its maker's rights). */
  toolCtx: (plugin: string, person: Person, opts?: CallOpts) => ToolCtx
  /** Import a file of a plugin's own folder fresh (a trigger, say), so a saved change is picked up. */
  importFresh: (file: string, dir: string) => Promise<any>
  /** Run a Site page's server bundle in that plugin's own process: code() is asked for only when it has not got it. */
  draw: (plugin: string, key: string, code: () => Promise<string>, args: unknown) => Promise<any>
  /** Answer web requests under an address ("/sign-in", "/mcp"). The longest matching address wins. */
  route: (prefix: string, handler: Handler) => void
  /** Run any tool as a person, through every guard. */
  call: (tool: string, input: unknown, person: Person, opts?: CallOpts) => Promise<unknown>
  tools: (person?: Person) => ToolInfo[]
  /** Read the config again: start the plugins it gained, stop the ones it lost; the rest keep running. */
  sync: () => Promise<{ restarted: boolean; added: string[]; removed: string[]; fatal?: string }>
  /** Load one plugin again after its files changed. */
  reload: (name: string) => Promise<PluginInfo | undefined>
  /** This Singular's own address once it listens ("http://127.0.0.1:4100"). */
  address: () => string
}

/** `trigger`: the trigger whose job made the call (its plugin.name), which runs as its starter or its maker. */
export type CallOpts = {
  dryRun?: boolean
  via?: Via
  trigger?: string
  link?: PrivateLink
  /** Which login of an account the call uses by default, by its label: { google: "work" }. */
  as?: RunsAs
  /** A pass's locked logins, by the login's id: { mail: "acc_…" }. The call uses only that one and may not pick another. */
  lock?: RunsAs
  answers?: Answers
  pass?: Pass
  /**
   * The caller's own last say, once the tool is found (and any reload of its plugin is over): throw to refuse. An
   * agent's pass checks its limits here, so a tool that was not listed a moment before is checked all the same.
   */
  check?: (tool: string, does: Does) => void
}

/** The agent pass a call came through (an agent link, an app's sign-in, a key, a client): its id, and its name when asked. */
export type Pass = { id?: string; name: () => Promise<string>; /** Told each login the call uses (Accounts), for the call history. */ used?: (login: string) => void; /** What it reaches, as the Agent connection reads it (base plugins only: a saved program runs under it). */ scope?: unknown }

/** Which labelled account of a kind a call runs as, by the name plugins use: { google: "work" } (an agent link's). */
export type RunsAs = Record<string, string>

/** A call about to run, as a guard sees it. */
export type CallInfo = { tool: string; plugin: PluginInfo; does: Does; about: string; person: Person; via: Via; trigger?: string; link?: PrivateLink; input: unknown }

/** How a call that ran went, as an after-hook sees it: its answer, or why it failed. */
export type CallOutcome = { ok: true; result: unknown; line?: string } | { ok: false; error: Refusal }

export type ToolInfo = { name: string; plugin: string; does: Does; about: string; input?: Schema; output?: Schema; guessed?: boolean }

/** A web request handler. It answers and returns true, or returns false to let the next one try. */
export type Handler = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, url: URL) => Promise<boolean | void> | boolean | void

/**
 * One live channel: a file in a plugin's channels/ folder. channels/table.ts is "<plugin>.table" and
 * "<plugin>.table.<id>". who: who may ask to join (the team by default; users; anyone). join: says yes (anything
 * truthy) or no, as the person asking, with their own rows. presence: what others on the channel see of them.
 */
export type ChannelDef = {
  who?: ("members" | "users" | "devices" | "public")[]
  join?: (params: { id?: string }, ctx: ToolCtx) => unknown
  presence?: (ctx: ToolCtx) => Record<string, unknown> | Promise<Record<string, unknown>>
}

export type PluginDef = {
  start?: (ctx: PluginCtx) => Promise<void> | void
  stop?: () => Promise<void> | void
}

/** Why a call did not run, in words a person or an agent can act on. */
export const REFUSALS = ["no_such_tool", "bad_input", "not_running", "failed", "not_shared", "not_allowed", "needs_sign_in", "declined", "failed_check", "too_long", "too_big", "too_many", "needs_answer"] as const
export type RefusalCode = (typeof REFUSALS)[number]

export class Refusal extends Error {
  code: RefusalCode
  detail?: unknown
  constructor(code: RefusalCode, message: string, detail?: unknown) {
    super(message)
    this.name = "Refusal"
    this.code = code
    this.detail = detail
  }
}

/**
 * What starts a trigger. A schedule: five fields (minute hour day month weekday) in the business's time zone. A webhook:
 * its sender's signature is checked before anything else, the open standard way or an HMAC in a header of the sender's
 * own. An event: one a plugin tells with ctx.emit ("paid" for its own, "invoices.paid" for another plugin's).
 */
export type TriggerOn =
  | { schedule: string }
  | { webhook: "standard" | { header: string; prefix?: string; encoding?: "hex" | "base64" } }
  | { event: string }

/** One run of a trigger: a list of named steps. A finished step is not run again, also after a restart. */
export type Job<I = any> = {
  id: string
  /** What started it: the event's data, or a webhook's { body, headers }; null for a schedule. */
  input: I
  /** A named step. Its answer is kept; a failed step is tried again with growing waits, five times. */
  step: <T>(name: string, fn: () => T | Promise<T>) => Promise<T>
  /** Wait for a time: "10 minutes", "2 hours", "1 day", milliseconds, or a date. Nothing runs meanwhile. */
  wait: (name: string, howLong: string | number | Date) => Promise<void>
  /**
   * Work through something big, slice by slice: fn gets where the last slice stopped (null the first time), does one
   * slice (keep it under a minute) and answers where the next one starts, or null when there is no more. Each slice's
   * end is kept, so a restart, a failed slice or new code goes on from there; between slices the job steps aside about
   * every half minute, so other jobs take their turn and no run outlasts the queue's time. Answers how many slices ran.
   */
  slices: <C = unknown>(name: string, fn: (at: C | null) => C | null | undefined | Promise<C | null | undefined>) => Promise<number>
  /** Every item of a list, `size` at a time (100 by default), as slices: fn gets a slice and its first item's place. The list must be the same each run (job.input, or a step's answer). Answers how many items. */
  each: <T>(name: string, items: T[], fn: (slice: T[], from: number) => unknown, opts?: { size?: number }) => Promise<number>
  /** Run a tool as the trigger's maker, with their rights. Put it in a step so it does not run twice. */
  call: <T = any>(tool: string, input?: unknown) => Promise<T>
}

export type TriggerDef<I = any> = {
  /** Its name on the plugin's Details page, in a few words: "Remind late payers". */
  title: string
  on: TriggerOn
  /**
   * The most it does: View, Edit, Send, Spend or Delete, or a list when it does more than one risky thing, like
   * ["Spend", "Send"] for a job that pays for lookups and emails the result. Its maker's yes is for all of them.
   */
  does: Does | Does[]
  /** What it does, in a few words for its Details line: "sends email". */
  about?: string
  /** The work. What it answers in words ("3 sent") shows as its last run. */
  run: (job: Job<I>, ctx: ToolCtx) => unknown
}
