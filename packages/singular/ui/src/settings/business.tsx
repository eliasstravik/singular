// Settings, Business: the name, second line, logo and colour the sidebar's top shows (and the tab's icon). Owners and
// admins change them; everyone else sees them.
import { useFormat } from "@/lib/format"
import { LanguageSelect } from "./language"
import * as React from "react"
import { ImageUp, Trash2 } from "lucide-react"
import { FileInput, FileInputTrigger } from "@ui-sdk/react/file-input"
import { cn } from "cn"
import { Button, buttonVariants } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { toast } from "@/components/ui/toast"
import { call, changed } from "@/lib/api"
import { brandOf, isAdmin, useFrame } from "@/frame/data"
import { readableOn } from "@/frame/sidebar"
import { Block, Facts, Head } from "./parts"

const SWATCHES = ["#171717", "#2563eb", "#7c3aed", "#db2777", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#0d9488"]

function Preview({ name, tagline, color, logo }: { name: string; tagline: string; color: string; logo?: string }) {
  const f = useFormat()
  return (
    <div role="img" aria-label={f.t("business.preview")} className="flex w-64 items-center gap-2 rounded-lg border bg-sidebar p-2 text-sidebar-foreground">
      <div className="flex aspect-square size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-sidebar-primary text-sidebar-primary-foreground" style={color && !logo ? { backgroundColor: color, color: readableOn(color) } : undefined}>
        {logo ? <img src={logo} alt="" className="size-full object-cover" /> : <span className="text-sm font-semibold">{(name.trim()[0] ?? "S").toUpperCase()}</span>}
      </div>
      <div className="grid flex-1 text-left text-sm leading-tight">
        <span className="truncate font-medium">{name || f.t("business.yourBusiness")}</span>
        {tagline ? <span className="truncate text-xs">{tagline}</span> : null}
      </div>
    </div>
  )
}

const readFile = (f: File) =>
  new Promise<string>((ok, no) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result))
    r.onerror = () => no(r.error)
    r.readAsDataURL(f)
  })

export function Business() {
  const { frame } = useFrame()
  const f = useFormat()
  const b = brandOf(frame)
  const admin = isAdmin(frame)
  const [name, setName] = React.useState(b.name)
  const [tagline, setTagline] = React.useState(b.tagline ?? "")
  const [color, setColor] = React.useState(b.color ?? "")
  const [logo, setLogo] = React.useState<string | null | undefined>(undefined)
  const [busy, setBusy] = React.useState(false)
  const shownLogo = logo === undefined ? b.logo : (logo ?? undefined)
  if (!admin)
    return (
      <>
        <Head title={f.t("section.business")} sub={f.t("business.subReadOnly", { name: b.name })} />
        <div className="grid gap-6">
          <Preview name={b.name} tagline={b.tagline ?? ""} color={b.color ?? ""} logo={b.logo} />
          <Facts rows={[[f.t("business.name"), b.name], [f.t("business.tagline"), b.tagline || f.t("business.taglineNone")], [f.t("business.colour"), b.color || f.t("business.colourStandardOne")]]} />
        </div>
      </>
    )
  const dirty = name.trim() !== b.name || tagline.trim() !== (b.tagline ?? "") || color !== (b.color ?? "") || logo !== undefined
  const save = async () => {
    setBusy(true)
    try {
      await call("ui.business", { name: name.trim(), tagline: tagline.trim(), color, ...(logo !== undefined ? { logo: logo ?? "" } : {}) })
      toast.success(f.t("business.saved"))
      setLogo(undefined)
      changed()
    } catch (e: any) {
      toast.error(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Head title={f.t("section.business")} sub={f.t("business.sub")} />
      <form
        className="grid max-w-xl gap-8"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Preview name={name.trim()} tagline={tagline.trim()} color={color} logo={shownLogo} />
        <FieldGroup>
          <Field>
            <FieldLabel>{f.t("business.name")}</FieldLabel>
            <Input name="name" value={name} onValueChange={(v: string) => setName(v)} maxLength={60} required />
          </Field>
          <Field>
            <FieldLabel>{f.t("business.tagline")}</FieldLabel>
            <Input name="tagline" value={tagline} onValueChange={(v: string) => setTagline(v)} maxLength={80} placeholder={f.t("business.taglinePlaceholder")} />
            <FieldDescription>{f.t("business.taglineHint")}</FieldDescription>
          </Field>
          <div className="grid gap-2">
            <span className="text-sm font-medium">{f.t("business.logo")}</span>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex size-12 items-center justify-center overflow-hidden rounded-lg border bg-muted/40">{shownLogo ? <img src={shownLogo} alt={f.t("business.logoAlt")} className="size-full object-cover" /> : <ImageUp className="size-5 text-muted-foreground" />}</div>
              <FileInput
                accept={["image/png", "image/jpeg", "image/webp"]}
                maxSize={512 * 1024}
                onReject={() => toast.error(f.t("business.logoRejected"))}
                onValueChange={async (files: File[]) => {
                  const file = files[0]
                  if (file) setLogo(await readFile(file))
                }}
              >
                <FileInputTrigger className={buttonVariants({ variant: "outline", size: "sm" })}>{shownLogo ? f.t("business.logoReplace") : f.t("business.logoUpload")}</FileInputTrigger>
              </FileInput>
              {shownLogo && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setLogo(null)}>
                  <Trash2 />
                  {f.t("business.logoRemove")}
                </Button>
              )}
            </div>
            <p className="text-sm text-muted-foreground">{f.t("business.logoHint")}</p>
          </div>
          <div className="grid gap-2">
            <span className="text-sm font-medium" id="colour">
              {f.t("business.colour")}
            </span>
            <div role="radiogroup" aria-labelledby="colour" className="flex flex-wrap items-center gap-2">
              <Button type="button" role="radio" aria-checked={!color} variant="outline" size="sm" onClick={() => setColor("")} className={cn(!color && "ring-2 ring-ring")}>
                {f.t("business.colourStandard")}
              </Button>
              {SWATCHES.map((c) => (
                <Button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} variant="ghost" onClick={() => setColor(c)} className={cn("size-8 rounded-full p-0 ring-offset-2 ring-offset-background", color === c && "ring-2 ring-ring")}>
                  <span className="size-6 rounded-full" style={{ backgroundColor: c }} />
                </Button>
              ))}
              <Input aria-label={f.t("business.colourHex")} value={color} onValueChange={(v: string) => setColor(v.trim().toLowerCase())} placeholder="#2563eb" className="h-8 w-28 font-mono" pattern="#[0-9a-fA-F]{6}" />
            </div>
          </div>
        </FieldGroup>
        <div>
          <Button type="submit" disabled={!dirty || busy || !name.trim()}>
            {busy && <Spinner />}
            {f.t("common.save")}
          </Button>
        </div>
      </form>
      <div className="mt-10 max-w-xl">
        <Block title={f.t("business.language")} hint={f.t("business.languageHint")}>
          <LanguageSelect
            id="business-language"
            value={frame.language ?? "en"}
            onChange={async (v) => {
              try {
                await call("ui.business", { language: v })
                changed()
              } catch (e: any) {
                toast.error(e.message)
              }
            }}
          />
        </Block>
      </div>
    </>
  )
}
