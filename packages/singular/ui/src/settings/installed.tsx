// Settings, You, Installed app: Singular installs from the browser with its own icon (no store, no download), and the
// installed app can get a quiet nudge when an approval waits for you. The nudge says only that.
import * as React from "react"
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { call } from "@/lib/api"
import { install, installed, nudgeOff, nudgeOn, nudgeState } from "@/lib/install"
import { useFrame } from "@/frame/data"
import { useFormat } from "@/lib/format"
import { Block, Facts } from "./parts"

export function InstalledApp() {
  const { frame } = useFrame()
  const f = useFormat()
  const app = installed()
  const [state, setState] = React.useState<{ can: boolean; here: boolean; blocked: boolean; key: string | null; devices: number } | undefined>()
  const read = React.useCallback(async () => {
    try {
      const s = await nudgeState()
      const r: any = await call("ui.nudges", s.endpoint ? { endpoint: s.endpoint } : {})
      setState({ can: s.can, here: r.here, blocked: s.blocked, key: r.key, devices: r.devices })
    } catch {
      setState({ can: false, here: false, blocked: false, key: null, devices: 0 })
    }
  }, [])
  React.useEffect(() => void read(), [read])
  const nudgeWords = !state ? "…" : !state.can ? f.t("installed.cannot") : !state.key ? f.t("installed.noVault") : state.blocked ? f.t("installed.blocked") : state.here ? f.t("installed.on") : f.t("installed.off")
  return (
    <Block
      title={f.t("installed.title")}
      hint={app ? f.t("installed.hintInstalled") : f.t("installed.hint", { business: frame.business })}
    >
      <Facts
        rows={[
          [f.t("installed.thisDevice"), app ? f.t("installed.theApp") : f.t("installed.aTab")],
          [f.t("installed.nudges"), app ? nudgeWords : f.t("installed.inTheApp")],
          ...(state?.devices ? ([[f.t("installed.nudgedDevices"), String(state.devices)]] as [string, string][]) : []),
        ]}
      />
      <div className="flex flex-wrap gap-2">
        {!app && (
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              const r = await install()
              r.shown ? toast.success(r.words) : toast(r.words)
            }}
          >
            {f.t("installed.install")}
          </Button>
        )}
        {app && state?.can && state.key && !state.blocked && (
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                if (state.here) await nudgeOff()
                else await nudgeOn(state.key!)
                toast.success(state.here ? f.t("installed.nudgesOff") : f.t("installed.nudgesOn"))
              } catch (e: any) {
                toast.error(e.message)
              }
              void read()
            }}
          >
            {state.here ? f.t("installed.turnOff") : f.t("installed.turnOn")}
          </Button>
        )}
      </div>
    </Block>
  )
}
