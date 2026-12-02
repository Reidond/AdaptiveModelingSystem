/** Chart options of the P5 experiment (optics): spectra, n(z), the |E(z, λ)| map, adaptive sampling. */
import type { Formatter } from "../lib/format.ts";
import type { P5Data } from "../pages/experiments/profiles-types.ts";
import { chartBase, pointTooltip, sigTick, type XY, xy } from "./experiments-common.ts";
import { axis, type Option } from "./options.ts";
import type { ChartTheme } from "./theme.ts";

interface Ctx {
  theme: ChartTheme;
  fmt: Formatter;
}

/** Fig. 4.4B: T(λ) and R(λ) of the dense scan, with the adaptive samples marked on T. */
export function opticsSpectrumOption(
  { theme, fmt }: Ctx,
  spectrum: { lambda: number[]; T: number[]; R: number[] },
  adaptive: { lambda: number[]; T: number[] } | null,
  o: { x: string; T: string; R: string; adaptive: string },
): Option {
  const base = chartBase(theme, { legend: true, bottom: 44 });
  const series: unknown[] = [
    {
      name: o.T,
      type: "line",
      showSymbol: false,
      lineStyle: { color: theme.series[0], width: 2 },
      itemStyle: { color: theme.series[0] },
      data: xy({ x: spectrum.lambda, y: spectrum.T }),
      z: 2,
    },
    {
      name: o.R,
      type: "line",
      yAxisIndex: 1,
      showSymbol: false,
      lineStyle: { color: theme.series[1], width: 2 },
      itemStyle: { color: theme.series[1] },
      data: xy({ x: spectrum.lambda, y: spectrum.R }),
      z: 2,
    },
  ];
  if (adaptive) {
    series.push({
      name: o.adaptive,
      type: "scatter",
      symbolSize: 4,
      itemStyle: { color: theme.series[4], borderColor: theme.surface, borderWidth: 0.5 },
      data: xy({ x: adaptive.lambda, y: adaptive.T }),
      z: 3,
    });
  }
  // T and R have different ranges, so each gets its own axis (R on the right).
  const yT = axis(theme, { name: o.T, scale: true, format: sigTick(fmt, 3) }, true);
  const yR = axis(theme, { name: o.R, scale: true, format: sigTick(fmt, 3) }, true);
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, "T, R") },
    xAxis: axis(theme, { name: o.x, min: "dataMin", max: "dataMax", format: (v) => fmt.int(v) }),
    yAxis: [
      yT,
      {
        ...yR,
        position: "right",
        splitLine: { show: false },
        nameTextStyle: { ...yR.nameTextStyle, align: "right" },
      },
    ],
    series,
  };
}

/** Fig. 4.4A: stepped refractive index n(z) of the layer stack. */
export function opticsIndexOption(
  { theme, fmt }: Ctx,
  layers: { n: number; d: number }[],
  o: { x: string; y: string },
): Option {
  const base = chartBase(theme, { top: 16, bottom: 44 });
  const pts: XY[] = [];
  let z = 0;
  for (const l of layers) {
    pts.push([z, l.n], [z + l.d, l.n]);
    z += l.d;
  }
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.y) },
    xAxis: axis(theme, { name: o.x, min: 0, max: z, format: (v) => fmt.int(v) }),
    yAxis: axis(theme, { name: o.y, scale: true, format: sigTick(fmt, 3) }, true),
    series: [
      {
        name: o.y,
        type: "line",
        showSymbol: false,
        lineStyle: { color: theme.series[0], width: 2.5 },
        itemStyle: { color: theme.series[0] },
        areaStyle: { color: theme.series[0], opacity: 0.12 },
        data: pts,
      },
    ],
  };
}

/** Indices of the category values nearest to round numbers, about `target` of them (axis labels). */
function labelIndices(values: readonly number[], target: number): Set<number> {
  const first = values[0] ?? 0;
  const last = values[values.length - 1] ?? first;
  const span = Math.max(1e-9, last - first);
  const step = [10, 20, 25, 50, 100, 200].find((s) => span / s <= target) ?? 200;
  const out = new Set<number>();
  for (let m = Math.ceil(first / step) * step; m <= last + 1e-9; m += step) {
    const i = values.findIndex((v) => v >= m - 1e-9);
    if (i >= 0) out.add(i);
  }
  out.add(0);
  return out;
}

/** Sequential one-hue ramp for the field magnitude (the diverging helper would pass through grey). */
function fieldRamp(theme: ChartTheme): string[] {
  return theme.dark
    ? ["#162033", "#24508f", "#4f8be0", "#a9cbff", "#f4f8ff"]
    : ["#f3f7fd", "#b9d2f5", "#5b93e6", "#2457b0", "#0f2a5c"];
}

/** Fig. 4.3: |E(z, λ)| as a heat map (wavelength 400 nm at the top, like the thesis). */
export function opticsFieldOption(
  { theme, fmt }: Ctx,
  d: P5Data,
  o: { x: string; y: string; value: string },
): Option {
  const base = chartBase(theme, { top: 12, bottom: 44, right: 84 });
  const cols = d.z.length;
  const cells: [number, number, number][] = [];
  for (let i = 0; i < d.lambda.length; i++) {
    for (let q = 0; q < cols; q++) cells.push([q, i, d.values[i * cols + q] as number]);
  }
  const showZ = labelIndices(d.z, 6);
  const showL = labelIndices(d.lambda, 8);
  const xAxis = axis(theme, { type: "category", name: o.x, data: d.z.map((v) => fmt.int(v)) });
  const yAxis = axis(
    theme,
    { type: "category", name: o.y, data: d.lambda.map((v) => fmt.int(v)) },
    true,
  );
  const interfaces = d.interfaces
    .map((e) => d.z.findIndex((v) => v >= e))
    .filter((i) => i >= 0)
    .map((i) => ({ xAxis: i }));
  return {
    ...base,
    tooltip: {
      ...base.tooltip,
      trigger: "item",
      formatter: (p: { value?: unknown }) => {
        const v = Array.isArray(p.value) ? p.value : [];
        const zq = d.z[v[0] as number];
        const lq = d.lambda[v[1] as number];
        return `${o.x} = ${fmt.sig(zq, 4)}<br/>${o.y} = ${fmt.sig(lq, 4)}<br/>${o.value} = ${fmt.sig(v[2] as number, 3)}`;
      },
    },
    xAxis: {
      ...xAxis,
      splitArea: { show: false },
      axisLabel: { ...xAxis.axisLabel, interval: (i: number) => showZ.has(i) },
    },
    yAxis: {
      ...yAxis,
      inverse: true,
      nameLocation: "start",
      splitLine: { show: false },
      axisLabel: { ...yAxis.axisLabel, interval: (i: number) => showL.has(i) },
    },
    visualMap: {
      type: "continuous",
      min: 0,
      max: d.maxValue,
      dimension: 2,
      calculable: false,
      orient: "vertical",
      right: 4,
      top: "middle",
      itemHeight: 150,
      itemWidth: 12,
      text: [fmt.sig(d.maxValue, 2), "0"],
      textStyle: { color: theme.muted, fontSize: 11 },
      inRange: { color: fieldRamp(theme) },
    },
    series: [
      {
        name: o.value,
        type: "heatmap",
        data: cells,
        progressive: 0,
        markLine: {
          silent: true,
          symbol: "none",
          animation: false,
          label: { show: false },
          lineStyle: { color: theme.fg, type: "dashed", width: 1, opacity: 0.55 },
          data: interfaces,
        },
      },
    ],
  };
}

/** Fig. 4.14: spacing between neighbouring adaptive wavelength samples vs the uniform spacing (log scale). */
export function opticsSpacingOption(
  { theme, fmt }: Ctx,
  adaptiveLambda: number[],
  uniformSpacing: number | null,
  o: { x: string; y: string; adaptive: string; uniform: string },
): Option {
  const base = chartBase(theme, { legend: true, bottom: 44 });
  const mid: XY[] = [];
  for (let i = 0; i + 1 < adaptiveLambda.length; i++) {
    const a = adaptiveLambda[i] as number;
    const b = adaptiveLambda[i + 1] as number;
    mid.push([(a + b) / 2, b - a]);
  }
  const lo = adaptiveLambda[0] ?? 0;
  const hi = adaptiveLambda[adaptiveLambda.length - 1] ?? 1;
  const series: unknown[] = [
    {
      name: o.adaptive,
      type: "line",
      step: "middle",
      symbol: "circle",
      symbolSize: 4,
      lineStyle: { color: theme.series[4], width: 2 },
      itemStyle: { color: theme.series[4] },
      data: mid,
    },
  ];
  if (uniformSpacing !== null && uniformSpacing > 0) {
    series.push({
      name: o.uniform,
      type: "line",
      showSymbol: false,
      lineStyle: { color: theme.series[0], width: 2, type: "dashed" },
      itemStyle: { color: theme.series[0] },
      data: [
        [lo, uniformSpacing],
        [hi, uniformSpacing],
      ] satisfies XY[],
    });
  }
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.y) },
    xAxis: axis(theme, { name: o.x, min: lo, max: hi, format: (v) => fmt.int(v) }),
    yAxis: axis(theme, { type: "log", name: o.y, format: sigTick(fmt, 2) }, true),
    series,
  };
}

/** Points needed to meet the peak-position tolerance: uniform vs adaptive per stack. */
export function opticsBudgetOption(
  { theme, fmt }: Ctx,
  rows: { stack: string; uniform: number | null; adaptive: number | null }[],
  o: { y: string; uniform: string; adaptive: string },
): Option {
  const base = chartBase(theme, { legend: true, bottom: 28 });
  const bar = (
    name: string,
    color: string | undefined,
    pick: (r: (typeof rows)[number]) => number | null,
  ) => ({
    name,
    type: "bar",
    itemStyle: { color, borderRadius: [3, 3, 0, 0] },
    data: rows.map(pick),
  });
  return {
    ...base,
    tooltip: {
      ...base.tooltip,
      trigger: "axis",
      valueFormatter: (v: unknown) => (typeof v === "number" ? fmt.int(v) : "—"),
    },
    xAxis: axis(theme, { type: "category", data: rows.map((r) => r.stack) }),
    yAxis: axis(theme, { name: o.y, min: 0, format: (v) => fmt.int(v) }, true),
    series: [
      bar(o.uniform, theme.series[0], (r) => r.uniform),
      bar(o.adaptive, theme.series[4], (r) => r.adaptive),
    ],
  };
}
