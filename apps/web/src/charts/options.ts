/**
 * Helpers that build ECharts options in the app's look. Builders take a `ChartTheme` so charts follow the
 * light/dark tokens; they return plain option objects (no ECharts import → no bundle cost until a chart renders).
 */
import type { EChartsCoreOption } from "echarts/core";
import type { ChartTheme } from "./theme.ts";

export type Option = EChartsCoreOption;

export interface AxisSpec {
  name?: string;
  type?: "value" | "log" | "category";
  min?: number | "dataMin";
  max?: number | "dataMax";
  /** Formats tick labels (locale-aware, supplied by the page). */
  format?: (v: number) => string;
  data?: (string | number)[];
  /** Leave the axis name at the end (default) or centre it. */
  nameLocation?: "middle" | "end";
  scale?: boolean;
}

export function axis(theme: ChartTheme, s: AxisSpec = {}, vertical = false) {
  const labelFormatter = s.format ? (v: number) => s.format?.(v) : undefined;
  return {
    type: s.type ?? "value",
    ...(s.name ? { name: s.name } : {}),
    nameLocation: s.nameLocation ?? (vertical ? "end" : "middle"),
    nameGap: vertical ? 12 : 30,
    nameTextStyle: { color: theme.muted, fontSize: 12, ...(vertical ? { align: "left" } : {}) },
    ...(s.min === undefined ? {} : { min: s.min }),
    ...(s.max === undefined ? {} : { max: s.max }),
    ...(s.scale ? { scale: true } : {}),
    ...(s.data ? { data: s.data } : {}),
    axisLine: { lineStyle: { color: theme.line } },
    axisTick: { lineStyle: { color: theme.line } },
    axisLabel: {
      color: theme.muted,
      fontSize: 11,
      hideOverlap: true,
      ...(labelFormatter ? { formatter: labelFormatter } : {}),
    },
    splitLine: { show: vertical, lineStyle: { color: theme.line, type: "dashed", opacity: 0.7 } },
  };
}

/** Grid + typography + tooltip common to all charts. */
export function baseOption(
  theme: ChartTheme,
  o: { legend?: boolean; top?: number; right?: number; left?: number; bottom?: number } = {},
): Option {
  return {
    color: theme.series,
    backgroundColor: "transparent",
    textStyle: { fontFamily: theme.font, color: theme.fg },
    animationDuration: 350,
    animationEasing: "cubicOut",
    grid: {
      left: o.left ?? 8,
      right: o.right ?? 16,
      // Room for a legend that wraps to two rows on a phone, above the axis name.
      top: o.top ?? (o.legend ? 62 : 16),
      bottom: o.bottom ?? 8,
      containLabel: true,
    },
    ...(o.legend
      ? {
          legend: {
            top: 0,
            left: 0,
            icon: "roundRect",
            itemWidth: 14,
            itemHeight: 3,
            textStyle: { color: theme.muted, fontSize: 12 },
          },
        }
      : {}),
    tooltip: {
      trigger: "axis",
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.line,
      borderWidth: 1,
      padding: [8, 10],
      textStyle: { color: theme.fg, fontSize: 12, fontFamily: theme.font },
      extraCssText: "box-shadow: 0 8px 24px -8px rgba(0,0,0,.25); border-radius: 10px;",
    },
  };
}

/** A dashed horizontal reference line (tolerance ε, thresholds). */
export function refLine(theme: ChartTheme, value: number, name: string, color: string = theme.bad) {
  return {
    silent: true,
    symbol: "none",
    lineStyle: { color, type: "dashed", width: 1.5 },
    label: { color, formatter: name, position: "insideEndTop", fontSize: 11 },
    data: [{ yAxis: value, name }],
  };
}

/** Sequential single-hue colour ramp for heatmaps (light → deep blue; dark theme: dim → bright). */
export function heatRamp(theme: ChartTheme): string[] {
  return theme.dark ? ["#14213a", "#2c5aa8", "#a8c8ff"] : ["#eef4fd", "#7aa5e6", "#1d4592"];
}

/** Readable label colour on a heatmap cell with normalized value `v` ∈ [0, 1] (matches `heatRamp`). */
export function heatLabelColor(theme: ChartTheme, v: number): string {
  if (theme.dark) return v > 0.65 ? "#0b1220" : "#e6eaf0";
  return v > 0.5 ? "#ffffff" : "#14181f";
}
