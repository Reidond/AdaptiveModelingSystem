/** ECharts option builders for the ML/RL page: training curves and the depth sweep. No ECharts import (type-only). */
import { axis, baseOption, type Option } from "./options.ts";
import type { ChartTheme } from "./theme.ts";

export interface CurveLine {
  name: string;
  values: readonly number[];
}

/** A logarithmic axis is only valid when every value is positive and finite. */
export function canUseLog(lines: readonly CurveLine[]): boolean {
  return (
    lines.length > 0 &&
    lines.every((l) => l.values.length > 0 && l.values.every((v) => Number.isFinite(v) && v > 0))
  );
}

/** Tooltip of the app's look with locale-aware values. */
function tooltip(theme: ChartTheme, base: Option, formatY: (v: number) => string) {
  const t = (base as { tooltip?: Record<string, unknown> }).tooltip ?? {};
  return {
    ...t,
    trigger: "axis",
    textStyle: { color: theme.fg, fontSize: 12, fontFamily: theme.font },
    valueFormatter: (v: unknown) => formatY(Number(v)),
  };
}

const integerTicks = { minInterval: 1 };

/**
 * One or more series against their index (epoch / PPO iteration / depth, 1-based) on a linear or a
 * logarithmic y axis. `log` must already have been checked with `canUseLog`.
 */
export function curveOption(
  theme: ChartTheme,
  o: {
    lines: readonly CurveLine[];
    xName: string;
    yName: string;
    log: boolean;
    formatY: (v: number) => string;
    formatX: (v: number) => string;
  },
): Option {
  const base = baseOption(theme, {
    legend: o.lines.length > 1,
    top: o.lines.length > 1 ? 56 : 40,
    bottom: 34,
  });
  const points = Math.max(...o.lines.map((l) => l.values.length));
  const floor = Math.min(...o.lines.flatMap((l) => l.values));
  return {
    ...base,
    tooltip: tooltip(theme, base, o.formatY),
    xAxis: {
      ...axis(theme, { name: o.xName, type: "value", min: 1, format: o.formatX }),
      ...integerTicks,
    },
    yAxis: axis(
      theme,
      {
        name: o.yName,
        type: o.log ? "log" : "value",
        scale: !o.log,
        // A series that touches zero (KL, clip fraction) keeps zero as the axis floor.
        ...(!o.log && floor === 0 ? { min: 0 } : {}),
        format: o.formatY,
      },
      true,
    ),
    series: o.lines.map((l) => ({
      name: l.name,
      type: "line",
      showSymbol: points <= 40,
      symbolSize: 6,
      lineStyle: { width: 2 },
      emphasis: { focus: "series" },
      data: l.values.map((v, i) => [i + 1, v]),
    })),
  };
}

/** Fig. 4.5: test loss against the number of hidden layers; the best depth is highlighted. */
export function depthOption(
  theme: ChartTheme,
  o: {
    name: string;
    values: readonly number[];
    best: number | null;
    xName: string;
    yName: string;
    bestLabel: string;
    formatY: (v: number) => string;
    formatX: (v: number) => string;
  },
): Option {
  const base = baseOption(theme, { top: 40, bottom: 34 });
  return {
    ...base,
    tooltip: tooltip(theme, base, o.formatY),
    xAxis: {
      ...axis(theme, {
        name: o.xName,
        type: "value",
        min: 1,
        max: o.values.length,
        format: o.formatX,
      }),
      ...integerTicks,
    },
    yAxis: axis(theme, { name: o.yName, type: "value", scale: true, format: o.formatY }, true),
    series: [
      {
        name: o.name,
        type: "line",
        symbolSize: 8,
        lineStyle: { width: 2 },
        data: o.values.map((v, i) => {
          const depth = i + 1;
          const best = depth === o.best;
          return {
            value: [depth, v],
            ...(best
              ? {
                  symbolSize: 14,
                  itemStyle: { color: theme.ok },
                  label: {
                    show: true,
                    position: "top",
                    color: theme.ok,
                    fontSize: 12,
                    formatter: o.bestLabel,
                  },
                }
              : {}),
          };
        }),
      },
    ],
  };
}
