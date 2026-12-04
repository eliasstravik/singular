// Charts: shadcn's chart parts on Recharts, in the kit's look. A chart names its series once in a config (label and
// colour, from the theme's --chart-1 to --chart-5), and the tooltip and legend read it. Numbers are said in the
// person's language and their region's way.
import * as React from "react"
import * as R from "recharts"
import { cn } from "cn"
import { useFormat } from "../../lib/format"

export type ChartConfig = Record<string, { label?: React.ReactNode; color?: string; icon?: React.ComponentType }>

const ChartCtx = React.createContext<{ config: ChartConfig } | null>(null)
const useChart = () => {
  const c = React.useContext(ChartCtx)
  if (!c) throw new Error("A chart part goes inside a ChartContainer.")
  return c
}

/** The box a chart draws in: its colours as CSS variables (--color-<series>), and its size from its parent. */
export function ChartContainer({ config, className, children, ...props }: React.ComponentProps<"div"> & { config: ChartConfig; children: React.ComponentProps<typeof R.ResponsiveContainer>["children"] }) {
  const id = React.useId().replace(/:/g, "")
  const vars = Object.entries(config)
    .filter(([, v]) => v.color)
    .map(([k, v]) => `--color-${k}: ${v.color};`)
    .join(" ")
  return (
    <ChartCtx.Provider value={{ config }}>
      <div
        data-slot="chart"
        data-chart={id}
        role={props["aria-label"] ? "figure" : undefined}
        className={cn(
          "flex aspect-video justify-center text-xs [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line[stroke='#ccc']]:stroke-border/50 [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-layer]:outline-hidden [&_.recharts-polar-grid_[stroke='#ccc']]:stroke-border [&_.recharts-radial-bar-background-sector]:fill-muted [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-reference-line_[stroke='#ccc']]:stroke-border [&_.recharts-sector]:outline-hidden [&_.recharts-sector[stroke='#fff']]:stroke-transparent [&_.recharts-surface]:outline-hidden",
          className,
        )}
        {...props}
      >
        {vars && <style>{`[data-chart=${id}] { ${vars} }`}</style>}
        <R.ResponsiveContainer>{children}</R.ResponsiveContainer>
      </div>
    </ChartCtx.Provider>
  )
}

export const ChartTooltip = R.Tooltip
export const ChartLegend = R.Legend

/** The tooltip's box: each series' colour, label and value. */
export function ChartTooltipContent({ active, payload, label, hideLabel, className, valueFormat }: { active?: boolean; payload?: any[]; label?: React.ReactNode; hideLabel?: boolean; className?: string; valueFormat?: (v: number) => string }) {
  const { config } = useChart()
  const f = useFormat()
  if (!active || !payload?.length) return null
  return (
    <div className={cn("grid min-w-32 items-start gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl", className)}>
      {!hideLabel && label !== undefined && <div className="font-medium">{label}</div>}
      <div className="grid gap-1.5">
        {payload.map((item: any) => {
          const key = String(item.dataKey ?? item.name ?? "value")
          const c = config[key]
          return (
            <div key={key} className="flex w-full items-center gap-2">
              <span className="size-2.5 shrink-0 rounded-[2px]" style={{ background: item.color ?? `var(--color-${key})` }} />
              <span className="flex-1 text-muted-foreground">{c?.label ?? item.name}</span>
              <span className="font-mono font-medium text-foreground tabular-nums">{typeof item.value === "number" ? (valueFormat ? valueFormat(item.value) : f.number(item.value)) : String(item.value)}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** The legend under a chart: each series' colour and label. */
export function ChartLegendContent({ payload, className }: { payload?: any[]; className?: string }) {
  const { config } = useChart()
  if (!payload?.length) return null
  return (
    <div className={cn("flex items-center justify-center gap-4 pt-3", className)}>
      {payload.map((item: any) => {
        const key = String(item.dataKey ?? item.value ?? "value")
        const c = config[key]
        return (
          <div key={key} className="flex items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-[2px]" style={{ background: item.color }} />
            {c?.label ?? item.value}
          </div>
        )
      })}
    </div>
  )
}

// Recharts' own parts, from the kit so a plugin needs nothing else: put them inside a ChartContainer.
export { BarChart, Bar, LineChart, Line, AreaChart, Area, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, LabelList } from "recharts"
