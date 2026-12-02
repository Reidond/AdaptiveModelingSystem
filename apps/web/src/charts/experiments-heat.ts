/** Chart options of the P3 experiment (t4.3): heat in a heterogeneous medium. */
import type { Formatter } from "../lib/format.ts";
import type { P3Data } from "../pages/experiments/profiles-types.ts";
import { chartBase, pointTooltip, sciTick, sigTick, type XY, xy } from "./experiments-common.ts";
import { axis, type Option } from "./options.ts";
import type { ChartTheme } from "./theme.ts";

interface Ctx {
  theme: ChartTheme;
  fmt: Formatter;
}

type Profile = P3Data["profiles"][number];

/** u(x, T): reference (fine), coarse uniform and adaptive. */
export function heatFieldOption(
  { theme, fmt }: Ctx,
  p: Profile,
  o: { x: string; u: string; reference: string; coarse: string; adaptive: string },
): Option {
  const base = chartBase(theme, { legend: true, bottom: 44 });
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.u) },
    xAxis: axis(theme, { name: o.x, min: 0, max: 1, format: sigTick(fmt, 2) }),
    yAxis: axis(theme, { name: o.u, format: sigTick(fmt, 2) }, true),
    series: [
      {
        name: o.reference,
        type: "line",
        showSymbol: false,
        // A wide translucent band under the other two, so differences stay visible.
        lineStyle: { color: theme.fg, width: 6, opacity: 0.3 },
        itemStyle: { color: theme.fg },
        data: xy(p.reference),
        z: 1,
      },
      {
        name: o.adaptive,
        type: "line",
        showSymbol: false,
        lineStyle: { color: theme.series[0], width: 2 },
        itemStyle: { color: theme.series[0] },
        data: xy(p.adaptive),
        z: 2,
      },
      {
        name: o.coarse,
        type: "line",
        showSymbol: false,
        lineStyle: { color: theme.series[1], width: 1.5, type: "dashed" },
        itemStyle: { color: theme.series[1] },
        data: xy(p.coarse),
        z: 3,
      },
    ],
  };
}

/** Conductivity k(x). */
export function heatConductivityOption(
  { theme, fmt }: Ctx,
  p: Profile,
  o: { x: string; k: string },
): Option {
  const base = chartBase(theme, { top: 16, bottom: 44 });
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.k) },
    xAxis: axis(theme, { name: o.x, min: 0, max: 1, format: sigTick(fmt, 2) }),
    yAxis: axis(theme, { name: o.k, format: sciTick(fmt) }, true),
    series: [
      {
        name: o.k,
        type: "line",
        showSymbol: false,
        lineStyle: { color: theme.series[2], width: 2 },
        itemStyle: { color: theme.series[2] },
        data: xy(p.k),
      },
    ],
  };
}

/** Cell size of the adaptive mesh at T over x (log scale: it spans a few binary levels). */
export function heatSpacingOption(
  { theme, fmt }: Ctx,
  p: Profile,
  o: { x: string; dx: string },
): Option {
  const base = chartBase(theme, { top: 16, bottom: 44 });
  return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item", formatter: pointTooltip(fmt, o.x, o.dx) },
    xAxis: axis(theme, { name: o.x, min: 0, max: 1, format: sigTick(fmt, 2) }),
    yAxis: axis(theme, { type: "log", name: o.dx, format: sciTick(fmt) }, true),
    series: [
      {
        name: o.dx,
        type: "line",
        step: "middle",
        showSymbol: false,
        lineStyle: { color: theme.series[4], width: 2 },
        itemStyle: { color: theme.series[4] },
        data: xy(p.dx).filter(([, y]) => y > 0) satisfies XY[],
      },
    ],
  };
}

/** L2 error of coarse / adaptive / equal-node uniform per profile (from the payload table), log scale. */
export function heatErrorOption(
  { theme, fmt }: Ctx,
  rows: { profile: string; coarse: number; adaptive: number; equalNodes: number }[],
  o: { y: string; coarse: string; adaptive: string; equalNodes: string },
): Option {
  // Markers, not bars: bars on a log axis hang down from 1 and would misread as "negative".
  const base = chartBase(theme, { legend: true, bottom: 28 });
  const marker = (
    name: string,
    color: string | undefined,
    symbol: string,
    pick: (r: (typeof rows)[number]) => number,
  ) => ({
    name,
    type: "scatter",
    symbol,
    symbolSize: 13,
    itemStyle: { color, borderColor: theme.surface, borderWidth: 1 },
    data: rows.map((r) => {
      const v = pick(r);
      return [r.profile, Number.isFinite(v) && v > 0 ? v : null];
    }),
  });
  return {
    ...base,
    tooltip: {
      ...base.tooltip,
      trigger: "item",
      formatter: (p: { seriesName?: string; value?: unknown }) => {
        const v = Array.isArray(p.value) ? p.value : [];
        return `${p.seriesName ?? ""}<br/>${String(v[0] ?? "")}: ${typeof v[1] === "number" ? fmt.sig(v[1], 3) : "—"}`;
      },
    },
    xAxis: axis(theme, {
      type: "category",
      data: rows.map((r) => r.profile),
      nameLocation: "middle",
    }),
    yAxis: axis(theme, { type: "log", name: o.y, format: sciTick(fmt) }, true),
    series: [
      marker(o.coarse, theme.series[1], "rect", (r) => r.coarse),
      marker(o.equalNodes, theme.series[3], "triangle", (r) => r.equalNodes),
      marker(o.adaptive, theme.series[0], "circle", (r) => r.adaptive),
    ],
  };
}
