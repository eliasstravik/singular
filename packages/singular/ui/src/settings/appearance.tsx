// Settings, Appearance: light, dark, or the same as this device. Kept for you, on every device you sign in on.
import * as React from "react"
import { Monitor, Moon, Sun } from "lucide-react"
import { Segmented } from "@/components/ui/tabs"
import { toast } from "@/components/ui/toast"
import { call, changed } from "@/lib/api"
import { applyTheme, useFrame } from "@/frame/data"
import { useFormat } from "@/lib/format"
import { Head } from "./parts"

export function Appearance() {
  const { frame } = useFrame()
  const f = useFormat()
  const [theme, setTheme] = React.useState(frame.prefs.theme)
  return (
    <>
      <Head title={f.t("section.appearance")} sub={f.t("appearance.sub")} />
      <div className="grid gap-2">
        <span className="text-sm font-medium">{f.t("appearance.theme")}</span>
        <Segmented
          label={f.t("appearance.theme")}
          value={theme}
          onChange={async (v) => {
            setTheme(v)
            applyTheme(v)
            try {
              await call("ui.set_pref", { key: "theme", value: v })
              changed()
            } catch (e: any) {
              toast.error(e.message)
            }
          }}
          options={[
            { value: "light", label: (<><Sun />{f.t("appearance.light")}</>) as any },
            { value: "dark", label: (<><Moon />{f.t("appearance.dark")}</>) as any },
            { value: "system", label: (<><Monitor />{f.t("appearance.device")}</>) as any },
          ]}
        />
      </div>
    </>
  )
}
