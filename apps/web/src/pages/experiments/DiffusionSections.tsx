import { useMemo, useState } from "react";
import { ChartCard, type ChartTable } from "../../charts/ChartCard.tsx";
import {
  errorWorkOption,
  nodeCountOption,
  p1ErrorOption,
  p1ProfilesOption,
  p1ReferenceOption,
  p2ProfilesOption,
  p2SpacingOption,
} from "../../charts/experiments-diffusion.ts";
import { useChartTheme } from "../../charts/theme.ts";
import { useI18n } from "../../i18n/index.tsx";
import { Segmented } from "../../ui/Inputs.tsx";
import {
  ChartSlot,
  ExperimentTableCard,
  gridOf,
  interp,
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
  thinRows,
  useFormatters,
  useMethodName,
} from "./common.tsx";
import { useProfiles } from "./useProfiles.ts";

type View = "zoom" | "full";

function ViewSwitch({ value, onChange }: { value: View; onChange: (v: View) => void }) {
  const { t } = useI18n();
  return (
    <Segmented<View>
      label={t("experiments.view.label")}
      hideLabel
      value={value}
      onValueChange={onChange}
      options={[
        { value: "zoom", label: t("experiments.view.zoom") },
        { value: "full", label: t("experiments.view.full") },
      ]}
    />
  );
}

const intCell = (fmtInt: (v: number) => string, key: string) => (row: Row) =>
  isNum(row[key]) ? fmtInt(row[key] as number) : String(row[key] ?? "—");

// ───────────────────────────── t4.1 ─────────────────────────────

export function T41Section({ data }: { data: Payload }) {
  const { t, fmt } = useI18n();
  const f = useFormatters();
  const theme = useChartTheme();
  const prof = useProfiles("p1");
  const [view, setView] = useState<View>("zoom");
  const table = tableOf(data, "t4.1");

  const pct = (v: number | undefined) => (v === undefined ? f.dash : `${f.sig(v, 3)} %`);
  const errA = summaryNum(data, "maxRelativeErrorPercentAdaptive");
  const errU = summaryNum(data, "maxRelativeErrorPercentUniform");
  const stats: StatItem[] = [
    {
      key: "peak",
      label: t("experiments.t41.peak"),
      value: f.sig(summaryNum(data, "peakAnalytic"), 5),
      hint: t("experiments.t41.peakHint"),
    },
    {
      key: "errA",
      label: t("experiments.t41.errAdaptive"),
      value: pct(errA),
      ...(errA !== undefined && errA < 1 ? { tone: "ok" as const } : {}),
      hint: t("experiments.t41.errHint"),
    },
    {
      key: "errU",
      label: t("experiments.t41.errUniform"),
      value: pct(errU),
      ...(errU !== undefined && errU < 1 ? { tone: "ok" as const } : {}),
    },
    {
      key: "l2A",
      label: t("experiments.t41.l2Adaptive"),
      value: pct(summaryNum(data, "relativeL2PercentAdaptive")),
    },
    {
      key: "l2U",
      label: t("experiments.t41.l2Uniform"),
      value: pct(summaryNum(data, "relativeL2PercentUniform")),
    },
    {
      key: "nodes",
      label: t("experiments.t41.nodes"),
      value: `${fmt.int(summaryNum(data, "nodesUniform"))} / ${f.sig(summaryNum(data, "nodesAdaptiveMean"), 3)}`,
      hint: t("experiments.t41.nodesHint"),
    },
  ];

  const profilesOption = useMemo(
    () =>
      prof.data
        ? p1ProfilesOption({ theme, fmt }, prof.data, {
            zoom: view === "zoom",
            x: t("experiments.axis.x"),
            u: t("experiments.axis.u"),
            analytic: (tt) => t("experiments.legend.analytic", { t: fmt.sig(tt, 2) }),
            numeric: (tt) => t("experiments.legend.adaptiveNodes", { t: fmt.sig(tt, 2) }),
          })
        : null,
    [prof.data, theme, fmt, t, view],
  );
  const errorOption = useMemo(
    () =>
      prof.data
        ? p1ErrorOption({ theme, fmt }, prof.data, {
            t: 0.05,
            x: t("experiments.axis.x"),
            y: t("experiments.t41.errAxis"),
            adaptive: t("experiments.legend.adaptive"),
            uniform: t("experiments.legend.uniform"),
          })
        : null,
    [prof.data, theme, fmt, t],
  );
  const profilesTable = useMemo<ChartTable<Row>>(() => {
    const rows: Row[] = [];
    for (const s of prof.data?.snapshots ?? []) {
      for (let i = 0; i < s.adaptive.x.length; i++) {
        rows.push({
          t: s.t,
          x: s.adaptive.x[i],
          numeric: s.adaptive.y[i],
          analytic: s.adaptiveExact[i],
        });
      }
    }
    return {
      columns: [
        numColumn("t", "t", f.sig, 3),
        numColumn("x", "x", f.sig, 4),
        numColumn("numeric", t("experiments.legend.numeric"), f.sig, 5),
        numColumn("analytic", t("experiments.legend.analyticShort"), f.sig, 5),
      ],
      rows,
      getKey: (_, i) => i,
      maxRows: 200,
    };
  }, [prof.data, f, t]);
  const errorTable = useMemo<ChartTable<Row>>(() => {
    const rows: Row[] = [];
    const s = prof.data?.snapshots.find((q) => Math.abs(q.t - 0.05) < 1e-12);
    if (s) {
      const peak = Math.max(...s.analytic.y);
      for (let i = 0; i < s.adaptive.x.length; i++) {
        rows.push({
          x: s.adaptive.x[i],
          adaptive: Math.abs((s.adaptive.y[i] as number) - (s.adaptiveExact[i] as number)) / peak,
        });
      }
    }
    const thinned = thinRows(rows, 200).rows;
    return {
      columns: [
        numColumn("x", "x", f.sig, 4),
        numColumn("adaptive", t("experiments.t41.errAxis"), f.sig, 3),
      ],
      rows: thinned,
      getKey: (_, i) => i,
    };
  }, [prof.data, f, t]);

  return (
    <>
      <StatGrid items={stats} />
      {table && <ExperimentTableCard table={table} />}
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartSlot
          query={prof}
          option={profilesOption}
          table={profilesTable}
          title={t("experiments.t41.profiles.title")}
          subtitle={t("experiments.t41.profiles.sub")}
          testId="exp-chart-profiles"
          height={320}
          actions={<ViewSwitch value={view} onChange={setView} />}
          footer={t("experiments.browserNote")}
        />
        <ChartSlot
          query={prof}
          option={errorOption}
          table={errorTable}
          title={t("experiments.t41.error.title")}
          subtitle={`${t("experiments.t41.error.sub")} · ${t("chart.logScale")}`}
          testId="exp-chart-error"
          height={320}
          footer={t("experiments.t41.error.note")}
        />
      </div>
    </>
  );
}

// ───────────────────────────── t4.2 ─────────────────────────────

export function T42Section({ data }: { data: Payload }) {
  const { t, fmt } = useI18n();
  const f = useFormatters();
  const theme = useChartTheme();
  const method = useMethodName();
  const prof = useProfiles("p1");
  const [view, setView] = useState<View>("zoom");
  const main = tableOf(data, "t4.2");
  const cost = tableOf(data, "t4.2-cost");
  const costRows = rowsOf(data, "t4.2-cost");
  const uni = costRows[0];
  const ada = costRows[1];
  const stepRatio = uni && ada ? numAt(uni, "nodeSteps") / numAt(ada, "nodeSteps") : Number.NaN;
  const saving = summaryNum(data, "nodesSavingPercent");
  const stats: StatItem[] = [
    {
      key: "uni",
      label: t("experiments.t42.nodesUniform"),
      value: fmt.int(summaryNum(data, "nodesUniform")),
    },
    {
      key: "ada",
      label: t("experiments.t42.nodesAdaptive"),
      value: f.sig(summaryNum(data, "nodesAdaptiveMean"), 4),
    },
    {
      key: "save",
      label: t("experiments.t42.saving"),
      value: saving === undefined ? f.dash : `${f.sig(saving, 3)} %`,
      hint: t("experiments.refHint", {
        v: `${f.sig(summaryNum(data, "reportedInThesisNodesSavingPercent"), 3)} %`,
      }),
    },
    {
      key: "ratio",
      label: t("experiments.t42.stepRatio"),
      value: Number.isFinite(stepRatio) ? `${f.sig(stepRatio, 3)}×` : f.dash,
      hint: t("experiments.t42.stepRatioHint"),
    },
  ];

  const refOption = useMemo(
    () =>
      prof.data
        ? p1ReferenceOption({ theme, fmt }, prof.data, {
            t: 0.05,
            zoom: view === "zoom",
            x: t("experiments.axis.x"),
            u: t("experiments.axis.u"),
            uniform: t("experiments.legend.uniformFine"),
            adaptive: t("experiments.legend.adaptive"),
          })
        : null,
    [prof.data, theme, fmt, t, view],
  );
  const nodesOption = useMemo(
    () =>
      prof.data
        ? nodeCountOption(
            { theme, fmt },
            {
              adaptive: prof.data.nodeHistory,
              uniformNodes: prof.data.uniformNodes || null,
              x: t("experiments.axis.t"),
              y: t("experiments.axis.nodes"),
              adaptiveName: t("experiments.legend.adaptive"),
              uniformName: t("experiments.legend.uniformFine"),
            },
          )
        : null,
    [prof.data, theme, fmt, t],
  );
  const refTable = useMemo<ChartTable<Row>>(() => {
    const s = prof.data?.snapshots.find((q) => Math.abs(q.t - 0.05) < 1e-12);
    const rows: Row[] = s
      ? s.adaptive.x.map((x, i) => ({ x, adaptive: s.adaptive.y[i], analytic: s.adaptiveExact[i] }))
      : [];
    return {
      columns: [
        numColumn("x", "x", f.sig, 4),
        numColumn("adaptive", t("experiments.legend.adaptive"), f.sig, 5),
        numColumn("analytic", t("experiments.legend.analyticShort"), f.sig, 5),
      ],
      rows,
      getKey: (_, i) => i,
    };
  }, [prof.data, f, t]);
  const nodesTable = useMemo<ChartTable<Row>>(() => {
    const h = prof.data?.nodeHistory;
    const rows: Row[] = h ? h.x.map((x, i) => ({ t: x, nodes: h.y[i] })) : [];
    return {
      columns: [
        numColumn("t", "t", f.sig, 3),
        numColumn("nodes", t("experiments.axis.nodes"), f.sig, 4),
      ],
      rows: thinRows(rows, 200).rows,
      getKey: (_, i) => i,
    };
  }, [prof.data, f, t]);

  return (
    <>
      <StatGrid items={stats} />
      {main && <ExperimentTableCard table={main} />}
      {cost && (
        <ExperimentTableCard
          table={cost}
          tweaks={{
            method: { cell: (r) => method(r.method) },
            nodes: { cell: intCell(fmt.int, "nodes") },
            steps: { cell: intCell(fmt.int, "steps") },
            nodeSteps: { cell: intCell(fmt.int, "nodeSteps") },
            timeMs: { cell: (r) => f.ms(r.timeMs), header: t("experiments.col.timeServer") },
          }}
          footer={<TimingNote timing={data.timing} />}
        />
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartSlot
          query={prof}
          option={refOption}
          table={refTable}
          title={t("experiments.t42.profiles.title")}
          subtitle={t("experiments.t42.profiles.sub")}
          testId="exp-chart-profiles"
          height={320}
          actions={<ViewSwitch value={view} onChange={setView} />}
          footer={t("experiments.browserNote")}
        />
        <ChartSlot
          query={prof}
          option={nodesOption}
          table={nodesTable}
          title={t("experiments.t42.nodes.title")}
          subtitle={t("experiments.t42.nodes.sub")}
          testId="exp-chart-nodes"
          height={320}
          footer={t("experiments.browserNote")}
        />
      </div>
    </>
  );
}

// ───────────────────────────── t4.6 ─────────────────────────────

export function T46Section({ data }: { data: Payload }) {
  const { t, fmt } = useI18n();
  const f = useFormatters();
  const theme = useChartTheme();
  const method = useMethodName();
  const prof = useProfiles("p2");
  const main = tableOf(data, "t4.6");
  const rows = rowsOf(data, "t4.6");
  const fine = rows.find((r) => r.variant === "uniform-fine");
  const coarse = rows.find((r) => r.variant === "uniform-coarse");
  const ada = rows.find((r) => r.variant === "adaptive");

  /** η with node-steps as the cost measure (hardware-independent). */
  const etaWork = (base: Row | undefined) =>
    base && ada
      ? (numAt(base, "maxError") / numAt(ada, "maxError")) *
        (numAt(base, "nodeSteps") / numAt(ada, "nodeSteps"))
      : Number.NaN;
  const ratio = (base: Row | undefined, key: string) =>
    base && ada ? numAt(ada, key) / numAt(base, key) : Number.NaN;
  const x = (v: number) => (Number.isFinite(v) ? f.sig(v, 3) : f.dash);

  const stats: StatItem[] = [
    {
      key: "nodes",
      label: t("experiments.t46.nodes"),
      value: ada ? String(ada.nodes) : f.dash,
      hint: t("experiments.t46.nodesHint", { fine: fmt.int(summaryNum(data, "fineNodes")) }),
    },
    {
      key: "errFine",
      label: t("experiments.t46.errVsFine"),
      value: `${x(ratio(fine, "maxError"))}×`,
      hint: t("experiments.t46.errHint"),
    },
    {
      key: "errCoarse",
      label: t("experiments.t46.errVsCoarse"),
      value: `${x(ratio(coarse, "maxError"))}×`,
    },
    {
      key: "etaFine",
      label: t("experiments.t46.etaFine"),
      value: x(etaWork(fine)),
      hint: t("experiments.t46.etaHint"),
    },
    {
      key: "etaCoarse",
      label: t("experiments.t46.etaCoarse"),
      value: x(etaWork(coarse)),
    },
  ];

  const profilesOption = useMemo(
    () =>
      prof.data
        ? p2ProfilesOption({ theme, fmt }, prof.data, {
            x: t("experiments.axis.x"),
            u: t("experiments.axis.u"),
            exact: t("experiments.legend.exact"),
            fine: t("experiments.legend.uniformFine"),
            coarse: t("experiments.legend.uniformCoarse"),
            adaptive: t("experiments.legend.adaptiveNodesShort"),
          })
        : null,
    [prof.data, theme, fmt, t],
  );
  const spacingOption = useMemo(
    () =>
      prof.data
        ? p2SpacingOption(
            { theme, fmt },
            prof.data,
            {
              x: t("experiments.axis.x"),
              y: t("experiments.axis.dx"),
              adaptive: t("experiments.legend.adaptive"),
              fine: t("experiments.legend.uniformFine"),
              coarse: t("experiments.legend.uniformCoarse"),
            },
            0.01,
            0.05,
          )
        : null,
    [prof.data, theme, fmt, t],
  );
  const workOption = useMemo(
    () =>
      errorWorkOption(
        { theme, fmt },
        rows.map((r) => ({
          name: method(r.method),
          work: numAt(r, "nodeSteps"),
          error: numAt(r, "maxError"),
        })),
        { x: t("experiments.axis.nodeSteps"), y: t("experiments.axis.maxError") },
      ),
    [rows, theme, fmt, t, method],
  );

  const profilesTable = useMemo<ChartTable<Row>>(() => {
    const p = prof.data;
    const out: Row[] = p
      ? gridOf(0, 1, 20).map((g) => ({
          x: g,
          exact: interp(p.exact, g),
          fine: interp(p.fine, g),
          coarse: interp(p.coarse, g),
          adaptive: interp(p.adaptive, g),
        }))
      : [];
    return {
      columns: [
        numColumn("x", "x", f.sig, 3),
        numColumn("exact", t("experiments.legend.exact"), f.sig, 5),
        numColumn("fine", t("experiments.legend.uniformFine"), f.sig, 5),
        numColumn("coarse", t("experiments.legend.uniformCoarse"), f.sig, 5),
        numColumn("adaptive", t("experiments.legend.adaptive"), f.sig, 5),
      ],
      rows: out,
      getKey: (_, i) => i,
    };
  }, [prof.data, f, t]);
  const spacingTable = useMemo<ChartTable<Row>>(() => {
    const a = prof.data?.adaptive;
    const out: Row[] = [];
    if (a) {
      for (let i = 0; i + 1 < a.x.length; i++) {
        const x0 = a.x[i] as number;
        const x1 = a.x[i + 1] as number;
        out.push({ x: (x0 + x1) / 2, dx: x1 - x0 });
      }
    }
    return {
      columns: [numColumn("x", "x", f.sig, 4), numColumn("dx", t("experiments.axis.dx"), f.sig, 4)],
      rows: out,
      getKey: (_, i) => i,
    };
  }, [prof.data, f, t]);
  const workTable = useMemo<ChartTable<Row>>(
    () => ({
      columns: [
        { key: "m", header: t("common.method"), cell: (r) => method(r.method) },
        numColumn("nodeSteps", t("experiments.axis.nodeSteps"), (v) =>
          isNum(v) ? fmt.int(v) : f.dash,
        ),
        numColumn("maxError", t("experiments.axis.maxError"), f.sig, 4),
      ],
      rows,
      getKey: (_, i) => i,
    }),
    [rows, f, fmt, t, method],
  );

  return (
    <>
      <StatGrid items={stats} />
      {main && (
        <ExperimentTableCard
          table={main}
          tweaks={{
            method: { cell: (r) => method(r.method) },
            nodes: { cell: (r) => String(r.nodes ?? f.dash) },
            nodesMean: { digits: 4 },
            dxMin: { digits: 3 },
            dxMax: { digits: 3 },
            nodeSteps: { cell: intCell(fmt.int, "nodeSteps") },
            timeMs: { cell: (r) => f.ms(r.timeMs), header: t("experiments.col.timeServer") },
            maxError: { digits: 4 },
            maxNodalError: { digits: 4 },
            maxDifferenceVsFine: { digits: 3 },
          }}
          footer={<TimingNote timing={data.timing} />}
        />
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartSlot
          query={prof}
          option={profilesOption}
          table={profilesTable}
          title={t("experiments.t46.profiles.title")}
          subtitle={t("experiments.t46.profiles.sub")}
          testId="exp-chart-profiles"
          height={320}
          footer={`${t("experiments.browserNote")} ${t("experiments.tableDownsampled", { n: 21 })}`}
        />
        <ChartSlot
          query={prof}
          option={spacingOption}
          table={spacingTable}
          title={t("experiments.t46.spacing.title")}
          subtitle={`${t("experiments.t46.spacing.sub")} · ${t("chart.logScale")}`}
          testId="exp-chart-mesh"
          height={320}
          footer={t("experiments.browserNote")}
        />
        <ChartCard
          title={t("experiments.t46.work.title")}
          subtitle={`${t("experiments.t46.work.sub")} · ${t("chart.logScale")}`}
          option={workOption}
          table={workTable}
          testId="exp-chart-work"
          height={300}
          className="lg:col-span-2"
        />
      </div>
    </>
  );
}
