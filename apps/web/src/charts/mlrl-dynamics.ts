/** ECharts option builder for fig 4.6 (RL mesh dynamics). No ECharts import (type-only). */
import { axis, baseOption, type Option } from "./options.ts";
import type { ChartTheme } from "./theme.ts";

export type DynRole = "heuristic" | "policy" | "reference";

export interface DynLine {
  name: string;
  role: DynRole;
  x: readonly number[];
  y: readonly number[];
  /** Piecewise-constant data (cell counts between re-meshes, cell sizes): draw as steps. */
  step?: boolean;
}

/** Colour and dash per role, so the two controllers differ by more than hue. */
function lineStyle(theme: ChartTheme, role: DynRole) {
  switch (role) {
    case "heuristic":
      return { color: theme.series[0] ?? theme.accent, width: 2, type: "solid" as const };
    case "policy":
      return { color: theme.series[1] ?? theme.warn, width: 2, type: "dashed" as const };
    case "reference":
      return { color: theme.muted, width: 1.25, type: "dotted" as const };
  }
}

/** All series are positive and finite: a logarithmic axis is valid. */
export function canLog(lines: readonly DynLine[]): boolean {
  return (
    lines.length > 0 &&
    lines.every((l) => l.y.length > 0 && l.y.every((v) => Number.isFinite(v) && v > 0))
  );
}

export function dynamicsOption(
  theme: ChartTheme,
  o: {
    lines: readonly DynLine[];
    xName: string;
    yName: string;
    log: boolean;
    formatX: (v: number) => string;
    formatY: (v: number) => string;
  },
): Option {
  const base = baseOption(theme, { legend: true, top: 56, bottom: 34 });
  const tip = (base as { tooltip?: Record<string, unknown> }).tooltip ?? {};
  return {
    ...base,
    tooltip: {
      ...tip,
      trigger: "axis",
      textStyle: { color: theme.fg, fontSize: 12, fontFamily: theme.font },
      valueFormatter: (v: unknown) => o.formatY(Number(v)),
    },
    xAxis: axis(theme, {
      name: o.xName,
      type: "value",
      min: "dataMin",
      max: "dataMax",
      format: o.formatX,
    }),
    yAxis: axis(
      theme,
      { name: o.yName, type: o.log ? "log" : "value", scale: !o.log, format: o.formatY },
      true,
    ),
    series: o.lines.map((l) => {
      const style = lineStyle(theme, l.role);
      return {
        name: l.name,
        type: "line",
        showSymbol: false,
        ...(l.step ? { step: "end" } : {}),
        lineStyle: style,
        itemStyle: { color: style.color },
        emphasis: { focus: "series" },
        data: l.x.map((x, i) => [x, l.y[i]]),
      };
    }),
  };
}
