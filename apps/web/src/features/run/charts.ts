/** ECharts options for the run screens (thesis Д1–Д4 and the decomposition heatmap Д2). Pure builders. */
import type { IterationRow, RowDecomposition } from "@ams/core";
import {
  axis,
  baseOption,
  heatLabelColor,
  heatRamp,
  type Option,
  refLine,
} from "../../charts/options.ts";
import type { ChartTheme } from "../../charts/theme.ts";
import type { Formatter } from "../../lib/format.ts";
import { displayIteration } from "./derive.ts";

export interface ChartLabels {
  iteration: string;
  error: string;
  tolerance: string;
  time: string;
  wall: string;
  /** Work per iteration (mesh nodes): what the right axis shows when the run has no measurable clock. */
  work: string;
  util: string;
  mean: string;
  forecast: string;
  observed: string;
  /** Names of the resources by id. */
  resource: (id: string) => string;
}

const cats = (rows: readonly IterationRow[]): string[] =>
  rows.map((r) => String(displayIteration(r.iteration)));

const positive = (xs: (number | null)[]): boolean =>
  xs.some((x) => x !== null) && xs.every((x) => x === null || x > 0);

/** Error per iteration with the tolerance line (thesis Д1 chart). Log axis whenever every error is positive. */
export function dynamicsOption(
  theme: ChartTheme,
  rows: readonly IterationRow[],
  epsilon: number | null,
  L: ChartLabels,
  fmt: Formatter,
): Option {
  const errors = rows.map((r) => r.error);
  const log = positive([...errors, epsilon]);
  // The axis always spans the tolerance line (a markLine does not extend the range by itself).
  const values = [...errors, epsilon].filter((v): v is number => v !== null && Number.isFinite(v));
  const decade = (v: number, up: boolean) =>
    10 ** (up ? Math.ceil(Math.log10(v)) : Math.floor(Math.log10(v)));
  let range: { min?: number; max?: number } = {};
  if (values.length > 0) {
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    if (log) {
      const min = decade(lo, false);
      const max = decade(hi, true);
      range = { min, max: max > min ? max : min * 10 };
    } else {
      range = { min: Math.min(0, lo), max: hi * 1.1 || 1 };
    }
  }
  return {
    // One series: the axis name and the labelled tolerance line say it all (no redundant legend).
    ...baseOption(theme, { right: 28, top: 28 }),
    tooltip: {
      ...(baseOption(theme).tooltip as object),
      valueFormatter: (v: number) => fmt.sci(v, 2),
    },
    xAxis: axis(theme, { type: "category", data: cats(rows), name: L.iteration }),
    yAxis: axis(
      theme,
      { type: log ? "log" : "value", name: L.error, format: (v) => fmt.sig(v, 2), ...range },
      true,
    ),
    series: [
      {
        name: L.error,
        type: "line",
        data: errors,
        symbol: "circle",
        symbolSize: 9,
        lineStyle: { width: 2.5 },
        ...(epsilon === null ? {} : { markLine: refLine(theme, epsilon, L.tolerance) }),
      },
    ],
  };
}

/**
 * Error (log) and time per iteration (thesis Д3). `axis: "work"` replaces the time axis by the work done (mesh nodes)
 * for runs whose clock cannot be trusted (edge: a Worker's clock does not advance during computation).
 */
export function errorTimeOption(
  theme: ChartTheme,
  rows: readonly IterationRow[],
  L: ChartLabels,
  fmt: Formatter,
  axisKind: "time" | "work" = "time",
): Option {
  const errors = rows.map((r) => r.error);
  const log = positive(errors);
  const work = axisKind === "work";
  const hasWall = !work && rows.some((r) => r.execution);
  const base = baseOption(theme, { legend: true, right: 44 });
  return {
    ...base,
    tooltip: {
      ...(base.tooltip as object),
      valueFormatter: (v: number) => fmt.sig(v, 3),
    },
    xAxis: axis(theme, { type: "category", data: cats(rows), name: L.iteration }),
    yAxis: [
      axis(
        theme,
        { type: log ? "log" : "value", name: L.error, format: (v) => fmt.sig(v, 2) },
        true,
      ),
      {
        ...axis(
          theme,
          {
            type: "value",
            name: work ? L.work : L.time,
            format: (v) => (work ? fmt.int(v) : fmt.sig(v, 2)),
          },
          true,
        ),
        position: "right",
        splitLine: { show: false },
        nameTextStyle: { color: theme.muted, fontSize: 12, align: "right" },
      },
    ],
    series: [
      {
        name: work ? L.work : L.time,
        type: "bar",
        yAxisIndex: 1,
        data: rows.map((r) => (work ? r.meshNodes : r.timeMs)),
        ...(work ? { tooltip: { valueFormatter: (v: number) => fmt.int(v) } } : {}),
        barMaxWidth: 28,
        itemStyle: { color: theme.series[1], opacity: 0.55, borderRadius: [4, 4, 0, 0] },
      },
      ...(hasWall
        ? [
            {
              name: L.wall,
              type: "line",
              yAxisIndex: 1,
              data: rows.map((r) => r.execution?.wallMs ?? null),
              symbol: "diamond",
              symbolSize: 7,
              lineStyle: { type: "dashed", width: 1.5 },
              itemStyle: { color: theme.series[3] },
            },
          ]
        : []),
      {
        name: L.error,
        type: "line",
        yAxisIndex: 0,
        data: errors,
        symbol: "circle",
        symbolSize: 8,
        lineStyle: { width: 2.5 },
        itemStyle: { color: theme.series[0] },
      },
    ],
  };
}

/** Resource utilization per iteration (thesis Д4), in percent. */
export function utilizationOption(
  theme: ChartTheme,
  rows: readonly IterationRow[],
  ids: readonly string[],
  L: ChartLabels,
  fmt: Formatter,
): Option {
  const base = baseOption(theme, { legend: true, right: 28 });
  return {
    ...base,
    tooltip: {
      ...(base.tooltip as object),
      valueFormatter: (v: number) => `${fmt.fixed(v, 1)}%`,
    },
    xAxis: axis(theme, { type: "category", data: cats(rows), name: L.iteration }),
    yAxis: axis(
      theme,
      { type: "value", name: L.util, min: 0, max: 100, format: (v) => `${v}` },
      true,
    ),
    series: [
      ...ids.map((id, i) => ({
        name: L.resource(id),
        type: "line",
        data: rows.map((r) => (r.utilization[id] === undefined ? null : r.utilization[id] * 100)),
        symbol: "circle",
        symbolSize: 7,
        lineStyle: { width: 2 },
        itemStyle: { color: theme.series[i % theme.series.length] },
      })),
      {
        name: L.mean,
        type: "line",
        data: rows.map((r) => r.utilizationMean * 100),
        symbol: "none",
        lineStyle: { type: "dashed", width: 1.5, color: theme.muted },
        itemStyle: { color: theme.muted },
      },
    ],
  };
}

/** ML forecast vs observed error per iteration (log scale: the ratio is ×100 … ×10¹² on early iterations). */
export function forecastOption(
  theme: ChartTheme,
  rows: readonly IterationRow[],
  L: ChartLabels,
  fmt: Formatter,
): Option {
  const observed = rows.map((r) => r.error);
  const forecast = rows.map((r) => (r.status === "ok" ? r.forecast.error : null));
  const log = positive([...observed, ...forecast]);
  const base = baseOption(theme, { legend: true, right: 28 });
  return {
    ...base,
    tooltip: { ...(base.tooltip as object), valueFormatter: (v: number) => fmt.sci(v, 2) },
    xAxis: axis(theme, { type: "category", data: cats(rows), name: L.iteration }),
    yAxis: axis(
      theme,
      { type: log ? "log" : "value", name: L.error, format: (v) => fmt.sig(v, 2) },
      true,
    ),
    series: [
      {
        name: L.observed,
        type: "line",
        data: observed,
        symbol: "circle",
        symbolSize: 8,
        lineStyle: { width: 2.5 },
        itemStyle: { color: theme.series[0] },
      },
      {
        name: L.forecast,
        type: "line",
        data: forecast,
        symbol: "triangle",
        symbolSize: 8,
        lineStyle: { type: "dashed", width: 2 },
        itemStyle: { color: theme.series[1] },
      },
    ],
  };
}

export interface HeatLabels {
  complexity: string;
  subdomain: string;
  bounds: string;
  step: string;
  nodes: string;
  cost: string;
  method: string;
}

/** Heatmap grid position of a subdomain (axes beyond the second fold into rows). */
export function cellOf(split: number[], index: number[]): [number, number] {
  const x = index[0] ?? 0;
  let y = index[1] ?? 0;
  if (index.length > 2) y += (split[1] ?? 1) * (index[2] ?? 0);
  return [x, y];
}

export function gridSize(split: number[]): [number, number] {
  const cols = split[0] ?? 1;
  const rows = (split[1] ?? 1) * (split[2] ?? 1);
  return [cols, rows];
}

/** Subdomain grid coloured by the local complexity ℓ (thesis Д2); a coloured frame marks the method when it differs. */
export function decompositionOption(
  theme: ChartTheme,
  dec: RowDecomposition,
  L: HeatLabels,
  fmt: Formatter,
): Option {
  const [cols, rows] = gridSize(dec.split);
  const methods = [...new Set(dec.subdomains.map((s) => s.method))];
  const mixed = methods.length > 1;
  const cellCount = dec.subdomains.length;
  const data = dec.subdomains.map((s) => {
    const [x, y] = cellOf(dec.split, s.index);
    return {
      value: [x, y, s.local],
      sub: s,
      label: { color: heatLabelColor(theme, s.local) },
      itemStyle: mixed
        ? {
            borderColor: theme.series[methods.indexOf(s.method) % theme.series.length],
            borderWidth: 3,
          }
        : { borderColor: theme.surface, borderWidth: 2 },
    };
  });
  const showLabels = cellCount <= 100;
  const fs = cellCount > 36 ? 9 : 11;
  return {
    ...baseOption(theme, { top: 8, bottom: 56, right: 12 }),
    tooltip: {
      ...(baseOption(theme).tooltip as object),
      trigger: "item",
      formatter: (p: { data: { sub: RowDecomposition["subdomains"][number] } }) => {
        const s = p.data.sub;
        const b = s.bounds.map(([lo, hi]) => `[${fmt.sig(lo, 3)}, ${fmt.sig(hi, 3)}]`).join(" × ");
        return [
          `<b>${L.subdomain} ${s.id}</b>`,
          `${L.complexity}: ${fmt.fixed(s.local, 3)}`,
          `${L.method}: ${s.method}`,
          `${L.bounds}: ${b}`,
          `${L.step}: ${fmt.sig(s.h, 3)}`,
          `${L.nodes}: ${fmt.int(s.nodes)}`,
          `${L.cost}: ${fmt.sig(s.cost, 3)}`,
        ].join("<br/>");
      },
    },
    xAxis: {
      ...axis(theme, {
        type: "category",
        data: Array.from({ length: cols }, (_, i) => String(i + 1)),
      }),
      splitArea: { show: false },
      splitLine: { show: false },
    },
    yAxis: {
      ...axis(
        theme,
        { type: "category", data: Array.from({ length: rows }, (_, i) => String(i + 1)) },
        true,
      ),
      splitArea: { show: false },
      splitLine: { show: false },
    },
    visualMap: {
      min: 0,
      max: 1,
      calculable: false,
      orient: "horizontal",
      left: "center",
      bottom: 4,
      itemWidth: 14,
      itemHeight: 160,
      text: ["1", "0"],
      textStyle: { color: theme.muted, fontSize: 11 },
      inRange: { color: heatRamp(theme) },
    },
    series: [
      {
        name: L.complexity,
        type: "heatmap",
        data,
        label: {
          show: showLabels,
          fontSize: fs,
          lineHeight: fs + 3,
          color: theme.dark ? "#e6eaf0" : "#14181f",
          formatter: (p: { data: { sub: RowDecomposition["subdomains"][number] } }) =>
            `${p.data.sub.id}\n${fmt.fixed(p.data.sub.local, 2)}`,
        },
        emphasis: { itemStyle: { shadowBlur: 6, shadowColor: "rgba(0,0,0,.35)" } },
      },
    ],
  };
}
