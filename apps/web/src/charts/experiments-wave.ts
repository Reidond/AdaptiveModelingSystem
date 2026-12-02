/** Chart options of the P4 experiment (t4.4): the damped 2D wave, modal amplitude over time. */
import type { Formatter } from "../lib/format.ts";
import {
  chartBase,
  pointTooltip,
  referenceStyle,
  sciTick,
  sigTick,
  type XY,
} from "./experiments-common.ts";
import { axis, type Option } from "./options.ts";
import type { ChartTheme } from "./theme.ts";

interface Ctx {
  theme: ChartTheme;
  fmt: Formatter;
}

export interface WavePoint {
  t: number;
  analytic: number;
  uniform: number;
  adaptive: number;
  /** Thesis values (reference only); NaN when absent. */
  thesisAnalytic: number;
  thesisModel: number;
  uniformErrorPct: number;
  adaptiveErrorPct: number;
  thesisErrorPct: number;
}

const pts = (rows: WavePoint[], pick: (r: WavePoint) => number): XY[] =>
  rows.map((r) => [r.t, pick(r)] as XY).filter(([, y]) => Number.isFinite(y));

/** Fig. 4.7A: amplitude of the initial mode — exact, uniform grid, grid selection; thesis as reference. */
export function waveAmplitudeOption(
  { theme, fmt }: Ctx,
  rows: WavePoint[],
  o: {
    x: string;
    y: string;
    analytic: string;
    uniform: string;
    adaptive: string;
    thesisAnalytic: string;
    thesisModel: string;
  },
): Option {
  const base = chartBase(theme, { legend: true, entries: 5, bottom: 44 });
  const ref = referenceStyle(theme);
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.y, 5) },
    xAxis: axis(theme, { name: o.x, min: "dataMin", max: "dataMax", format: sigTick(fmt, 2) }),
    yAxis: axis(theme, { name: o.y, scale: true, format: sigTick(fmt, 3) }, true),
    series: [
      {
        name: o.analytic,
        type: "line",
        symbol: "circle",
        symbolSize: 8,
        lineStyle: { color: theme.series[0], width: 2 },
        itemStyle: { color: theme.series[0] },
        data: pts(rows, (r) => r.analytic),
        z: 3,
      },
      {
        name: o.uniform,
        type: "line",
        symbol: "rect",
        symbolSize: 6,
        lineStyle: { color: theme.series[1], width: 1.5, type: "dashed" },
        itemStyle: { color: theme.series[1] },
        data: pts(rows, (r) => r.uniform),
        z: 2,
      },
      {
        name: o.adaptive,
        type: "line",
        symbol: "triangle",
        symbolSize: 7,
        lineStyle: { color: theme.series[2], width: 1.5, type: "dotted" },
        itemStyle: { color: theme.series[2] },
        data: pts(rows, (r) => r.adaptive),
        z: 2,
      },
      {
        name: o.thesisAnalytic,
        type: "line",
        symbol: "diamond",
        symbolSize: 7,
        ...ref,
        data: pts(rows, (r) => r.thesisAnalytic),
        z: 1,
      },
      {
        name: o.thesisModel,
        type: "line",
        symbol: "diamond",
        symbolSize: 6,
        ...ref,
        lineStyle: { ...ref.lineStyle, type: "dotted" },
        data: pts(rows, (r) => r.thesisModel),
        z: 1,
      },
    ],
  };
}

/** Fig. 4.7B: relative error of the amplitude, log scale. */
export function waveErrorOption(
  { theme, fmt }: Ctx,
  rows: WavePoint[],
  o: { x: string; y: string; uniform: string; adaptive: string; thesis: string },
): Option {
  const base = chartBase(theme, { legend: true, bottom: 44 });
  const ref = referenceStyle(theme);
  const positive = (pick: (r: WavePoint) => number): XY[] =>
    pts(rows, pick).filter(([, y]) => y > 0);
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.y, 3) },
    xAxis: axis(theme, { name: o.x, min: "dataMin", max: "dataMax", format: sigTick(fmt, 2) }),
    yAxis: axis(theme, { type: "log", name: o.y, format: sciTick(fmt) }, true),
    series: [
      {
        name: o.uniform,
        type: "line",
        symbol: "rect",
        symbolSize: 6,
        lineStyle: { color: theme.series[1], width: 2 },
        itemStyle: { color: theme.series[1] },
        data: positive((r) => r.uniformErrorPct),
      },
      {
        name: o.adaptive,
        type: "line",
        symbol: "triangle",
        symbolSize: 7,
        lineStyle: { color: theme.series[2], width: 2 },
        itemStyle: { color: theme.series[2] },
        data: positive((r) => r.adaptiveErrorPct),
      },
      {
        name: o.thesis,
        type: "line",
        symbol: "diamond",
        symbolSize: 7,
        ...ref,
        data: positive((r) => r.thesisErrorPct),
      },
    ],
  };
}
