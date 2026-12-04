// A plugin's page in the frame: its screen, with Share and a menu in the header.
import * as React from "react"
import { Ellipsis, Users } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useTool } from "@/lib/hooks"
import { useFormat } from "@/lib/format"
import { withParts } from "@/lib/rich"
import { Link, useNav } from "@/lib/router"
import { inChat } from "@/lib/api"
import { Problem, Screen } from "@/screen"
import { useFrame } from "./data"
import { toast } from "@/components/ui/toast"
import { install } from "@/lib/install"

/** "Install as an app": the browser's own offer for this page's app, or what to choose in its menu. */
export async function installApp() {
  const r = await install()
  if (!r.shown) toast(r.words)
  else toast.success(r.words)
}

export type PluginInfo = {
  name: string
  title: string
  about: string
  state: "running" | "failed"
  problem?: string
  missing: string[]
  views: string[]
  maker: { id: string; name: string } | null
  mine: boolean
  mayShare: boolean
  mayChange: boolean
  mayMenu: boolean
  /** Switched off: out of the sidebar, its tools stop answering. */
  off?: boolean
  /** It installs as its own app from its page. */
  app?: boolean
  /** Its public pages: where they are, and whether they are open now. */
  publicPages?: { address: string; open: boolean }
}

export function usePluginPage(plugin: string | undefined, view: string | undefined) {
  const { expand } = React.useContext(ExpandCtx)
  const info = useTool<PluginInfo>(plugin ? "ui.plugin" : null, { plugin })
  const p = info.data?.name === plugin ? info.data : undefined
  const v = view ?? p?.views[0]
  const { go } = useNav()
  const f = useFormat()
  if (!plugin) return { info: undefined, actions: null, surface: {}, view: v, error: undefined, expand }
  const actions = p && p.state === "running" && (
    <div className="flex items-center gap-1">
      {p.mayShare && (
        <Button variant="outline" size="sm" className="max-sm:hidden" onClick={() => go(`/${p.name}/details/share`)}>
          <Users />
          {f.t("pluginPage.share")}
        </Button>
      )}
      {p.mayMenu && (
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="size-7" aria-label={f.t("frame.more")} />}>
            <Ellipsis />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {p.mayShare && (
              <DropdownMenuItem className="sm:hidden" onClick={() => go(`/${p.name}/details/share`)}>
                {f.t("pluginPage.share")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => go(`/${p.name}/details`)}>{f.t("frame.details")}</DropdownMenuItem>
            {p.app && !inChat && <DropdownMenuItem onClick={() => void installApp()}>{f.t("details.installApp")}</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
  return {
    info: p,
    error: info.error,
    view: v,
    expand,
    actions,
    surface: {},
  }
}

/** In a chat, Expand: the screen grows to the whole page. */
export const ExpandCtx = React.createContext<{ expand?: () => void; expanded: boolean }>({ expanded: !inChat })

export function PluginPage({ page }: { page: ReturnType<typeof usePluginPage> }) {
  const { frame } = useFrame()
  const f = useFormat()
  const p = page.info
  if (page.error) return <Problem title={page.error.code === "not_shared" ? page.error.message : f.t("pluginPage.couldNotOpen")} text={page.error.code === "not_shared" ? undefined : page.error.message} />
  if (!p) return null
  if (p.state === "failed")
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
        <Problem title={f.t("pluginPage.didNotLoad", { title: p.title })} text={p.problem} />
        <p className="text-base text-pretty text-muted-foreground sm:text-sm">
          {f.t("pluginPage.failedHint", { name: p.name, business: frame.business, who: p.maker ? (p.maker.name === "you" ? "you" : "other") : "none", maker: p.maker?.name ?? "" })}
        </p>
      </div>
    )
  if (p.off)
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
        <Problem title={f.t("pluginPage.switchedOff", { title: p.title })} text={undefined} />
        <p className="text-base text-pretty text-muted-foreground sm:text-sm">
          {p.mayChange
            ? withParts(f, "pluginPage.offHint", {}, {
                link: (
                  <Link to={`/${p.name}/details`} className="underline underline-offset-4">
                    {f.t("pluginPage.offLink")}
                  </Link>
                ),
              })
            : f.t("pluginPage.offHintOther", { who: p.maker && p.maker.name !== "you" ? "named" : "maker", maker: p.maker?.name ?? "" })}
        </p>
      </div>
    )
  if (!page.view) return <p className="text-base text-muted-foreground sm:text-sm">{p.about}</p>
  return (
    <div className="flex flex-col gap-4">
      {p.missing.length > 0 && (
        <p className="rounded-lg border border-dashed px-3 py-2 text-base text-pretty text-muted-foreground sm:text-sm">
          {f.t("pluginPage.missing", { title: p.title, list: p.missing.join(", "), count: p.missing.length, who: p.maker && p.maker.name !== "you" ? "named" : "maker", maker: p.maker?.name ?? "" })}
        </p>
      )}
      <Screen info={{ plugin: p.name, view: page.view, title: p.title, inChat, expanded: true }} />
    </div>
  )
}
