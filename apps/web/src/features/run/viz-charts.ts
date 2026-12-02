/** ECharts options for the per-problem result visualisations (profiles, amplitude, spectra, n(z), field maps). */
import type { ModelResult } from "@ams/core";
import { axis, baseOption, heatRamp, type Option } from "../../charts/options.ts";
import type { ChartTheme } from "../../charts/theme.ts";
import type { Formatter } from "../../lib/format.ts";

export interface XY {
  name: string;
  x: readonly number[];
  y: readonly number[];
  /** Dashed line (reference / analytic curves). */
  dashed?: boolean;
  /** Draw points (adaptive nodes) instead of a smooth line. */
  points?: boolean;
  /** Step line (piecewise-constant profiles such as n(z)). */
  step?: boolean;
  colorIndex?: number;
}

export const seriesByName = (r: ModelResult | undefined, name: string) =>
  r?.series.find((s) => s.name === name);

export function xyOption(
  theme: ChartTheme,
  fmt: Formatter,
  o: { series: XY[]; xName: string; yName: string; logY?: boolean; yMin?: number },
): Option {
  const base = baseOption(theme, { legend: true, right: 20 });
  return {
    ...base,
    tooltip: { ...(base.tooltip as object), valueFormatter: (v: number) => fmt.sig(v, 4) },
    xAxis: axis(theme, { type: "value", name: o.xName, scale: true, format: (v) => fmt.sig(v, 3) }),
    yAxis: axis(
      theme,
      {
        type: o.logY ? "log" : "value",
        name: o.yName,
        scale: !o.logY,
        ...(o.yMin === undefined ? {} : { min: o.yMin }),
        format: (v) => fmt.sig(v, 3),
      },
      true,
    ),
    series: o.series.map((s, i) => ({
      name: s.name,
      type: "line",
      data: s.x.map((x, j) => [x, s.y[j]]),
      ...(s.step ? { step: "end" } : {}),
      showSymbol: !!s.points,
      symbol: "circle",
      symbolSize: 4,
      sampling: s.points ? undefined : "lttb",
      lineStyle: {
        width: s.points ? 1 : 2,
        ...(s.dashed ? { type: "dashed" } : {}),
      },
      itemStyle: { color: theme.series[(s.colorIndex ?? i) % theme.series.length] },
    })),
  };
}

/**
 * Memory layout of a 2-D field of shape `[nx, ny]` (x = first axis): `"x-major"` is `data[i * ny + j]` (P5's |E| map,
 * λ-major), `"y-major"` is `data[j * nx + i]` (P4's grid, rows of constant y: `j * (nx + 1) + i` in the solver).
 */
export type FieldLayout = "x-major" | "y-major";

const cellOf = (
  data: readonly number[],
  [nx, ny]: readonly [number, number],
  layout: FieldLayout,
  i: number,
  j: number,
): number => data[layout === "y-major" ? j * nx + i : i * ny + j] as number;

/** Where the field is largest and smallest (first cell in x-then-y order on ties). */
export function fieldExtrema(
  data: readonly number[],
  shape: readonly [number, number],
  layout: FieldLayout = "x-major",
): { max: [number, number]; min: [number, number] } {
  const [nx, ny] = shape;
  let max: [number, number] = [0, 0];
  let min: [number, number] = [0, 0];
  let hi = Number.NEGATIVE_INFINITY;
  let lo = Number.POSITIVE_INFINITY;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const v = cellOf(data, shape, layout, i, j);
      if (v > hi) {
        hi = v;
        max = [i, j];
      }
      if (v < lo) {
        lo = v;
        min = [i, j];
      }
    }
  }
  return { max, min };
}

/** Heatmap of a 2-D field (see {@link FieldLayout}) with category axes labelled by `xLabels` / `yLabels`. */
export function fieldOption(
  theme: ChartTheme,
  fmt: Formatter,
  o: {
    data: readonly number[];
    shape: readonly [number, number];
    /** Default `"x-major"`. */
    layout?: FieldLayout;
    xLabels: readonly string[];
    yLabels: readonly string[];
    xName: string;
    yName: string;
    valueName: string;
  },
): Option {
  const [nx, ny] = o.shape;
  const cells: [number, number, number][] = [];
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const v = cellOf(o.data, o.shape, o.layout ?? "x-major", i, j);
      cells.push([i, j, v]);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  if (!(hi > lo)) hi = lo + 1;
  const every = (n: number) => Math.max(0, Math.ceil(n / 8) - 1);
  return {
    ...baseOption(theme, { top: 8, bottom: 56, right: 12 }),
    tooltip: {
      ...(baseOption(theme).tooltip as object),
      trigger: "item",
      formatter: (p: { value: [number, number, number] }) =>
        `${o.xName}: ${o.xLabels[p.value[0]]}<br/>${o.yName}: ${o.yLabels[p.value[1]]}<br/>${o.valueName}: ${fmt.sig(p.value[2], 4)}`,
    },
    xAxis: {
      ...axis(theme, { type: "category", data: [...o.xLabels], name: o.xName }),
      axisLabel: { color: theme.muted, fontSize: 11, interval: every(nx) },
      splitArea: { show: false },
      splitLine: { show: false },
    },
    yAxis: {
      ...axis(theme, { type: "category", data: [...o.yLabels], name: o.yName }, true),
      axisLabel: { color: theme.muted, fontSize: 11, interval: every(ny) },
      splitArea: { show: false },
      splitLine: { show: false },
    },
    visualMap: {
      min: lo,
      max: hi,
      calculable: false,
      orient: "horizontal",
      left: "center",
      bottom: 4,
      itemWidth: 14,
      itemHeight: 180,
      text: [fmt.sig(hi, 3), fmt.sig(lo, 3)],
      textStyle: { color: theme.muted, fontSize: 11 },
      inRange: { color: heatRamp(theme) },
    },
    series: [{ name: o.valueName, type: "heatmap", data: cells, progressive: 0 }],
  };
}

/** Long-format rows (series, x, y) for the data-table fallback of an XY chart. */
export function xyRows(
  series: readonly XY[],
): { id: string; series: string; x: number; y: number }[] {
  const out: { id: string; series: string; x: number; y: number }[] = [];
  for (const s of series) {
    for (let i = 0; i < s.x.length; i++) {
      out.push({ id: `${s.name}#${i}`, series: s.name, x: s.x[i] as number, y: s.y[i] as number });
    }
  }
  return out;
}
