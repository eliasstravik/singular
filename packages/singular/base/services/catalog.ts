// The catalog: ready services, so adding a known one is one pick and one sign-in. Each says where it is (a tool
// server's address, or an API's own address with its description written here), how it signs in (the first way is
// the default), and where its key or app entry is made. An API's description is a small OpenAPI one: only the calls
// an agent needs most, each with what it does.
import type { Does, Schema } from "../../src/types.ts"
import type { Kind } from "../../src/keys.ts"

export type CatalogEntry = {
  /** The service's name: its tools are services.<id>_<tool>, its accounts are named the same. */
  id: string
  title: string
  about: string
  /** A tool server, or an API whose description is `spec`. */
  way: "server" | "api"
  /** The tool server's address, or the API's own address (its calls go below it). */
  address: string
  spec?: Spec
  /** How it signs in: the first is the default. */
  kinds: Kind[]
  /** For a key: the header it goes in, with {key} where it goes (Authorization: Bearer {key} when left out). */
  header?: string
  /** For the business's own app entry: where the service signs people in and hands over the sign-in, and the rights asked. */
  app?: { authorize: string; token: string; scope: string }
  /** The hosts the key may go to, when not only the address's own. */
  addresses?: string[]
  /** Services that share one app entry (Gmail, Calendar and Drive: one Google app entry, typed once). */
  family?: string
  /** Where the key or the app entry is made, for the person adding it. */
  from: string
  /** What a tool server's tools do, where it does not say: { "<tool>": "View" }. */
  labels?: Record<string, Does>
  /** An answer of this shape is a failure though it came with 200 (Slack's { ok: false, error }). */
  okField?: string
  /** Tools made in code: a call shaped for agents, sent as the API's own (Gmail's send takes plain words, not MIME). */
  extra?: Record<string, Extra>
}

export type Extra = {
  does: Does
  about: string
  input: Schema
  /** The API call it makes: its method, its address below the API's own, and its body. */
  make: (input: Record<string, any>) => { method: string; path: string; body?: unknown }
}

/** An OpenAPI description, as written here. */
type Spec = { openapi: string; paths: Record<string, Record<string, any>> }

type Param = { name: string; in?: "query" | "path"; about?: string; type?: string; required?: boolean; enum?: string[] }

/** One operation of a description: its name, what it does, its parameters and whether it takes a JSON body. */
function op(id: string, does: Does, summary: string, params: Param[] = [], body?: Schema & { required?: string[] }) {
  return {
    operationId: id,
    summary,
    "x-does": does,
    parameters: params.map((p) => ({ name: p.name, in: p.in ?? "query", ...(p.required || p.in === "path" ? { required: true } : {}), ...(p.about ? { description: p.about } : {}), schema: { type: p.type ?? "string", ...(p.enum ? { enum: p.enum } : {}) } })),
    ...(body ? { requestBody: { required: true, content: { "application/json": { schema: body } } } } : {}),
  }
}

const obj = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: "object", properties, required })
const str = (description: string): Schema => ({ type: "string", description })

const GOOGLE = { authorize: "https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent", token: "https://oauth2.googleapis.com/token" }
const GOOGLE_FROM = "https://console.cloud.google.com/apis/credentials"

/** An email as Gmail takes it: the whole message in MIME, base64url. */
function mime(i: Record<string, any>): string {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64")
  const word = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64(s)}?=`)
  const list = (v: unknown) => (Array.isArray(v) ? v.join(", ") : String(v ?? ""))
  const head = [`To: ${list(i.to)}`, ...(i.cc ? [`Cc: ${list(i.cc)}`] : []), ...(i.bcc ? [`Bcc: ${list(i.bcc)}`] : []), `Subject: ${word(String(i.subject ?? ""))}`, ...(i.inReplyTo ? [`In-Reply-To: ${i.inReplyTo}`, `References: ${i.inReplyTo}`] : []), "MIME-Version: 1.0", `Content-Type: text/${i.html ? "html" : "plain"}; charset=UTF-8`, "Content-Transfer-Encoding: base64"]
  return Buffer.from(`${head.join("\r\n")}\r\n\r\n${b64(String(i.html ?? i.text ?? ""))}`, "utf8").toString("base64url")
}

const EMAIL = obj(
  {
    to: { type: "array", items: { type: "string" }, description: "Who it goes to: email addresses." },
    cc: { type: "array", items: { type: "string" }, description: "Copied to." },
    bcc: { type: "array", items: { type: "string" }, description: "Copied to, unseen." },
    subject: str("The subject."),
    text: str("The message, as plain text."),
    html: str("The message as HTML, in place of text."),
    threadId: str("To answer in a thread: its threadId (from list_messages or get_message)."),
    inReplyTo: str("To answer a message: its Message-ID header."),
  },
  ["to", "subject"],
)

export const CATALOG: CatalogEntry[] = [
  {
    id: "gmail",
    title: "Gmail",
    about: "Read, search, label and send email.",
    way: "api",
    address: "https://gmail.googleapis.com",
    kinds: ["app"],
    app: { ...GOOGLE, scope: "https://www.googleapis.com/auth/gmail.modify" },
    family: "google",
    from: GOOGLE_FROM,
    spec: {
      openapi: "3.0.0",
      paths: {
        "/gmail/v1/users/me/profile": { get: op("get_profile", "View", "Who this Gmail account is: its address and how many messages it holds.") },
        "/gmail/v1/users/me/messages": {
          get: op("list_messages", "View", "Find messages: their ids and threadIds, newest first. Then get_message for each.", [
            { name: "q", about: 'Gmail\'s own search: "from:anna is:unread newer_than:7d".' },
            { name: "maxResults", type: "integer", about: "At most this many (default 100, at most 500)." },
            { name: "pageToken", about: "The next page: nextPageToken from the last answer." },
            { name: "labelIds", about: "Only messages with this label id (INBOX, UNREAD, …)." },
          ]),
        },
        "/gmail/v1/users/me/messages/{id}": {
          get: op("get_message", "View", "One message: its headers, its text and its labels.", [
            { name: "id", in: "path" },
            { name: "format", enum: ["full", "metadata", "minimal", "raw"], about: "full (the default) has the text; metadata only the headers." },
          ]),
        },
        "/gmail/v1/users/me/messages/{id}/modify": {
          post: op("modify_message", "Edit", "Add or take away labels: mark read (take away UNREAD), archive (take away INBOX), star.", [{ name: "id", in: "path" }], obj({ addLabelIds: { type: "array", items: { type: "string" } }, removeLabelIds: { type: "array", items: { type: "string" } } })),
        },
        "/gmail/v1/users/me/messages/{id}/trash": { post: op("trash_message", "Delete", "Move a message to the trash.", [{ name: "id", in: "path" }]) },
        "/gmail/v1/users/me/threads/{id}": { get: op("get_thread", "View", "A whole thread: every message in it.", [{ name: "id", in: "path" }, { name: "format", enum: ["full", "metadata", "minimal"] }]) },
        "/gmail/v1/users/me/labels": { get: op("list_labels", "View", "Every label: its id and name.") },
      },
    },
    extra: {
      send_email: { does: "Send", about: "Send an email from this Gmail account: plain words, no MIME.", input: EMAIL, make: (i) => ({ method: "POST", path: "/gmail/v1/users/me/messages/send", body: { raw: mime(i), ...(i.threadId ? { threadId: i.threadId } : {}) } }) },
      draft_email: { does: "Edit", about: "Save an email as a draft in this Gmail account, for the person to send.", input: EMAIL, make: (i) => ({ method: "POST", path: "/gmail/v1/users/me/drafts", body: { message: { raw: mime(i), ...(i.threadId ? { threadId: i.threadId } : {}) } } }) },
    },
  },
  {
    id: "calendar",
    title: "Google Calendar",
    about: "See, add and change events, and find free time.",
    way: "api",
    address: "https://www.googleapis.com/calendar/v3",
    kinds: ["app"],
    app: { ...GOOGLE, scope: "https://www.googleapis.com/auth/calendar" },
    family: "google",
    from: GOOGLE_FROM,
    spec: {
      openapi: "3.0.0",
      paths: {
        "/users/me/calendarList": { get: op("list_calendars", "View", "Every calendar this account sees: its id (primary is the account's own) and name.") },
        "/calendars/{calendarId}/events": {
          get: op("list_events", "View", "Events in a calendar between two times, in order.", [
            { name: "calendarId", in: "path", about: "primary for the account's own." },
            { name: "timeMin", about: "From this time (RFC 3339: 2026-05-01T00:00:00Z)." },
            { name: "timeMax", about: "Up to this time." },
            { name: "q", about: "Words the event has." },
            { name: "maxResults", type: "integer" },
            { name: "singleEvents", type: "boolean", about: "true: each time of a repeating event on its own (needed for orderBy startTime)." },
            { name: "orderBy", enum: ["startTime", "updated"] },
            { name: "pageToken" },
          ]),
          post: op("add_event", "Send", "Add an event; its guests get an invitation when sendUpdates says so.", [{ name: "calendarId", in: "path" }, { name: "sendUpdates", enum: ["all", "externalOnly", "none"] }], obj({ summary: str("Its title."), description: str("Its notes."), location: str("Where."), start: obj({ dateTime: str("RFC 3339 time."), date: str("A whole day: 2026-05-01."), timeZone: str("Europe/Stockholm") }), end: obj({ dateTime: str("RFC 3339 time."), date: str("A whole day."), timeZone: str("") }), attendees: { type: "array", items: obj({ email: { type: "string" } }) } }, ["start", "end"])),
        },
        "/calendars/{calendarId}/events/{eventId}": {
          get: op("get_event", "View", "One event.", [{ name: "calendarId", in: "path" }, { name: "eventId", in: "path" }]),
          patch: op("change_event", "Send", "Change an event: only the fields given.", [{ name: "calendarId", in: "path" }, { name: "eventId", in: "path" }, { name: "sendUpdates", enum: ["all", "externalOnly", "none"] }], obj({ summary: { type: "string" }, description: { type: "string" }, location: { type: "string" }, start: { type: "object" }, end: { type: "object" }, attendees: { type: "array", items: { type: "object" } } })),
          delete: op("delete_event", "Delete", "Remove an event.", [{ name: "calendarId", in: "path" }, { name: "eventId", in: "path" }, { name: "sendUpdates", enum: ["all", "externalOnly", "none"] }]),
        },
        "/freeBusy": { post: op("free_busy", "View", "When calendars are busy between two times.", [], obj({ timeMin: str("RFC 3339."), timeMax: str("RFC 3339."), items: { type: "array", items: obj({ id: str("A calendar id: primary, or an email.") }) } }, ["timeMin", "timeMax", "items"])) },
      },
    },
  },
  {
    id: "drive",
    title: "Google Drive",
    about: "Find, read and file documents.",
    way: "api",
    address: "https://www.googleapis.com/drive/v3",
    kinds: ["app"],
    app: { ...GOOGLE, scope: "https://www.googleapis.com/auth/drive" },
    family: "google",
    from: GOOGLE_FROM,
    spec: {
      openapi: "3.0.0",
      paths: {
        "/files": {
          get: op("list_files", "View", "Find files: their id, name and kind.", [
            { name: "q", about: "Drive's own search: \"name contains 'budget' and trashed = false\"." },
            { name: "pageSize", type: "integer" },
            { name: "pageToken" },
            { name: "orderBy", about: "modifiedTime desc, name, …" },
            { name: "fields", about: "Which fields: files(id,name,mimeType,modifiedTime,webViewLink),nextPageToken" },
          ]),
          post: op("add_file", "Edit", "Make a folder or an empty file (its name, kind and the folder it goes in).", [], obj({ name: { type: "string" }, mimeType: str("application/vnd.google-apps.folder for a folder, application/vnd.google-apps.document for a Doc."), parents: { type: "array", items: { type: "string" } } }, ["name"])),
        },
        "/files/{fileId}": {
          get: op("get_file", "View", "One file's details; with alt=media its contents (not for Google Docs: use export_file).", [{ name: "fileId", in: "path" }, { name: "fields" }, { name: "alt", enum: ["json", "media"] }]),
          patch: op("change_file", "Edit", "Rename a file, or move it (addParents, removeParents).", [{ name: "fileId", in: "path" }, { name: "addParents" }, { name: "removeParents" }], obj({ name: { type: "string" }, description: { type: "string" }, trashed: { type: "boolean" } })),
          delete: op("delete_file", "Delete", "Delete a file for good (to keep it, set trashed with change_file).", [{ name: "fileId", in: "path" }]),
        },
        "/files/{fileId}/export": { get: op("export_file", "View", "A Google Doc, Sheet or Slides as text: mimeType text/plain, text/csv, text/markdown …", [{ name: "fileId", in: "path" }, { name: "mimeType", required: true }]) },
      },
    },
  },
  {
    id: "slack",
    title: "Slack",
    about: "Read channels and threads, and post messages.",
    way: "api",
    address: "https://slack.com/api",
    kinds: ["app", "key"],
    app: { authorize: "https://slack.com/oauth/v2/authorize", token: "https://slack.com/api/oauth.v2.access", scope: "channels:read,channels:history,groups:read,groups:history,chat:write,users:read,reactions:write" },
    from: "https://api.slack.com/apps",
    okField: "ok",
    spec: {
      openapi: "3.0.0",
      paths: {
        "/conversations.list": { get: op("list_channels", "View", "The channels the app is in: id and name.", [{ name: "types", about: "public_channel,private_channel" }, { name: "limit", type: "integer" }, { name: "cursor" }]) },
        "/conversations.history": { get: op("read_channel", "View", "A channel's messages, newest first.", [{ name: "channel", required: true }, { name: "limit", type: "integer" }, { name: "oldest", about: "From this time (a Slack ts)." }, { name: "latest" }, { name: "cursor" }]) },
        "/conversations.replies": { get: op("read_thread", "View", "A thread's messages.", [{ name: "channel", required: true }, { name: "ts", required: true, about: "The thread's first message's ts." }]) },
        "/users.list": { get: op("list_people", "View", "The people in the workspace: id, name.", [{ name: "limit", type: "integer" }, { name: "cursor" }]) },
        "/chat.postMessage": { post: op("post_message", "Send", "Post a message in a channel, or in a thread with thread_ts.", [], obj({ channel: str("The channel's id."), text: str("The message (Slack's mrkdwn)."), thread_ts: str("To answer in a thread.") }, ["channel", "text"])) },
        "/reactions.add": { post: op("add_reaction", "Send", "React to a message with an emoji.", [], obj({ channel: { type: "string" }, timestamp: str("The message's ts."), name: str("The emoji's name: thumbsup.") }, ["channel", "timestamp", "name"])) },
      },
    },
  },
  {
    id: "github",
    title: "GitHub",
    about: "Repositories, issues and pull requests, through GitHub's own tool server.",
    way: "server",
    address: "https://api.githubcopilot.com/mcp/",
    kinds: ["key", "app"],
    app: { authorize: "https://github.com/login/oauth/authorize", token: "https://github.com/login/oauth/access_token", scope: "repo read:org" },
    from: "https://github.com/settings/personal-access-tokens",
  },
  { id: "linear", title: "Linear", about: "Issues, projects and cycles, through Linear's own tool server.", way: "server", address: "https://mcp.linear.app/mcp", kinds: ["server"], from: "https://linear.app" },
  { id: "notion", title: "Notion", about: "Pages and databases, through Notion's own tool server.", way: "server", address: "https://mcp.notion.com/mcp", kinds: ["server"], from: "https://www.notion.so" },
  { id: "stripe", title: "Stripe", about: "Customers, payments and invoices, through Stripe's own tool server (a restricted key).", way: "server", address: "https://mcp.stripe.com", kinds: ["key"], from: "https://dashboard.stripe.com/apikeys" },
  { id: "apify", title: "Apify", about: "Scrapers and crawlers for any website, through Apify's own tool server.", way: "server", address: "https://mcp.apify.com", kinds: ["key"], from: "https://console.apify.com/settings/integrations" },
  {
    id: "brave",
    title: "Brave Search",
    about: "Search the web and the news.",
    way: "api",
    address: "https://api.search.brave.com/res/v1",
    kinds: ["key"],
    header: "X-Subscription-Token: {key}",
    from: "https://api-dashboard.search.brave.com/app/keys",
    spec: {
      openapi: "3.0.0",
      paths: {
        "/web/search": { get: op("web_search", "View", "Search the web: titles, addresses and snippets.", [{ name: "q", required: true }, { name: "count", type: "integer", about: "At most 20." }, { name: "offset", type: "integer" }, { name: "country", about: "Two letters: se, us." }, { name: "freshness", about: "pd (a day), pw (a week), pm, py." }]) },
        "/news/search": { get: op("news_search", "View", "Search the news.", [{ name: "q", required: true }, { name: "count", type: "integer" }, { name: "freshness" }]) },
      },
    },
  },
]

export const entry = (id: string) => CATALOG.find((e) => e.id === id)

/** The other services of the same family (one app entry for Gmail, Calendar and Drive). */
export const familyOf = (id: string) => {
  const f = entry(id)?.family
  return f ? CATALOG.filter((e) => e.family === f && e.id !== id).map((e) => e.id) : []
}
