// Calendar, DatePicker and DateRangePicker: shadcn's calendar (react-day-picker) in the kit's look. A picker is a
// popover that picks something, which Singular allows; it is never a pop-up form. Dates go in and out as plain
// "YYYY-MM-DD" text, the same an agent reads and writes.
import * as React from "react"
import { DayPicker, getDefaultClassNames, type DateRange } from "react-day-picker"
import { ChevronLeft, ChevronRight, CalendarDays } from "lucide-react"
import { cn } from "cn"
import { Button, buttonVariants } from "./button"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"
import { dayLocale, useFormat } from "../../lib/format"

export type CalendarProps = React.ComponentProps<typeof DayPicker>

export function Calendar({ className, classNames, showOutsideDays = true, ...props }: CalendarProps) {
  const d = getDefaultClassNames()
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      locale={dayLocale()}
      className={cn("bg-background p-3 [--cell-size:2rem]", className)}
      classNames={{
        root: cn("w-fit", d.root),
        months: cn("relative flex flex-col gap-4 md:flex-row", d.months),
        month: cn("flex w-full flex-col gap-4", d.month),
        nav: cn("absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1", d.nav),
        button_previous: cn(buttonVariants({ variant: "ghost" }), "size-(--cell-size) p-0 select-none aria-disabled:opacity-50", d.button_previous),
        button_next: cn(buttonVariants({ variant: "ghost" }), "size-(--cell-size) p-0 select-none aria-disabled:opacity-50", d.button_next),
        month_caption: cn("flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)", d.month_caption),
        caption_label: cn("text-sm font-medium select-none", d.caption_label),
        month_grid: "w-full border-collapse",
        weekdays: cn("flex", d.weekdays),
        weekday: cn("flex-1 rounded-md text-[0.8rem] font-normal text-foreground select-none", d.weekday),
        week: cn("mt-2 flex w-full", d.week),
        day: cn("group/day relative aspect-square h-full w-full p-0 text-center select-none [&:first-child[data-selected=true]_button]:rounded-l-md [&:last-child[data-selected=true]_button]:rounded-r-md", d.day),
        range_start: cn("rounded-l-md bg-accent", d.range_start),
        range_middle: cn("rounded-none", d.range_middle),
        range_end: cn("rounded-r-md bg-accent", d.range_end),
        today: cn("rounded-md bg-accent text-accent-foreground data-[selected=true]:rounded-none", d.today),
        outside: cn("text-muted-foreground aria-selected:text-muted-foreground", d.outside),
        disabled: cn("text-muted-foreground opacity-50", d.disabled),
        hidden: cn("invisible", d.hidden),
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation, className: c, ...p }) => (orientation === "left" ? <ChevronLeft className={cn("size-4", c)} {...p} /> : <ChevronRight className={cn("size-4", c)} {...p} />),
        DayButton: ({ className: c, day, modifiers, ...p }) => {
          const ref = React.useRef<HTMLButtonElement>(null)
          React.useEffect(() => {
            if (modifiers.focused) ref.current?.focus()
          }, [modifiers.focused])
          return (
            <button
              ref={ref}
              data-day={day.isoDate}
              data-selected={modifiers.selected && !modifiers.range_start && !modifiers.range_end && !modifiers.range_middle}
              data-range-start={modifiers.range_start}
              data-range-end={modifiers.range_end}
              data-range-middle={modifiers.range_middle}
              className={cn(
                buttonVariants({ variant: "ghost", size: "icon" }),
                "flex aspect-square size-auto w-full min-w-(--cell-size) flex-col gap-1 leading-none font-normal data-[range-end=true]:rounded-md data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground data-[range-middle=true]:rounded-none data-[range-middle=true]:bg-accent data-[range-middle=true]:text-accent-foreground data-[range-start=true]:rounded-md data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[selected=true]:bg-primary data-[selected=true]:text-primary-foreground",
                c,
              )}
              {...p}
            />
          )
        },
      }}
      {...props}
    />
  )
}

/** "YYYY-MM-DD" to a date at local midnight, and back. */
const toDate = (s?: string) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10))) : undefined)
const toText = (d?: Date) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : undefined)

/** One date, picked from a calendar in a popover. value and onChange are "YYYY-MM-DD". */
export function DatePicker({ value, onChange, placeholder, id, disabled, className }: { value?: string; onChange: (v: string | undefined) => void; placeholder?: string; id?: string; disabled?: boolean; className?: string }) {
  const [open, setOpen] = React.useState(false)
  const f = useFormat()
  const date = toDate(value)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button id={id} variant="outline" disabled={disabled} data-empty={!date} className={cn("w-full justify-start text-left font-normal data-[empty=true]:text-muted-foreground sm:w-60", className)}>
            <CalendarDays />
            {date ? f.date(date) : (placeholder ?? f.t("kit.pickDate"))}
          </Button>
        }
      />
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={date}
          defaultMonth={date}
          onSelect={(d) => {
            onChange(toText(d))
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

/** A span of dates, from and to, picked from two months side by side. value and onChange are "YYYY-MM-DD". */
export function DateRangePicker({ value, onChange, placeholder, id, disabled, className }: { value?: { from?: string; to?: string }; onChange: (v: { from?: string; to?: string }) => void; placeholder?: string; id?: string; disabled?: boolean; className?: string }) {
  const f = useFormat()
  const range: DateRange | undefined = value?.from ? { from: toDate(value.from), to: toDate(value.to) } : undefined
  const label = range?.from ? (range.to ? f.dateRange(range.from, range.to) : f.date(range.from)) : (placeholder ?? f.t("kit.pickDates"))
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button id={id} variant="outline" disabled={disabled} data-empty={!range?.from} className={cn("w-full justify-start text-left font-normal data-[empty=true]:text-muted-foreground sm:w-72", className)}>
            <CalendarDays />
            {label}
          </Button>
        }
      />
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar mode="range" numberOfMonths={2} selected={range} defaultMonth={range?.from} onSelect={(r) => onChange({ from: toText(r?.from), to: toText(r?.to) })} />
      </PopoverContent>
    </Popover>
  )
}
