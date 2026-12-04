// Settings, You: your name, your agent's address and the app the hand-over opens, where you are signed in.
import * as React from "react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { call, changed, inChat } from "@/lib/api"
import { useTool } from "@/lib/hooks"
import { ago } from "@/lib/time"
import { Segmented } from "@/components/ui/tabs"
import { useFrame } from "@/frame/data"
import { useFormat } from "@/lib/format"
import { LanguageSelect } from "./language"
import { APPS } from "@/lib/handover"
import { Block, CopyRow, Facts, Head } from "./parts"
import { InstalledApp } from "./installed"
import { YourAgents } from "./agents"
import { Feedback } from "./feedback"

type Me = { id: string; name: string; email: string; role: string; secondStep: string; recoveryCodesLeft?: number; passkeysHere?: boolean; passkeys?: { name: string; made: string }[]; signedIn: { device: string; lastSeen: string }[]; agentAddress: string }

export function You() {
  const { frame, signedIn } = useFrame()
  const f = useFormat()
  const me = useTool<Me>("members.me")
  const [name, setName] = React.useState<string | undefined>()
  const [app, setApp] = React.useState(frame.prefs.handover)
  const m = me.data
  const pref = async (key: string, value: string) => {
    try {
      await call("ui.set_pref", { key, value })
      changed()
    } catch (e: any) {
      toast.error(e.message)
    }
  }
  const saveName = async () => {
    if (name === undefined || !m || name.trim() === m.name) return
    try {
      await call("members.rename", { name })
      toast.success(f.t("you.saved"))
      changed()
    } catch (e: any) {
      toast.error(e.message)
    }
  }
  if (me.error) return <p className="text-base text-destructive sm:text-sm">{me.error.message}</p>
  if (!m) return null
  const admin = m.role === "Owner" || m.role === "Admin"
  return (
    <>
      <Head title={f.t("section.you")} sub={f.t("you.sub")} />
      <Block title={f.t("you.profile")}>
        <form
          className="flex max-w-xs flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            void saveName()
          }}
        >
          <Input name="name" aria-label={f.t("you.name")} value={name ?? m.name} onValueChange={(v: string) => setName(v)} onBlur={saveName} className="max-sm:text-base" />
        </form>
        <Facts
          rows={[
            [f.t("you.email"), f.t("you.emailValue", { email: m.email, how: f.t(m.role === "Owner" ? "you.emailOwnRow" : admin ? "you.emailOwner" : "you.emailAdmin") })],
            [f.t("you.role"), m.role],
            [f.t("you.secondStep"), m.secondStep],
          ]}
        />
      </Block>
      {frame.mode !== "dev" && !inChat && (
        <Block title={f.t("you.waysToSignIn")} hint={f.t("you.waysToSignInHint")}>
          <Facts
            rows={[
              [f.t("you.passkeys"), m.passkeys?.length ? m.passkeys.map((k) => k.name).join(", ") : m.passkeysHere === false ? f.t("you.passkeysNeedDomain") : f.t("you.noneYet")],
              ...(m.recoveryCodesLeft !== undefined ? [[f.t("you.recoveryCodes"), m.recoveryCodesLeft ? f.t("you.recoveryCodesLeft", { count: m.recoveryCodesLeft }) : f.t("you.recoveryCodesNone")] as [string, string]] : []),
            ]}
          />
          <div className="flex flex-wrap gap-2">
            {m.passkeysHere !== false && (
              <a href="/sign-in/passkey/add" className="inline-flex h-8 items-center rounded-md border px-3 text-sm font-medium hover:bg-accent">
                {f.t("you.makePasskey")}
              </a>
            )}
            {m.recoveryCodesLeft !== undefined && (
              <a href="/sign-in/recovery" className="inline-flex h-8 items-center rounded-md border px-3 text-sm font-medium hover:bg-accent">
                {m.recoveryCodesLeft ? f.t("you.newRecoveryCodes") : f.t("you.makeRecoveryCodes")}
              </a>
            )}
          </div>
        </Block>
      )}
      <Block title={f.t("you.language")} hint={f.t("you.languageHint")}>
        <LanguageSelect id="you-language" auto value={frame.prefs.language ?? "auto"} onChange={(v) => void pref("language", v)} />
      </Block>
      <Block title={f.t("you.agent")} hint={f.t("you.agentHint")}>
        <CopyRow value={m.agentAddress} />
        <div className="flex flex-col gap-2">
          <p className="text-base text-muted-foreground sm:text-sm">{f.t("you.handoverOpens")}</p>
          <Segmented
            label={f.t("you.handoverApp")}
            value={app}
            onChange={(v) => {
              setApp(v)
              void pref("handover", v)
            }}
            options={APPS.map((a) => ({ value: a.value, label: a.label }))}
          />
        </div>
      </Block>
      <YourAgents guest={m.role === "Guest"} />
      <Block title={f.t("you.signedIn")}>
        <Facts rows={m.signedIn.length ? m.signedIn.map((s, i) => [i === 0 && signedIn ? f.t("you.deviceMaybeThis", { device: s.device }) : s.device, ago(s.lastSeen) === f.t("time.justNow") ? f.t("you.now") : ago(s.lastSeen)] as [string, string]) : [[f.t("you.thisBrowser"), frame.mode === "dev" ? f.t("you.devOwner") : f.t("you.now")]]} />
        <div>
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                await call("members.sign_out_everywhere")
                if (signedIn && !inChat) window.location.href = "/sign-in"
                else toast.success(f.t("you.signedOutEverywhere"))
              } catch (e: any) {
                toast.error(e.message)
              }
            }}
          >
            {f.t("you.signOutEverywhere")}
          </Button>
        </div>
      </Block>
      {!inChat && <InstalledApp />}
      <Feedback />
    </>
  )
}
