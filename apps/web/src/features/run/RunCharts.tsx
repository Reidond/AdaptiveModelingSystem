import type { IterationRow } from "@ams/core";
import { useMemo } from "react";
import { ChartCard } from "../../charts/ChartCard.tsx";
import { useChartTheme } from "../../charts/theme.ts";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";
import { Badge } from "../../ui/Badge.tsx";
import type { Column } from "../../ui/DataTable.tsx";
import { SelectField } from "../../ui/Select.tsx";
import { TimingBadge } from "../../ui/TimingBadge.tsx";
import {
  type ChartLabels,
  cellOf,
  decompositionOption,
  dynamicsOption,
  errorTimeOption,
  forecastOption,
  type HeatLabels,
  utilizationOption,
} from "./charts.ts";
import { type ClockSource, iterationWork } from "./clock.ts";
import { displayIteration, resourceIds } from "./derive.ts";
import { resourceName } from "./names.ts";

function useLabels(): ChartLabels {
  const { t } = useI18n();
  return useMemo(
    () => ({
      iteration: t("chart.iteration"),
      error: t("run.axis.error"),
      tolerance: t("run.series.tolerance"),
      time: t("run.series.time"),
      wall: t("run.series.wall"),
      work: t("run.series.work"),
      util: t("run.axis.util"),
      mean: t("run.series.mean"),
      forecast: t("run.series.forecast"),
      observed: t("run.series.observed"),
      resource: (id: string) => resourceName(t, id),
    }),
    [t],
  );
}

interface Props {
  rows: readonly IterationRow[];
  epsilon: number | null;
}

/** Error per iteration + the tolerance line — the chart of the thesis dashboard (Д1). */
export function DynamicsChart({
  rows,
  epsilon,
  height = 300,
  deferLoad = false,
}: Props & { height?: number; deferLoad?: boolean }) {
  const { t, fmt } = useI18n();
  const theme = useChartTheme();
  const L = useLabels();
  const option = useMemo(
    () => (rows.length ? dynamicsOption(theme, rows, epsilon, L, fmt) : null),
    [theme, rows, epsilon, L, fmt],
  );
  const cols: Column<IterationRow>[] = [
    { key: "k", header: t("run.col.iteration"), cell: (r) => displayIteration(r.iteration) },
    { key: "error", header: t("run.axis.error"), align: "right", cell: (r) => fmt.sci(r.error, 3) },
    ...(epsilon === null
      ? []
      : [
          {
            key: "eps",
            header: t("run.series.tolerance"),
            align: "right" as const,
            cell: () => fmt.sci(epsilon, 2),
          },
        ]),
  ];
  return (
    <ChartCard
      title={t("run.chart.dynamics")}
      subtitle={t("run.chart.dynamics.sub")}
      option={option}
      height={height}
      testId="chart-dynamics"
      deferLoad={deferLoad}
      table={{ columns: cols, rows, getKey: (r) => r.iteration }}
      empty={t("run.chart.waiting")}
    />
  );
}

/** The note under the Д3 chart: where the plotted times come from. */
const TIME_NOTE = {
  "edge-roundtrip": "run.timeNote.edgeRoundtrip",
  browser: "run.timeNote",
  node: "run.timeNote",
  mixed: "run.timeNote.mixed",
  simulated: "run.timeNote.simulated",
  "work-model": "timing.work-model.hint",
  untimed: "run.timeNote.untimed",
} as const satisfies Record<ClockSource, DictKey>;

/**
 * Error and time (thesis Д3). Time is plotted with its source labelled (`edge-roundtrip` includes dispatch overhead,
 * `simulated` is modelled); only a run stored without any timing label (`untimed`: a frozen Worker clock) shows the
 * work (mesh nodes) on the right axis instead.
 */
export function ErrorTimeChart({ rows, clock }: Pick<Props, "rows"> & { clock: ClockSource }) {
  const { t, fmt } = useI18n();
  const theme = useChartTheme();
  const L = useLabels();
  const work = clock === "untimed";
  const option = useMemo(
    () => (rows.length ? errorTimeOption(theme, rows, L, fmt, work ? "work" : "time") : null),
    [theme, rows, L, fmt, work],
  );
  const cols: Column<IterationRow>[] = [
    { key: "k", header: t("run.col.iteration"), cell: (r) => displayIteration(r.iteration) },
    { key: "error", header: t("run.axis.error"), align: "right", cell: (r) => fmt.sci(r.error, 3) },
    ...(work
      ? [
          {
            key: "work",
            header: t("run.series.work"),
            align: "right" as const,
            cell: (r: IterationRow) => fmt.int(iterationWork(r)),
          },
        ]
      : [
          {
            key: "time",
            header: t("run.series.time"),
            align: "right" as const,
            cell: (r: IterationRow) => fmt.sig(r.timeMs, 3),
          },
          {
            key: "wall",
            header: t("run.series.wall"),
            align: "right" as const,
            cell: (r: IterationRow) => fmt.sig(r.execution?.wallMs, 3),
          },
        ]),
  ];
  return (
    <ChartCard
      title={t(work ? "run.chart.errorWork" : "run.chart.errorTime")}
      subtitle={t(work ? "run.chart.errorWork.sub" : "run.chart.errorTime.sub")}
      option={option}
      testId="chart-error-time"
      table={{ columns: cols, rows, getKey: (r) => r.iteration }}
      actions={<TimingBadge source={clock} testId="chart-timing-badge" />}
      footer={t(TIME_NOTE[clock])}
      empty={t("run.chart.waiting")}
    />
  );
}

export function UtilizationChart({ rows }: Pick<Props, "rows">) {
  const { t, fmt } = useI18n();
  const theme = useChartTheme();
  const L = useLabels();
  const ids = useMemo(() => resourceIds(rows), [rows]);
  const option = useMemo(
    () => (rows.length ? utilizationOption(theme, rows, ids, L, fmt) : null),
    [theme, rows, ids, L, fmt],
  );
  const cols: Column<IterationRow>[] = [
    { key: "k", header: t("run.col.iteration"), cell: (r) => displayIteration(r.iteration) },
    ...ids.map((id) => ({
      key: id,
      header: `${L.resource(id)}, %`,
      align: "right" as const,
      cell: (r: IterationRow) =>
        r.utilization[id] === undefined ? t("common.na") : fmt.fixed(r.utilization[id] * 100, 1),
    })),
    {
      key: "mean",
      header: `${t("run.series.mean")}, %`,
      align: "right",
      cell: (r) => fmt.fixed(r.utilizationMean * 100, 1),
    },
  ];
  return (
    <ChartCard
      title={t("run.chart.util")}
      subtitle={t("run.chart.util.sub")}
      option={option}
      testId="chart-utilization"
      table={{ columns: cols, rows, getKey: (r) => r.iteration }}
      empty={t("run.chart.waiting")}
    />
  );
}

export function ForecastChart({ rows }: Pick<Props, "rows">) {
  const { t, fmt } = useI18n();
  const theme = useChartTheme();
  const L = useLabels();
  const option = useMemo(
    () => (rows.length ? forecastOption(theme, rows, L, fmt) : null),
    [theme, rows, L, fmt],
  );
  const cols: Column<IterationRow>[] = [
    { key: "k", header: t("run.col.iteration"), cell: (r) => displayIteration(r.iteration) },
    {
      key: "obs",
      header: t("run.series.observed"),
      align: "right",
      cell: (r) => fmt.sci(r.error, 3),
    },
    {
      key: "fc",
      header: t("run.series.forecast"),
      align: "right",
      cell: (r) => (r.status === "ok" ? fmt.sci(r.forecast.error, 3) : t("common.none")),
    },
    {
      key: "ratio",
      header: t("run.col.ratio"),
      align: "right",
      cell: (r) => (r.status === "ok" ? `×${fmt.sig(r.ratio.error, 3)}` : t("common.none")),
    },
  ];
  return (
    <ChartCard
      title={t("run.chart.forecast")}
      subtitle={t("run.chart.forecast.sub")}
      option={option}
      testId="chart-forecast"
      table={{ columns: cols, rows, getKey: (r) => r.iteration }}
      empty={t("run.chart.waiting")}
    />
  );
}

/** Subdomain grid of one iteration with ids and complexity (thesis Д2). */
export function DecompositionHeatmap({
  rows,
  selected,
  onSelect,
}: {
  rows: readonly IterationRow[];
  selected: number | null;
  onSelect: (iteration: number) => void;
}) {
  const { t, fmt } = useI18n();
  const theme = useChartTheme();
  const withDec = rows.filter((r) => r.decomposition);
  const row = withDec.find((r) => r.iteration === selected) ?? withDec.at(-1);
  const dec = row?.decomposition;
  const H: HeatLabels = useMemo(
    () => ({
      complexity: t("run.heat.complexity"),
      subdomain: t("run.heat.subdomain"),
      bounds: t("run.heat.bounds"),
      step: t("run.heat.step"),
      nodes: t("run.heat.nodes"),
      cost: t("run.heat.cost"),
      method: t("run.col.method"),
    }),
    [t],
  );
  const option = useMemo(
    () => (dec ? decompositionOption(theme, dec, H, fmt) : null),
    [theme, dec, H, fmt],
  );
  const mix = row ? Object.entries(row.methodMix) : [];
  const cols: Column<NonNullable<typeof dec>["subdomains"][number]>[] = [
    { key: "id", header: t("run.heat.subdomain"), cell: (s) => s.id },
    {
      key: "pos",
      header: t("run.heat.position"),
      cell: (s) =>
        cellOf(dec?.split ?? [], s.index)
          .map((n) => n + 1)
          .join("×"),
    },
    {
      key: "bounds",
      header: t("run.heat.bounds"),
      cell: (s) => s.bounds.map(([lo, hi]) => `[${fmt.sig(lo, 3)}, ${fmt.sig(hi, 3)}]`).join(" × "),
    },
    {
      key: "local",
      header: t("run.heat.complexity"),
      align: "right",
      cell: (s) => fmt.fixed(s.local, 3),
    },
    { key: "method", header: t("run.col.method"), cell: (s) => s.method },
    { key: "h", header: t("run.heat.step"), align: "right", cell: (s) => fmt.sig(s.h, 3) },
    { key: "nodes", header: t("run.heat.nodes"), align: "right", cell: (s) => fmt.int(s.nodes) },
    { key: "cost", header: t("run.heat.cost"), align: "right", cell: (s) => fmt.sig(s.cost, 3) },
  ];
  const picker = withDec.length > 1 && row && (
    <SelectField
      className="min-w-40"
      label={t("run.heat.iteration")}
      value={String(row.iteration)}
      onValueChange={(v) => onSelect(Number(v))}
      options={withDec.map((r) => ({
        value: String(r.iteration),
        label: `${t("run.col.iteration")} ${displayIteration(r.iteration)} — ${r.method}`,
      }))}
      testId="heat-iteration"
    />
  );
  const [cols_, rows_] = dec
    ? [dec.split[0] ?? 1, (dec.split[1] ?? 1) * (dec.split[2] ?? 1)]
    : [1, 1];
  return (
    <ChartCard
      title={t("run.chart.decomposition")}
      subtitle={
        dec && row
          ? t("run.heat.summary", {
              level: dec.level,
              grid: dec.split.join("×"),
              n: dec.subdomains.length,
            })
          : undefined
      }
      option={option}
      height={Math.max(260, Math.min(520, 120 + rows_ * 44))}
      testId="chart-decomposition"
      actions={picker || undefined}
      table={{ columns: cols, rows: dec?.subdomains ?? [], getKey: (s) => s.id, maxRows: 300 }}
      footer={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{t("run.heat.legend", { cols: cols_, rows: rows_ })}</span>
          {mix.map(([m, n]) => (
            <Badge key={m} tone="neutral">
              {m} × {n}
            </Badge>
          ))}
        </span>
      }
      empty={t("run.heat.empty")}
    />
  );
}
