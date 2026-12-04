// Settings, Mail (owners and admins): whether mails are really sent or caught in the mailbox, how they are sent (the
// sending service by name, the address they come from), the last mails and how each went, the mailbox, and the
// do-not-send list. The service's key is the account named mail, added on Accounts.
import * as React from "react"
import { toast } from "@/components/ui/toast"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { call, changed } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { Link } from "@/lib/router"
import { ago } from "@/lib/time"
import { useFormat, type Format } from "@/lib/format"
import { Block, Facts } from "./parts"

type Sender = { id: string; title: string; api: string; header: string }
type Status = { sending: string; sender: string; senderTitle: string; senders: Sender[]; from: string | null; api: string | null; account: string; lastDay: Record<string, number>; doNotSend: number }
type Sent = { id: string; to: string; kind: string; subject: string; state: string; tries: number; error?: string; at: string }
type Caught = { id: string; to: string; subject: string; text: string; at: string }

const STATE: Record<string, string> = { queued: "mail.stateQueued", sending: "mail.stateSending", sent: "mail.stateSent", caught: "mail.stateCaught", failed: "mail.stateFailed" }
const DAY: Record<string, string> = { queued: "mail.dayQueued", sending: "mail.daySending", sent: "mail.daySent", caught: "mail.dayCaught", failed: "mail.dayFailed" }
const stateLabel = (f: Format, k: string) => (STATE[k] ? f.t(STATE[k]) : k)

export function Mail() {
  const f = useFormat()
  const s = useTool<Status>("mail.status")
  const [sender, setSender] = React.useState("json")
  const [from, setFrom] = React.useState("")
  const [api, setApi] = React.useState("")
  React.useEffect(() => {
    if (s.data) {
      setSender(s.data.sender)
      setFrom(s.data.from ?? "")
      setApi(s.data.api ?? "")
    }
  }, [s.data])
  if (s.error) return <p className="text-base text-destructive sm:text-sm">{s.error.message}</p>
  const v = s.data
  if (!v) return null
  const picked = v.senders.find((x) => x.id === sender) ?? v.senders[0]!
  const day = Object.entries(v.lastDay).map(([k, n]) => (DAY[k] ? f.t(DAY[k], { count: n }) : f.t("mail.dayOther", { count: n, state: k }))).join(", ")
  return (
    <>
      <Block title={f.t("section.mail")} hint={f.t("mail.hint")}>
        <Facts
          rows={[
            [f.t("mail.now"), v.sending],
            [f.t("mail.service"), v.senderTitle],
            [f.t("mail.from"), v.from ?? f.t("mail.notSet")],
            [f.t("mail.itsKey"), v.account === "ready" ? f.t("mail.ready") : <Link key="key" to="/settings/accounts/add" className="underline underline-offset-4">{f.t("mail.addAccount")}</Link>],
            [f.t("mail.lastDay"), day || f.t("mail.noMails")],
            [f.t("mail.doNotSend"), f.t("mail.addresses", { count: v.doNotSend })],
          ]}
        />
      </Block>
      <Block title={f.t("mail.howSent")} hint={f.t("mail.howSentHint", { header: picked.header })}>
        <form
          className="flex max-w-md flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault()
            try {
              await call("mail.set", { sender, from: from.trim(), api: api.trim() })
              toast.success(f.t("mail.saved"))
              changed()
            } catch (err: any) {
              toast.error(err.message)
            }
          }}
        >
          <Field>
            <FieldLabel htmlFor="mail-sender">{f.t("mail.sendingService")}</FieldLabel>
            <Select
              items={v.senders.map((x) => ({ value: x.id, label: x.title }))}
              value={sender}
              onValueChange={(x) => {
                const next = v.senders.find((y) => y.id === String(x))
                setSender(String(x))
                if (next?.api) setApi(next.api)
              }}
            >
              <SelectTrigger id="mail-sender" aria-label={f.t("mail.sendingService")} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {v.senders.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="mail-from">{f.t("mail.from")}</FieldLabel>
            <Input id="mail-from" placeholder={f.t("mail.fromPlaceholder")} value={from} onChange={(e) => setFrom(e.target.value)} className="max-sm:text-base" />
          </Field>
          <Field>
            <FieldLabel htmlFor="mail-api">{f.t("mail.serviceAddress")}</FieldLabel>
            <Input id="mail-api" type="url" placeholder="https://" value={api} onChange={(e) => setApi(e.target.value)} className="max-sm:text-base" />
            {picked.id === "json" && <FieldDescription>{f.t("mail.jsonHint")}</FieldDescription>}
          </Field>
          <div>
            <Button type="submit" variant="outline" size="sm">
              {f.t("common.save")}
            </Button>
          </div>
        </form>
      </Block>
      <Outbox />
      <Mailbox />
      <DoNotSend />
    </>
  )
}

function Outbox() {
  const f = useFormat()
  const l = useTool<Sent[]>("mail.outbox")
  return (
    <Block title={f.t("mail.lastMails")} hint={f.t("mail.lastMailsHint")}>
      {l.data?.length ? (
        <ul className="divide-y divide-foreground/5">
          {l.data.slice(0, 30).map((m) => (
            <li key={m.id} className="flex items-start gap-3 py-2.5">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{m.subject}</span>
                <span className="truncate text-sm text-muted-foreground">
                  {m.to} · {ago(m.at)}
                  {m.error ? ` · ${m.error}` : ""}
                </span>
              </span>
              <Badge variant={m.state === "failed" ? "destructive" : "secondary"}>{stateLabel(f, m.state)}</Badge>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{f.t("mail.noMailsYet")}</p>
      )}
    </Block>
  )
}

function Mailbox() {
  const f = useFormat()
  const l = useTool<Caught[]>("mail.mailbox")
  return (
    <Block title={f.t("mail.mailbox")} hint={f.t("mail.mailboxHint")}>
      {l.data?.length ? (
        <ul className="divide-y divide-foreground/5">
          {l.data.slice(0, 30).map((m) => (
            <li key={m.id} className="py-2.5">
              <Collapsible>
                <CollapsibleTrigger className="flex w-full min-w-0 flex-col items-start rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                  <span className="truncate text-sm font-medium">{m.subject}</span>
                  <span className="truncate text-sm text-muted-foreground">
                    {m.to} · {ago(m.at)}
                  </span>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <pre className="mt-2 max-w-full overflow-x-auto rounded-md bg-muted/50 p-3 font-sans text-sm whitespace-pre-wrap">{m.text}</pre>
                </CollapsibleContent>
              </Collapsible>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{f.t("mail.mailboxEmpty")}</p>
      )}
    </Block>
  )
}

function DoNotSend() {
  const f = useFormat()
  const l = useTool<{ address: string; why: string; at: string }[]>("mail.do_not_send")
  return (
    <Block title={f.t("mail.doNotSend")} hint={f.t("mail.doNotSendHint")}>
      {l.data?.length ? (
        <ul className="divide-y divide-foreground/5">
          {l.data.map((d) => (
            <li key={d.address} className="flex items-center gap-3 py-2.5">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{d.address}</span>
                <span className="truncate text-sm text-muted-foreground">
                  {d.why} · {ago(d.at)}
                </span>
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={async () => {
                  try {
                    await call("mail.send_again", { address: d.address })
                    toast.success(f.t("mail.sendsAgain", { address: d.address }))
                    changed()
                  } catch (e: any) {
                    toast.error(e.message)
                  }
                }}
              >
                {f.t("mail.sendAgain")}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{f.t("mail.noAddresses")}</p>
      )}
    </Block>
  )
}
