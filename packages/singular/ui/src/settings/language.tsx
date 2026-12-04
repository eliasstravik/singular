// The language picker: on You (each person's own, or Automatic) and on Business (the business's, for anyone who picked
// none, and for mail and the Site). Each language is named in itself.
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useFormat, useLanguages } from "@/lib/format"

export function LanguageSelect({ id, value, auto, onChange }: { id: string; value: string; auto?: boolean; onChange: (v: string) => void }) {
  const f = useFormat()
  const items = [...(auto ? [{ value: "auto", label: f.t("you.languageAuto") }] : []), ...useLanguages().map((l) => ({ value: l.tag, label: l.name }))]
  return (
    <Select items={items} value={value} onValueChange={(v) => onChange(String(v))}>
      <SelectTrigger id={id} aria-label={f.t("you.language")} className="w-full sm:w-60">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((x) => (
          <SelectItem key={x.value} value={x.value}>
            {x.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
