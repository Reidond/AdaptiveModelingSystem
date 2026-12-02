import { useMemo } from "react";
import { ChartCard, type ChartTable } from "../../charts/ChartCard.tsx";
import {
  type WavePoint,
  waveAmplitudeOption,
  waveErrorOption,
} from "../../charts/experiments-wave.ts";
import { useChartTheme } from "../../charts/theme.ts";
import { useI18n } from "../../i18n/index.tsx";
import {
  ExperimentTableCard,
  isNum,
  numAt,
  numColumn,
  type Payload,
  type Row,
  rowsOf,
  StatGrid,
  type StatItem,
  summaryNum,
  TimingNote,
  tableOf,
  useFormatters,
  useMethodName,
} from "./common.tsx";

const thesisValue = (row: Row, key: string): number => {
  const ref = row.reportedInThesis;
  if (ref && typeof ref === "object") {
    const v = (ref as Row)[key];
    if (isNum(v)) return v;
  }
  return Number.NaN;
};

export function WaveSection({ data }: { data: Payload }) {
  const { t, fmt } = useI18n();
  const f = useFormatters();
  const theme = useChartTheme();
  const method = useMethodName();
  const main = tableOf(data, "t4.4");
  const cost = tableOf(data, "t4.4-cost");
  const rows = rowsOf(data, "t4.4");

  const points = useMemo<WavePoint[]>(
    () =>
      rows.map((r) => ({
        t: numAt(r, "t"),
        analytic: numAt(r, "analytic"),
        uniform: numAt(r, "numeric"),
        adaptive: numAt(r, "adaptiveNumeric"),
        thesisAnalytic: thesisValue(r, "analytic"),
        thesisModel: thesisValue(r, "model"),
        uniformErrorPct: numAt(r, "relativeErrorPercent"),
        adaptiveErrorPct: numAt(r, "adaptiveRelativeErrorPercent"),
        thesisErrorPct: thesisValue(r, "relativeErrorPercent"),
      })),
    [rows],
  );

  const gridSel = data.summary.gridSelection as
    | { epsilon?: number; selectedGrid?: number; converged?: boolean }
    | undefined;
  const pct = (v: number | undefined) => (v === undefined ? f.dash : `${f.sig(v, 3)} %`);
  const stats: StatItem[] = [
    {
      key: "errU",
      label: t("experiments.t44.errUniform"),
      value: pct(summaryNum(data, "maxRelativeErrorPercentUniform")),
      hint: t("experiments.t44.errHint"),
    },
    {
      key: "errA",
      label: t("experiments.t44.errAdaptive"),
      value: pct(summaryNum(data, "maxRelativeErrorPercentAdaptive")),
    },
    {
      key: "grid",
      label: t("experiments.t44.grid"),
      value: f.sig(summaryNum(data, "adaptiveGrid"), 3),
      hint: t("experiments.t44.gridHint", { eps: f.sig(gridSel?.epsilon, 2) }),
      ...(gridSel?.converged ? { tone: "ok" as const } : {}),
    },
    {
      key: "ratio",
      label: t("experiments.t44.stepRatio"),
      value: `${f.sig(summaryNum(data, "nodeStepRatio"), 3)}×`,
      hint: t("experiments.t44.stepRatioHint"),
    },
    {
      key: "amp",
      label: t("experiments.t44.ampRange"),
      value:
        points.length > 0
          ? `${f.sig(points[0]?.analytic, 3)} → ${f.sig(points[points.length - 1]?.analytic, 3)}`
          : f.dash,
      hint: t("experiments.t44.ampHint"),
    },
  ];

  const ampOption = useMemo(
    () =>
      waveAmplitudeOption({ theme, fmt }, points, {
        x: t("experiments.axis.t"),
        y: t("experiments.axis.amplitude"),
        analytic: t("experiments.legend.analyticShort"),
        uniform: t("experiments.legend.modelUniform"),
        adaptive: t("experiments.legend.modelAdaptive"),
        thesisAnalytic: t("experiments.legend.thesisAnalytic"),
        thesisModel: t("experiments.legend.thesisModel"),
      }),
    [points, theme, fmt, t],
  );
  const errOption = useMemo(
    () =>
      waveErrorOption({ theme, fmt }, points, {
        x: t("experiments.axis.t"),
        y: t("experiments.axis.relErrorPct"),
        uniform: t("experiments.legend.modelUniform"),
        adaptive: t("experiments.legend.modelAdaptive"),
        thesis: t("experiments.legend.thesisError"),
      }),
    [points, theme, fmt, t],
  );
  const ampTable = useMemo<ChartTable<Row>>(
    () => ({
      columns: [
        numColumn("t", "t", f.sig, 3),
        numColumn("analytic", t("experiments.legend.analyticShort"), f.sig, 5),
        numColumn("uniform", t("experiments.legend.modelUniform"), f.sig, 5),
        numColumn("adaptive", t("experiments.legend.modelAdaptive"), f.sig, 5),
        {
          ...numColumn("thesisAnalytic", t("experiments.legend.thesisAnalytic"), f.sig, 3),
          reference: true,
        },
        {
          ...numColumn("thesisModel", t("experiments.legend.thesisModel"), f.sig, 3),
          reference: true,
        },
      ],
      rows: points as unknown as Row[],
      getKey: (_, i) => i,
    }),
    [points, f, t],
  );
  const errTable = useMemo<ChartTable<Row>>(
    () => ({
      columns: [
        numColumn("t", "t", f.sig, 3),
        numColumn("uniformErrorPct", t("experiments.legend.modelUniform"), f.sig, 3),
        numColumn("adaptiveErrorPct", t("experiments.legend.modelAdaptive"), f.sig, 3),
        {
          ...numColumn("thesisErrorPct", t("experiments.legend.thesisError"), f.sig, 3),
          reference: true,
        },
      ],
      rows: points as unknown as Row[],
      getKey: (_, i) => i,
    }),
    [points, f, t],
  );

  return (
    <>
      <StatGrid items={stats} />
      {main && (
        <ExperimentTableCard
          table={main}
          tweaks={{
            t: { digits: 2 },
            analytic: { digits: 5 },
            numeric: { digits: 5 },
            adaptiveNumeric: { digits: 5 },
            relativeErrorPercent: { digits: 3 },
            adaptiveRelativeErrorPercent: { digits: 3 },
          }}
        />
      )}
      {cost && (
        <ExperimentTableCard
          table={cost}
          tweaks={{
            method: { cell: (r) => method(r.method) },
            grid: { cell: (r) => fmt.int(numAt(r, "grid")) },
            nodes: { cell: (r) => fmt.int(numAt(r, "nodes")) },
            steps: { cell: (r) => fmt.int(numAt(r, "steps")) },
            nodeSteps: { cell: (r) => fmt.int(numAt(r, "nodeSteps")) },
            timeMs: { cell: (r) => f.ms(r.timeMs), header: t("experiments.col.timeServer") },
          }}
          footer={<TimingNote timing={data.timing} />}
        />
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title={t("experiments.t44.amp.title")}
          subtitle={t("experiments.t44.amp.sub")}
          option={ampOption}
          table={ampTable}
          testId="exp-chart-amplitude"
          height={320}
          footer={t("experiments.t44.refNote")}
        />
        <ChartCard
          title={t("experiments.t44.err.title")}
          subtitle={`${t("experiments.t44.err.sub")} · ${t("chart.logScale")}`}
          option={errOption}
          table={errTable}
          testId="exp-chart-error"
          height={320}
          footer={t("experiments.t44.refNote")}
        />
      </div>
    </>
  );
}
