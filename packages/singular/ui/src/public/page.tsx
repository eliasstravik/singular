// A Site page, as anyone (or a signed-in user) sees it: the server drew it first; here the browser takes over with
// the same page, the same data and the Site's layout around it, so nothing jumps. A page with no layout gets the
// business's name under it. It reaches only the tools its plugin opens to the public, or to users.
import * as React from "react"
import { boot, loadScreen, onPublic } from "@/lib/api"
import { useFormat } from "@/lib/format"

type Comp = React.ComponentType<any>

/** Load the page's and the layout's code before the first draw, so the browser's first picture is the server's. */
let loaded: { page?: Comp; layout?: Comp; error?: string } = {}
export async function preloadSite(): Promise<void> {
  const p = onPublic
  if (!p) return
  const [page, layout] = await Promise.all([loadScreen(p.plugin, `${p.folder ?? "public"}:${p.page}`), p.layout ? loadScreen(p.layout, "public:_layout") : Promise.resolve(undefined)])
  loaded = { page: page.comp, layout: layout?.comp, error: page.error }
}

export function PublicPage() {
  const { page: Page, layout: Layout, error } = loaded
  const f = useFormat()
  const p = onPublic!
  const business = boot.business ?? ""
  const props = { data: p.data ?? null, params: p.params ?? {}, user: p.user ?? null, base: p.base ?? `/p/${p.plugin}`, nav: p.nav ?? [], business, path: p.path ?? location.pathname }
  const body = Page ? <Page {...props} /> : <p className="text-muted-foreground">{error ?? f.t("public.notAvailable")}</p>
  if (Layout)
    return (
      <Layout {...props} base={p.layoutBase ?? props.base}>
        <div data-singular-page="">{body}</div>
      </Layout>
    )
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4 py-8 sm:px-6 sm:py-12">{body}</main>
      <footer className="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 pb-8 text-base text-muted-foreground sm:px-6 sm:text-sm">
        <span className="truncate">{business}</span>
      </footer>
    </div>
  )
}
