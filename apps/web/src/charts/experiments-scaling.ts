/** Chart options of the scaling experiment (table 4.5, virtual cluster — every number is simulated). */
import type { Formatter } from "../lib/format.ts";
import { chartBase, modeColor, referenceStyle, sigTick } from "./experiments-common.ts";
import { axis, type Option } from "./options.ts";
import type { ChartTheme } from "./theme.ts";

interface Ctx {
  theme: ChartTheme;
  fmt: Formatter;
}

export interface ScalingSeries {
  mode: string;
  name: string;
  /** One value per processor count (NaN when missing). */
  values: number[];
  /** Thesis reference value at p = 16 (reference only), if any. */
  thesis?: { p: number; value: number };
}

/**
 * One metric (T(p), speedup, efficiency, balance …) against the processor count p for the three
 * scheduling modes; optional ideal line and the thesis' p = 16 values as hollow reference markers.
 */
export function scalingOption(
  { theme, fmt }: Ctx,
  processors: number[],
  series: ScalingSeries[],
  o: {
    x: string;
    y: string;
    log?: boolean;
    /** Ideal curve (speedup = p, efficiency = 1). */
    ideal?: { name: string; at: (p: number) => number };
    thesisName: string;
    digits?: number;
  },
): Option {
  const base = chartBase(theme, { legend: true, entries: 5, bottom: 44 });
  const cat = processors.map((p) => String(p));
  const line: unknown[] = series.map((s, i) => ({
    name: s.name,
    type: "line",
    symbol: "circle",
    symbolSize: 6,
    lineStyle: { color: modeColor(theme, i), width: 2 },
    itemStyle: { color: modeColor(theme, i) },
    data: s.values.map((v) => (Number.isFinite(v) && (!o.log || v > 0) ? v : null)),
    z: 2,
  }));
  if (o.ideal) {
    const ideal = o.ideal;
    line.push({
      name: ideal.name,
      type: "line",
      showSymbol: false,
      lineStyle: { color: theme.muted, width: 1.25, type: "dotted" },
      itemStyle: { color: theme.muted },
      data: processors.map((p) => ideal.at(p)),
      z: 1,
    });
  }
  const ref = referenceStyle(theme);
  const thesisPoints = series.flatMap((s, i) => {
    const th = s.thesis;
    if (!th) return [];
    const idx = processors.indexOf(th.p);
    if (idx < 0) return [];
    return [
      {
        value: [idx, th.value],
        itemStyle: { color: theme.surface, borderColor: modeColor(theme, i), borderWidth: 2 },
      },
    ];
  });
  if (thesisPoints.length > 0) {
    line.push({
      name: o.thesisName,
      type: "scatter",
      symbol: "diamond",
      symbolSize: 11,
      itemStyle: ref.itemStyle,
      data: thesisPoints,
      z: 4,
    });
  }
  return {
    ...base,
    tooltip: {
      ...base.tooltip,
      trigger: "axis",
      valueFormatter: (v: unknown) => (typeof v === "number" ? fmt.sig(v, o.digits ?? 4) : "—"),
    },
    xAxis: axis(theme, { type: "category", name: o.x, data: cat }),
    yAxis: o.log
      ? axis(theme, { type: "log", name: o.y, format: sigTick(fmt, 3) }, true)
      : axis(theme, { name: o.y, min: 0, format: sigTick(fmt, 3) }, true),
    series: line,
  };
}
