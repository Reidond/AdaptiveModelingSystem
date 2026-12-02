import { useMemo, useState } from "react";
import { ChartCard, type ChartTable } from "../../charts/ChartCard.tsx";
import { type ScalingSeries, scalingOption } from "../../charts/experiments-scaling.ts";
import { useChartTheme } from "../../charts/theme.ts";
import type { DictKey } from "../../i18n/dict.ts";
import { useI18n } from "../../i18n/index.tsx";
import { SimulatedBadge } from "../../ui/Badge.tsx";
import { Segmented } from "../../ui/Inputs.tsx";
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
  tableOf,
  useFormatters,
} from "./common.tsx";

const SCENARIOS = ["hotspots", "multilayer", "multiphysics"] as const;
type Scenario = (typeof SCENARIOS)[number];
const MODES = ["static", "dynamic", "dynamic-ml"] as const;
type Mode = (typeof MODES)[number];

const SCENARIO_KEY: Record<Scenario, DictKey> = {
  hotspots: "experiments.scaling.scn.hotspots",
  multilayer: "experiments.scaling.scn.multilayer",
  multiphysics: "experiments.scaling.scn.multiphysics",
};
const MODE_KEY: Record<Mode, DictKey> = {
  static: "experiments.mode.static",
  dynamic: "experiments.mode.dynamic",
  "dynamic-ml": "experiments.mode.dynamicMl",
};

/** The metrics plotted for a scenario; `thesis` is the key of the p = 16 reference in `reportedInThesis`. */
const METRICS = [
  {
    key: "speedup",
    title: "experiments.scaling.speedup",
    thesis: "speedup",
    ideal: "p",
    log: false,
  },
  {
    key: "efficiency",
    title: "experiments.scaling.efficiency",
    thesis: "efficiency",
    ideal: "one",
    log: false,
  },
  { key: "time", title: "experiments.scaling.time", thesis: "time", ideal: null, log: true },
  {
    key: "loadBalance",
    title: "experiments.scaling.balance",
    thesis: null,
    ideal: null,
    log: false,
  },
  {
    key: "commImbalance",
    title: "experiments.scaling.comm",
    thesis: null,
    ideal: null,
    log: false,
  },
] as const;

const PROCESSORS_FALLBACK = [1, 2, 4, 8, 16, 32];

function processorsOf(data: Payload): number[] {
  const p = data.summary.processors;
  return Array.isArray(p) && p.every(isNum) ? (p as number[]) : PROCESSORS_FALLBACK;
}

/** One metric per scheduling mode over the processor counts, with the thesis' p = 16 reference value. */
function buildSeries(
  rows: Row[],
  processors: number[],
  refP: number,
  key: string,
  thesisKey: string | null,
  name: (mode: Mode) => string,
): ScalingSeries[] {
  return MODES.map((mode) => {
    const at = (p: number) => rows.find((r) => r.mode === mode && r.p === p);
    const ref = at(refP)?.reportedInThesis;
    const thesisValue =
      thesisKey && ref && typeof ref === "object" ? (ref as Row)[thesisKey] : undefined;
    return {
      mode,
      name: name(mode),
      values: processors.map((p) => numAt(at(p) ?? {}, key)),
      ...(isNum(thesisValue) ? { thesis: { p: refP, value: thesisValue } } : {}),
    };
  });
}

export function ScalingSection({ data }: { data: Payload }) {
  const { t, fmt } = useI18n();
  const f = useFormatters();
  const theme = useChartTheme();
  const [scenario, setScenario] = useState<Scenario>("hotspots");
  const processors = useMemo(() => processorsOf(data), [data]);
  const rows = useMemo(() => rowsOf(data, `scaling-${scenario}`), [data, scenario]);
  const refP = processors.includes(16) ? 16 : (processors[processors.length - 1] ?? 1);

  const cell = (mode: Mode, p: number, key: string): number =>
    numAt(rows.find((r) => r.mode === mode && r.p === p) ?? {}, key);
  const triple = (key: string, digits: number) =>
    MODES.map((m) => f.sig(cell(m, refP, key), digits)).join(" / ");
  const modesHint = MODES.map((m) => t(MODE_KEY[m])).join(" / ");

  const stats: StatItem[] = [
    {
      key: "t1",
      label: t("experiments.scaling.t1"),
      value: `${f.sig(cell("static", 1, "time"), 4)} ${t("experiments.unit.simS")}`,
      hint: t("experiments.scaling.t1Hint"),
    },
    {
      key: "speedup",
      label: t("experiments.scaling.statSpeedup", { p: refP }),
      value: triple("speedup", 3),
      hint: modesHint,
    },
    {
      key: "eff",
      label: t("experiments.scaling.statEfficiency", { p: refP }),
      value: triple("efficiency", 3),
      hint: modesHint,
    },
    {
      key: "bal",
      label: t("experiments.scaling.statBalance", { p: refP }),
      value: triple("loadBalance", 3),
      hint: modesHint,
    },
    {
      key: "comm",
      label: t("experiments.scaling.statComm", { p: refP }),
      value: triple("commImbalance", 3),
      hint: t("experiments.scaling.commHint", { modes: modesHint }),
    },
  ];

  const charts = useMemo(
    () =>
      METRICS.map((m) => {
        const series = buildSeries(rows, processors, refP, m.key, m.thesis, (md) =>
          t(MODE_KEY[md]),
        );
        const option = scalingOption({ theme, fmt }, processors, series, {
          x: t("experiments.axis.p"),
          y: t(m.title),
          log: m.log,
          thesisName: t("experiments.legend.thesisRef"),
          ...(m.ideal === "p"
            ? { ideal: { name: t("experiments.scaling.ideal"), at: (p: number) => p } }
            : m.ideal === "one"
              ? { ideal: { name: t("experiments.scaling.ideal"), at: () => 1 } }
              : {}),
        });
        const table: ChartTable<Row> = {
          columns: [
            numColumn("p", t("experiments.axis.p"), f.sig, 3),
            ...MODES.map((mode) => numColumn(mode, t(MODE_KEY[mode]), f.sig, 4)),
          ],
          rows: processors.map((p, i) => {
            const out: Row = { p };
            for (const s of series) out[s.mode] = s.values[i];
            return out;
          }),
          getKey: (_, i) => i,
        };
        return { m, option, table };
      }),
    [rows, processors, refP, theme, fmt, t, f],
  );

  const mode = (v: unknown) =>
    typeof v === "string" && v in MODE_KEY ? t(MODE_KEY[v as Mode]) : String(v ?? f.dash);

  return (
    <>
      <div
        className="flex flex-wrap items-center gap-x-4 gap-y-2"
        data-testid="exp-scenario-select"
      >
        <span className="text-[13px] font-medium text-fg">
          {t("experiments.scaling.selectLabel")}
        </span>
        <Segmented<Scenario>
          label={t("experiments.scaling.selectLabel")}
          hideLabel
          className="min-w-0 max-w-full"
          value={scenario}
          onValueChange={setScenario}
          options={SCENARIOS.map((s) => ({ value: s, label: t(SCENARIO_KEY[s]) }))}
        />
      </div>
      <StatGrid items={stats} />
      <div className="grid gap-4 lg:grid-cols-2">
        {charts.map(({ m, option, table }) => (
          <ChartCard
            key={m.key}
            title={t(m.title)}
            subtitle={`${t(SCENARIO_KEY[scenario])}${m.log ? ` · ${t("chart.logScale")}` : ""}`}
            option={option}
            table={table}
            testId={`exp-chart-${m.key}`}
            height={300}
            actions={<SimulatedBadge />}
            footer={
              m.thesis
                ? t("experiments.scaling.refNote", { p: refP })
                : t("experiments.scaling.simNote")
            }
          />
        ))}
      </div>
      {SCENARIOS.map((s) => {
        const table = tableOf(data, `scaling-${s}`);
        return table ? (
          <ExperimentTableCard
            key={s}
            table={table}
            title={t(SCENARIO_KEY[s])}
            actions={<SimulatedBadge />}
            thesisHeader={`${t("common.reported")} · p = ${refP}`}
            tweaks={{
              mode: { cell: (r) => mode(r.mode) },
              p: { cell: (r) => fmt.int(numAt(r, "p")) },
              time: { digits: 4 },
              speedup: { digits: 3 },
              efficiency: { digits: 3 },
              loadBalance: { digits: 3 },
              commImbalance: { digits: 3 },
            }}
            rowClassName={(r) => (r.p === 1 ? "border-t-2 border-line-strong" : undefined)}
            footer={t("experiments.scaling.tableNote")}
          />
        ) : null;
      })}
    </>
  );
}
