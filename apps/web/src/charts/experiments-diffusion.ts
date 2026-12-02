/** Chart options of the 1D diffusion experiments: P1 (t4.1, t4.2) and P2 (t4.6). */

import type { Formatter } from "../lib/format.ts";
import type { P1Data, P2Data } from "../pages/experiments/profiles-types.ts";
import {
  chartBase,
  pointTooltip,
  sciTick,
  sigTick,
  type XY,
  xy,
  xyPositive,
} from "./experiments-common.ts";
import { axis, type Option, refLine } from "./options.ts";
import type { ChartTheme } from "./theme.ts";

interface Ctx {
  theme: ChartTheme;
  fmt: Formatter;
}

/** Errors below this fraction of the peak (machine precision) are not drawn on the log axis. */
const ERROR_FLOOR = 1e-16;

const snapshotAt = (d: P1Data, t: number) =>
  d.snapshots.find((s) => Math.abs(s.t - t) < 1e-12) ??
  d.snapshots[Math.floor(d.snapshots.length / 2)];

// ───────────────────────────── P1 ─────────────────────────────

/** Fig. 4.1: analytic profiles (lines) and the adaptive-mesh nodes (markers) at the report times. */
export function p1ProfilesOption(
  { theme, fmt }: Ctx,
  d: P1Data,
  o: {
    zoom: boolean;
    x: string;
    u: string;
    analytic: (t: number) => string;
    numeric: (t: number) => string;
  },
): Option {
  const base = chartBase(theme, { legend: true, entries: d.snapshots.length * 2, bottom: 44 });
  const series: unknown[] = [];
  d.snapshots.forEach((s, i) => {
    const color = theme.series[i % theme.series.length];
    series.push({
      name: o.analytic(s.t),
      type: "line",
      showSymbol: false,
      lineStyle: { color, width: 2 },
      itemStyle: { color },
      data: xy(s.analytic),
      z: 1,
    });
    series.push({
      name: o.numeric(s.t),
      type: "scatter",
      symbolSize: 7,
      itemStyle: { color, borderColor: theme.surface, borderWidth: 1 },
      data: xy(s.adaptive),
      z: 3,
    });
  });
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.u) },
    xAxis: axis(theme, {
      name: o.x,
      min: o.zoom ? -0.3 : -1,
      max: o.zoom ? 0.3 : 1,
      format: sigTick(fmt, 2),
    }),
    yAxis: axis(theme, { name: o.u, format: sigTick(fmt, 3) }, true),
    series,
  };
}

/** Pointwise error |u_num − u_exact| / max u_exact at the nodes, log scale (adaptive vs uniform). */
export function p1ErrorOption(
  { theme, fmt }: Ctx,
  d: P1Data,
  o: { t: number; x: string; y: string; adaptive: string; uniform: string },
): Option {
  const s = snapshotAt(d, o.t);
  const base = chartBase(theme, { legend: true, bottom: 44 });
  if (!s) return { ...base, series: [] };
  const peak = Math.max(...s.analytic.y);
  const err = (c: { x: number[]; y: number[] }, exact: number[]) => ({
    x: c.x,
    y: c.y.map((v, i) => Math.abs(v - (exact[i] as number)) / peak),
  });
  const mk = (name: string, c: { x: number[]; y: number[] }, i: number) => ({
    name,
    type: "scatter",
    symbolSize: 5,
    itemStyle: { color: theme.series[i], opacity: 0.85 },
    // Below the machine precision relative to the peak an "error" is just the far tail of the analytic solution.
    data: xyPositive(c).filter(([, e]) => e >= ERROR_FLOOR),
  });
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.y, 3) },
    xAxis: axis(theme, { name: o.x, min: -1, max: 1, format: sigTick(fmt, 2) }),
    yAxis: axis(theme, { type: "log", name: o.y, format: sciTick(fmt) }, true),
    series: [
      mk(o.adaptive, err(s.adaptive, s.adaptiveExact), 0),
      mk(o.uniform, err(s.uniform, s.uniformExact), 1),
    ],
  };
}

/** Fig. 4.2: fine uniform grid (line) vs adaptive nodes (markers) at one report time. */
export function p1ReferenceOption(
  { theme, fmt }: Ctx,
  d: P1Data,
  o: { t: number; zoom: boolean; x: string; u: string; uniform: string; adaptive: string },
): Option {
  const s = snapshotAt(d, o.t);
  const base = chartBase(theme, { legend: true, bottom: 44 });
  if (!s) return { ...base, series: [] };
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.u) },
    xAxis: axis(theme, {
      name: o.x,
      min: o.zoom ? -0.3 : -1,
      max: o.zoom ? 0.3 : 1,
      format: sigTick(fmt, 2),
    }),
    yAxis: axis(theme, { name: o.u, format: sigTick(fmt, 3) }, true),
    series: [
      {
        name: o.uniform,
        type: "line",
        showSymbol: false,
        lineStyle: { color: theme.series[0], width: 2 },
        itemStyle: { color: theme.series[0] },
        data: xy(s.uniform),
        z: 1,
      },
      {
        name: o.adaptive,
        type: "scatter",
        symbolSize: 8,
        itemStyle: { color: theme.series[4], borderColor: theme.surface, borderWidth: 1 },
        data: xy(s.adaptive),
        z: 3,
      },
    ],
  };
}

/** Node count over time: adaptive mesh vs the constant uniform grid. */
export function nodeCountOption(
  { theme, fmt }: Ctx,
  o: {
    adaptive: { x: number[]; y: number[] };
    uniformNodes: number | null;
    x: string;
    y: string;
    adaptiveName: string;
    uniformName: string;
  },
): Option {
  const base = chartBase(theme, { legend: true, bottom: 44 });
  const x1 = o.adaptive.x[o.adaptive.x.length - 1] ?? 1;
  const x0 = o.adaptive.x[0] ?? 0;
  const series: unknown[] = [
    {
      name: o.adaptiveName,
      type: "line",
      step: "end",
      showSymbol: false,
      lineStyle: { color: theme.series[0], width: 2 },
      itemStyle: { color: theme.series[0] },
      data: xy(o.adaptive),
    },
  ];
  if (o.uniformNodes !== null) {
    series.push({
      name: o.uniformName,
      type: "line",
      showSymbol: false,
      lineStyle: { color: theme.series[1], width: 2, type: "dashed" },
      itemStyle: { color: theme.series[1] },
      data: [
        [x0, o.uniformNodes],
        [x1, o.uniformNodes],
      ] satisfies XY[],
    });
  }
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.y) },
    xAxis: axis(theme, { name: o.x, min: x0, max: x1, format: sigTick(fmt, 2) }),
    yAxis: axis(theme, { name: o.y, min: 0, format: (v) => fmt.int(v) }, true),
    series,
  };
}

// ───────────────────────────── P2 ─────────────────────────────

/** Fig. 4.12: u(x, T) — exact, fine and coarse uniform, adaptive nodes. */
export function p2ProfilesOption(
  { theme, fmt }: Ctx,
  d: P2Data,
  o: {
    x: string;
    u: string;
    exact: string;
    fine: string;
    coarse: string;
    adaptive: string;
  },
): Option {
  const base = chartBase(theme, { legend: true, entries: 4, bottom: 44 });
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.u) },
    xAxis: axis(theme, { name: o.x, min: 0, max: 1, format: sigTick(fmt, 2) }),
    yAxis: axis(theme, { name: o.u, format: sigTick(fmt, 3) }, true),
    series: [
      {
        name: o.exact,
        type: "line",
        showSymbol: false,
        lineStyle: { color: theme.fg, width: 1.5, opacity: 0.8 },
        itemStyle: { color: theme.fg },
        data: xy(d.exact),
        z: 1,
      },
      {
        name: o.fine,
        type: "line",
        showSymbol: false,
        lineStyle: { color: theme.series[0], width: 2 },
        itemStyle: { color: theme.series[0] },
        data: xy(d.fine),
        z: 2,
      },
      {
        name: o.coarse,
        type: "line",
        symbol: "rect",
        symbolSize: 5,
        lineStyle: { color: theme.series[1], width: 1.5, type: "dashed" },
        itemStyle: { color: theme.series[1] },
        data: xy(d.coarse),
        z: 2,
      },
      {
        name: o.adaptive,
        type: "scatter",
        symbolSize: 6,
        itemStyle: { color: theme.series[4], borderColor: theme.surface, borderWidth: 1 },
        data: xy(d.adaptive),
        z: 3,
      },
    ],
  };
}

/** Fig. 4.13 (mesh view): cell size Δx of the adaptive mesh over x, with the uniform grids' Δx. */
export function p2SpacingOption(
  { theme, fmt }: Ctx,
  d: P2Data,
  o: { x: string; y: string; adaptive: string; fine: string; coarse: string },
  fineH: number,
  coarseH: number,
): Option {
  const base = chartBase(theme, { legend: true, bottom: 44 });
  const mid: XY[] = [];
  for (let i = 0; i + 1 < d.adaptive.x.length; i++) {
    const a = d.adaptive.x[i] as number;
    const b = d.adaptive.x[i + 1] as number;
    mid.push([(a + b) / 2, b - a]);
  }
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.y) },
    xAxis: axis(theme, { name: o.x, min: 0, max: 1, format: sigTick(fmt, 2) }),
    yAxis: axis(theme, { type: "log", name: o.y, format: sigTick(fmt, 2) }, true),
    series: [
      {
        name: o.adaptive,
        type: "line",
        step: "middle",
        symbol: "circle",
        symbolSize: 4,
        lineStyle: { color: theme.series[4], width: 2 },
        itemStyle: { color: theme.series[4] },
        data: mid,
        markLine: {
          ...refLine(theme, fineH, o.fine, theme.series[0]),
          data: [
            { yAxis: fineH, name: o.fine, lineStyle: { color: theme.series[0], type: "dashed" } },
            {
              yAxis: coarseH,
              name: o.coarse,
              lineStyle: { color: theme.series[1], type: "dashed" },
            },
          ],
          label: { color: theme.muted, formatter: "{b}", position: "insideEndTop", fontSize: 11 },
        },
      },
    ],
  };
}

/** Max error against the work done (node-steps), log–log: one marker per method. */
export function errorWorkOption(
  { theme, fmt }: Ctx,
  points: { name: string; work: number; error: number }[],
  o: { x: string; y: string },
): Option {
  const base = chartBase(theme, { legend: true, bottom: 44 });
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.y, 3) },
    xAxis: axis(theme, { type: "log", name: o.x, format: (v) => fmt.int(v) }),
    yAxis: axis(theme, { type: "log", name: o.y, format: sciTick(fmt) }, true),
    series: points
      .filter((p) => p.work > 0 && p.error > 0)
      .map((p, i) => ({
        name: p.name,
        type: "scatter",
        symbolSize: 14,
        itemStyle: { color: theme.series[i % theme.series.length] },
        data: [[p.work, p.error]] satisfies XY[],
      })),
  };
}
