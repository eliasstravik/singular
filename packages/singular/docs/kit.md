# The screen kit

Everything a screen imports from `@eliasstravik/singular/kit`: the frame's own parts (built on Vercel's UI SDK, in shadcn's look), so a plugin's
screen looks and behaves like the rest, and the ways to reach its tools. Import nothing else for drawing; Tailwind
classes work.

## Reaching tools

| Part | What it is |
| --- | --- |
| `useTool(tool, input?)` | a tool's answer for a screen: `{ data, error, loading, reload }`; reads again after any change |
| `useChannel(channel, (event, data) => …)` | hear a live channel ("bookings.table.7"): the page reads again or changes the moment a tool sends; gives `{ present, refused }` (who is there, when the channel has presence) |
| `call(tool, input?)` | run a tool as the person looking; the screens read again after it. A send, spend or delete from a chat waits for the person's yes |
| `CallError` | what `call` throws: `code`, `message`, `detail` |
| `toast` | a short note at the bottom: `toast.success("Saved.")`, `toast.error(e.message)` |
| `useScreen()` | `{ plugin, view, input, inChat, expanded }` for the screen being drawn |
| `Link`, `useNav` | a link to another page (`/notes/archive`); `useNav().go(path)` |
| `inAChat` | true inside a chat app |
| `useAppTool(name, def, run)` | a tool this screen offers in a chat while it is on screen (an app tool), run here; see below |
| `useHost()` | `{ inChat, mode, width, height, narrow }`: how a chat app shows the screen (inline, or expanded to full screen or a side panel) and the room it gives |
| `icons` | the frame's icons (`icons.Plus`, `icons.Trash2`, …) |
| `cn` | joins class names |
| `useFormat()` | the person's language and their region's way: `f.t("id", values)` (a message), `f.date(d)` ("2026-12-02" in Sweden), `f.day(d)`, `f.time(d)`, `f.dateTime(d)`, `f.dateRange(a, b)`, `f.weekday(d)`, `f.number(n)`, `f.money(120, "SEK")`, `f.ago(at)`, `f.lang`, `f.locale` |
| `usePluginFormat(plugin)` | the same, with the plugin's own words from `messages/<lang>.json` (ICU messages; a missing one is English's) |
| `useLanguages()`, `langName(tag)` | the languages there are (English, built in, and each pack) and each one's own name |

## Tools for the chat's agent

In a chat, a screen offers its plugin's tools to the chat's agent by itself, scoped to the record it was opened on
(its input's `id` and other plain fields fill in the tools that take them). Add a tool only the screen can do with
`useAppTool`: the agent calls it, it runs in the screen as the person, and the screen shows it at once. Through
Singular's connection the agent finds it with `search` and calls it as `tools.screen.<name>(input)`.

```tsx
const [words, setWords] = useState("")
useAppTool(
  "filter",
  { description: "Show only the suggestions whose text has these words.", input: { type: "object", properties: { words: { type: "string" } } } },
  ({ words }) => {
    setWords(words ?? "")
    return { showing: rows.filter((r) => r.text.includes(words ?? "")).length }
  },
)
```

The name: letters, digits, `.`, `_` or `-`. The description's first line is what an agent sees first; `input` is a JSON
Schema for an object; `readOnly: true` for one that changes nothing. A tool that changes data calls the plugin's own
tools with `call(…)`, so a send, spend or delete still waits for the person's yes. Outside a chat it does nothing.

## Parts

| Group | Parts |
| --- | --- |
| Buttons | `Button` (`variant`: default, outline, secondary, ghost, destructive, link; `size`: default, xs, sm, lg, icon, icon-xs, icon-sm, icon-lg), `Kbd` |
| Form | `Field`, `FieldGroup`, `FieldSet`, `FieldLegend`, `FieldLabel`, `FieldDescription`, `FieldError`, `Label`, `Input`, `Textarea`, `Checkbox`, `Switch`, `RadioGroup`, `RadioGroupItem` |
| Pick one | `Select`, `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`, `SelectGroup`, `SelectLabel`, `SelectSeparator` |
| A page of its own | `SubPage` (a back link, a title, the line under it, then the body: `back={{ to, label }}`, `title`, `description`, `actions`), `PageHeader` (the same top alone), `PageFooter` (a form's buttons, the main one last), `ConfirmCard` (asking before something that can't be undone: the consequence and a red button, on the page) |
| Menus | `DropdownMenu`, `DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuItem` (`variant`: destructive), `DropdownMenuCheckboxItem`, `DropdownMenuGroup`, `DropdownMenuLabel`, `DropdownMenuHeader`, `DropdownMenuSeparator`, `DropdownMenuShortcut`, `DropdownMenuSub`, `DropdownMenuSubTrigger`, `DropdownMenuSubContent` |
| Small pop-ups | `Popover`, `PopoverTrigger`, `PopoverContent`, `PopoverTitle`, `PopoverDescription`, `PopoverClose`, `Tooltip`, `TooltipTrigger`, `TooltipContent`, `TooltipProvider`, `Tip` (a tooltip around one thing: `<Tip text="…">…</Tip>`) |
| Dates | `DatePicker` (one day, `value`/`onChange` as "YYYY-MM-DD"), `DateRangePicker` (`{ from, to }`, two months side by side), `Calendar` (the month itself, inline): each in the person's language, the week starting on their day |
| Charts | `ChartContainer` (`config`: each series' `label` and `color`, like `var(--chart-1)`; then `var(--color-<series>)` inside), `ChartTooltip` with `ChartTooltipContent`, `ChartLegend` with `ChartLegendContent`, and Recharts' parts: `BarChart`, `Bar`, `LineChart`, `Line`, `AreaChart`, `Area`, `PieChart`, `Pie`, `Cell`, `XAxis`, `YAxis`, `CartesianGrid`, `LabelList` |
| Cards | `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardAction`, `CardContent`, `CardFooter` |
| Lists | `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableHead`, `TableRow`, `TableCell`, `TableCaption`, `Rows` (in a chat, a `TableBody` or `Rows` shows five, then "Show all") |
| Tabs | `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`, `ViewTabs`, `Segmented` |
| Folding | `Collapsible`, `CollapsibleTrigger`, `CollapsibleContent` (also as `CollapsiblePanel`) |
| Showing | `Badge` (`variant`: default, secondary, outline, destructive, success, warning), `Avatar`, `AvatarImage`, `AvatarFallback`, `Alert`, `AlertTitle`, `AlertDescription`, `AlertAction`, `Separator`, `Skeleton`, `Spinner` |
| Nothing yet | `Empty`, `EmptyHeader`, `EmptyMedia`, `EmptyTitle`, `EmptyDescription`, `EmptyContent` |
| The rest | `toast` (`toast.success`, `toast.error`, `toast("…")`), `cn` (joins class names), `icons` (the frame's set of Lucide icons by name, `icons.Plus`, `icons.Play`), `Link` and `useNav` (move between pages), `call`, `useTool`, `useChannel`, `useScreen`, `useAppTool`, `useHost`, `inAChat`, `CallError` |
| Keys and links | `AddKey` (`account`, `onSaved`: a missing key typed right where it is missing, straight to the vault; see [reference.md](reference.md), "A key people type in place"), `useAddKey` (its `button` and `panel` apart: the button in a page's actions, the field in its body), `openLink(url)` (a page outside: a new tab, or in a chat app through the chat app). Every `<a>` that opens a new tab or leaves the site goes through the chat app by itself. |

## No pop-ups: a page of its own

Singular has no dialogs, alert dialogs, sheets or drawers: a pop-up with a form looks wrong in a chat's small view and
on a phone. A form, or a question with a yes, gets a page of its own in the same tab, with a back link: a view of its
own (`views/new.tsx` at `/crm/new`), or `SubPage` drawn in place while the address says so (`/crm?add=1`). Menus,
selects, popovers that pick something, tooltips and toasts stay: they do not cover the page.

- A page with tabs: the form is another tab (Plugins has Installed, Browse and Add).
- A page without tabs: the form is a page under it, with a back link (Members, then Invite).
- Removing or deleting: a `ConfirmCard` on a page of its own, with what happens spelled out and a red button.

`singular check` refuses a screen that imports `Dialog`, `AlertDialog`, `Sheet` or `Drawer` from the kit.

## A form on a page of its own, with a pick-one list

`views/new.tsx`, at `/crm/new`; the list's "Add a deal" is a `Link` to it.

```tsx
import * as React from "react"
import { Button, call, Field, FieldError, FieldGroup, FieldLabel, Input, PageFooter, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SubPage, toast, useNav } from "@eliasstravik/singular/kit"

const STAGES = { lead: "Lead", talking: "Talking", won: "Won" }

export default function NewDeal() {
  const { go } = useNav()
  const [name, setName] = React.useState("")
  const [stage, setStage] = React.useState("lead")
  const [error, setError] = React.useState("")
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      await call("crm.add", { name, stage })
      toast.success("Added.")
      go("/crm")
    } catch (err: any) {
      setError(err.message)
    }
  }
  return (
    <SubPage back={{ to: "/crm", label: "Deals" }} title="Add a deal" description="It starts in the stage you pick.">
      <form onSubmit={save} className="flex flex-col gap-6">
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="name">Name</FieldLabel>
            <Input id="name" value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
          <Field>
            <FieldLabel>Stage</FieldLabel>
            <Select items={Object.entries(STAGES).map(([value, label]) => ({ value, label }))} value={stage} onValueChange={(v) => setStage(String(v))}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(STAGES).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <FieldError>{error}</FieldError>
        </FieldGroup>
        <PageFooter>
          <Button type="button" variant="outline" onClick={() => go("/crm")}>
            Cancel
          </Button>
          <Button type="submit">Add</Button>
        </PageFooter>
      </form>
    </SubPage>
  )
}
```

Asking before a delete, on that deal's own page (`/crm/remove?id=7`):

```tsx
<SubPage back={{ to: `/crm/deal?id=${deal.id}`, label: deal.name }} title={`Remove ${deal.name}`}>
  <ConfirmCard
    title={`Remove ${deal.name}?`}
    description="It leaves the list for everyone. Its notes go too."
    action={<Button variant="destructive" onClick={remove}>Remove {deal.name}</Button>}
  />
</SubPage>
```

A trigger takes its look with `render`, as `DropdownMenuTrigger render={<Button />}`. `Select` takes
its `items` (`{ value: label }`) so the closed list shows the label of what is picked.

## Dates and a chart

```tsx
import { Bar, BarChart, ChartContainer, ChartTooltip, ChartTooltipContent, DatePicker, XAxis, useFormat, useTool } from "@eliasstravik/singular/kit"
import { useState } from "react"

export default function Sales() {
  const f = useFormat()
  const [day, setDay] = useState<string | undefined>()
  const sales = useTool<{ month: string; won: number }[]>("sales.by_month", { from: day })
  return (
    <>
      <DatePicker value={day} onChange={setDay} />
      <ChartContainer config={{ won: { label: "Won", color: "var(--chart-1)" } }} className="h-56 w-full" aria-label="Deals won each month">
        <BarChart data={sales.data ?? []}>
          <XAxis dataKey="month" tickLine={false} axisLine={false} />
          <ChartTooltip content={<ChartTooltipContent valueFormat={(n) => f.money(n, "SEK")} />} />
          <Bar dataKey="won" fill="var(--color-won)" radius={4} />
        </BarChart>
      </ChartContainer>
    </>
  )
}
```

## Words in the person's language

Every word a screen shows goes through a message file, never written in the code (a check fails on new ones). A
plugin's words go in `messages/en.json` (complete), in the ICU message format (FormatJS reads it): `{ "shop.hello": "Hello {name}", "shop.items": "{n, plural, one {# item} other {# items}}" }`. A screen
reads them with `const f = usePluginFormat(useScreen().plugin)` and `f.t("shop.hello", { name })`; a missing one is
English's. The person picks their language in Settings, You (or Automatic: their browser's, then the business's);
a Site page gets the visitor's as `lang` and `locale`. Dates, numbers and money always go through `f`, never a fixed
locale.

Singular is in English. Another language is a pack: the repo's `languages/<tag>.json` holds the frame's messages
(the package's `messages/en.json`, same ids, translated), and a plugin's own `messages/<tag>.json` holds its words.
An agent makes a pack from English's files; once it is there, the language is there to pick.
