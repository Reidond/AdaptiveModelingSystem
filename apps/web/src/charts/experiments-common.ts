/** Small helpers shared by the experiment chart builders (`experiments-*.ts`). */
import type { Formatter } from "../lib/format.ts";
import { baseOption } from "./options.ts";
import type { ChartTheme } from "./theme.ts";

export type XY = [number, number];

/** `baseOption` with its object shape exposed (so builders can spread `tooltip` and friends). */
export type ChartBase = Record<string, unknown> & { tooltip: Record<string, unknown> };

/** Rows the legend wraps into (estimated from the viewport: charts are half width from 1024 px). */
function legendRows(entries: number): number {
  const w = typeof window === "undefined" ? 1280 : window.innerWidth;
  const chartWidth = w >= 1024 ? (Math.min(w, 1280) - 140) / 2 : w - 100;
  const perRow = Math.max(1, Math.floor(chartWidth / 190));
  return Math.ceil(entries / perRow);
}

export function chartBase(
  theme: ChartTheme,
  o: {
    legend?: boolean;
    /** Number of legend entries (default 3), used to reserve room above the grid. */
    entries?: number;
    top?: number;
    right?: number;
    left?: number;
    bottom?: number;
  } = {},
): ChartBase {
  // Room above the grid for the legend and the y-axis name (which sits at the top of the axis).
  const top = Math.max(o.top ?? 0, o.legend ? legendRows(o.entries ?? 3) * 22 + 34 : 32);
  const { entries: _entries, ...rest } = o;
  return baseOption(theme, { ...rest, top }) as ChartBase;
}

/** Points of a curve as ECharts `[x, y]` pairs. */
export function xy(c: { x: readonly number[]; y: readonly number[] }): XY[] {
  const out: XY[] = [];
  for (let i = 0; i < c.x.length; i++) out.push([c.x[i] as number, c.y[i] as number]);
  return out;
}

/** Same, but keeps only strictly positive y (a log axis cannot show 0). */
export function xyPositive(c: { x: readonly number[]; y: readonly number[] }): XY[] {
  return xy(c).filter(([, y]) => Number.isFinite(y) && y > 0);
}

/** Tick label on a log axis: 1·10⁻³. */
export const sciTick = (fmt: Formatter) => (v: number) => fmt.sci(v, 0);

/** Tick label with `digits` significant digits. */
export const sigTick =
  (fmt: Formatter, digits = 3) =>
  (v: number) =>
    fmt.sig(v, digits);

/** Tooltip of a scatter/line point: “series<br/>x = …, y = …”. */
export function pointTooltip(fmt: Formatter, xName: string, yName: string, digits = 4) {
  return (p: { seriesName?: string; value?: unknown }) => {
    const v = Array.isArray(p.value) ? p.value : [];
    const x = typeof v[0] === "number" ? fmt.sig(v[0], digits) : "—";
    const y = typeof v[1] === "number" ? fmt.sig(v[1], digits) : "—";
    return `${p.seriesName ?? ""}<br/>${xName} = ${x}<br/>${yName} = ${y}`;
  };
}

/** Style of series that are thesis reference values: muted, dashed, hollow markers. */
export function referenceStyle(theme: ChartTheme) {
  return {
    lineStyle: { color: theme.muted, type: "dashed" as const, width: 1.5, opacity: 0.9 },
    itemStyle: { color: theme.surface, borderColor: theme.muted, borderWidth: 1.5 },
  };
}

/** Colour of scheduling mode `i` (static, dynamic, dynamic + ML) — the same in every chart. */
export const modeColor = (theme: ChartTheme, i: number): string =>
  theme.series[i % theme.series.length] ?? theme.accent;
