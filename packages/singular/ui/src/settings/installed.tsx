// Settings, You, Installed app: Singular installs from the browser with its own icon (no store, no download).
import { toast } from "@/components/ui/toast"
import { Button } from "@/components/ui/button"
import { install, installed } from "@/lib/install"
import { useFrame } from "@/frame/data"
import { useFormat } from "@/lib/format"
import { Block, Facts } from "./parts"

export function InstalledApp() {
  const { frame } = useFrame()
  const f = useFormat()
  const app = installed()
  return (
    <Block
      title={f.t("installed.title")}
      hint={app ? f.t("installed.hintInstalled") : f.t("installed.hint", { business: frame.business })}
    >
      <Facts rows={[[f.t("installed.thisDevice"), app ? f.t("installed.theApp") : f.t("installed.aTab")]]} />
      {!app && (
        <div className="flex flex-wrap gap-2">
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
        </div>
      )}
    </Block>
  )
}
