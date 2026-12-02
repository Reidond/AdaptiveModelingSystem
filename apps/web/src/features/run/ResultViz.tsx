import type { ModelResult, ProblemSpec } from "@ams/core";
import { useMemo } from "react";
import { ChartCard } from "../../charts/ChartCard.tsx";
import { useChartTheme } from "../../charts/theme.ts";
import { useI18n } from "../../i18n/index.tsx";
import { type Column, DataTable } from "../../ui/DataTable.tsx";
import { Card } from "../../ui/Page.tsx";
import { EmptyState, ErrorState, Skeleton } from "../../ui/States.tsx";
import { useVisualization } from "./useVisualization.ts";
import {
  type FieldLayout,
  fieldExtrema,
  fieldOption,
  seriesByName,
  type XY,
  xyOption,
  xyRows,
} from "./viz-charts.ts";

interface Row {
  id: string;
  series: string;
  x: number;
  y: number;
}

/** One XY chart with its data-table fallback. */
function XYCard({
  title,
  subtitle,
  series,
  xName,
  yName,
  testId,
  logY,
  height,
}: {
  title: string;
  subtitle?: string;
  series: XY[];
  xName: string;
  yName: string;
  testId: string;
  logY?: boolean;
  height?: number;
}) {
  const { t, fmt } = useI18n();
  const theme = useChartTheme();
  const option = useMemo(
    () =>
      series.length
        ? xyOption(theme, fmt, { series, xName, yName, ...(logY ? { logY } : {}) })
        : null,
    [theme, fmt, series, xName, yName, logY],
  );
  const rows = useMemo(() => xyRows(series), [series]);
  const cols: Column<Row>[] = [
    { key: "series", header: t("run.viz.series"), cell: (r) => r.series },
    { key: "x", header: xName, align: "right", cell: (r) => fmt.sig(r.x, 5) },
    { key: "y", header: yName, align: "right", cell: (r) => fmt.sig(r.y, 5) },
  ];
  return (
    <ChartCard
      title={title}
      subtitle={subtitle}
      option={option}
      height={height ?? 300}
      testId={testId}
      table={{ columns: cols, rows, getKey: (r) => r.id, maxRows: 200 }}
    />
  );
}

function ScalarsCard({ result, title }: { result: ModelResult | undefined; title: string }) {
  const { t, fmt } = useI18n();
  if (!result) return null;
  const rows = Object.entries(result.scalars).map(([name, value]) => ({ name, value }));
  return (
    <Card title={title} subtitle={t("run.viz.scalars.sub")} testId="viz-scalars">
      <DataTable
        caption={title}
        columns={[
          {
            key: "name",
            header: t("run.viz.scalar"),
            cell: (r) => <span className="font-mono">{r.name}</span>,
          },
          {
            key: "value",
            header: t("run.viz.value"),
            align: "right",
            cell: (r) => fmt.sig(r.value, 5),
          },
        ]}
        rows={rows}
        getKey={(r) => r.name}
        dense
      />
    </Card>
  );
}

const named = (s: ReturnType<typeof seriesByName>, name: string, extra: Partial<XY> = {}): XY[] =>
  s ? [{ name, x: s.x, y: s.y, ...extra }] : [];

/**
 * Result visualisations per problem (profiles vs analytic / reference, P4 amplitude + field, P5 spectra, n(z),
 * |E(z,λ)| map). The coordinator's aggregated result keeps scalars only, so the run's spec is re-solved in a Web
 * Worker with the production solvers (and says so).
 */
export function ResultViz({ spec, ready }: { spec: ProblemSpec | null; ready: boolean }) {
  const { t, fmt } = useI18n();
  const theme = useChartTheme();
  const state = useVisualization(spec, ready);

  if (!spec) return null;
  if (spec.problem === "P6") {
    return <EmptyState title={t("run.viz.noneP6")}>{t("run.viz.noneP6.body")}</EmptyState>;
  }
  if (!ready) return <EmptyState title={t("run.viz.waiting")} />;
  if (state.status === "idle" || state.status === "running") {
    return (
      <div role="status" aria-label={t("run.viz.computing")} className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-80" />
        <Skeleton className="h-80" />
      </div>
    );
  }
  if (state.status === "error") {
    return <ErrorState title={t("run.viz.error")} error={new Error(state.message)} />;
  }
  const adaptive = state.outputs.adaptive;
  const reference = state.outputs.reference;
  const uniform = state.outputs.uniform;
  const note = (
    <p className="m-0 mb-4 text-sm text-muted" data-testid="viz-note">
      {t("run.viz.note")}
    </p>
  );
  switch (spec.problem) {
    case "P1": {
      const num = (adaptive?.series ?? []).filter((s) => s.name.startsWith("numeric"));
      const ana = (adaptive?.series ?? []).filter((s) => s.name.startsWith("analytic"));
      const series: XY[] = [
        ...num.map((s, i) => ({ name: s.name, x: s.x, y: s.y, points: true, colorIndex: i })),
        ...ana.map((s, i) => ({ name: s.name, x: s.x, y: s.y, dashed: true, colorIndex: i })),
      ];
      return (
        <div className="grid gap-4" data-testid="result-viz">
          {note}
          <XYCard
            title={t("run.viz.p1")}
            subtitle={t("run.viz.p1.sub")}
            series={series}
            xName="x"
            yName="u"
            testId="viz-profile"
          />
          <XYCard
            title={t("run.viz.nodes")}
            series={named(seriesByName(adaptive, "nodes(t)"), t("run.viz.nodes"))}
            xName="t"
            yName={t("run.viz.nodesY")}
            testId="viz-nodes"
            height={220}
          />
          <ScalarsCard result={adaptive} title={t("run.viz.scalars")} />
        </div>
      );
    }
    case "P2": {
      const num = (adaptive?.series ?? []).filter((s) => s.name.startsWith("numeric"));
      const ex = (adaptive?.series ?? []).filter((s) => s.name.startsWith("exact"));
      const series: XY[] = [
        ...num.map((s, i) => ({ name: s.name, x: s.x, y: s.y, points: true, colorIndex: i })),
        ...ex.map((s, i) => ({ name: s.name, x: s.x, y: s.y, dashed: true, colorIndex: i })),
      ];
      return (
        <div className="grid gap-4" data-testid="result-viz">
          {note}
          <XYCard
            title={t("run.viz.p2")}
            subtitle={t("run.viz.p2.sub")}
            series={series}
            xName="x"
            yName="u"
            testId="viz-profile"
          />
          <XYCard
            title={t("run.viz.nodes")}
            series={named(seriesByName(adaptive, "nodes(t)"), t("run.viz.nodes"))}
            xName="t"
            yName={t("run.viz.nodesY")}
            testId="viz-nodes"
            height={220}
          />
          <ScalarsCard result={adaptive} title={t("run.viz.scalars")} />
        </div>
      );
    }
    case "P3": {
      const a = seriesByName(adaptive, "u(x,T)");
      const r = seriesByName(reference, "u(x,T)");
      return (
        <div className="grid gap-4" data-testid="result-viz">
          {note}
          <XYCard
            title={t("run.viz.p3")}
            subtitle={t("run.viz.p3.sub")}
            series={[
              ...named(r, t("run.viz.reference"), { dashed: true, colorIndex: 1 }),
              ...named(a, t("run.viz.adaptive"), { points: true, colorIndex: 0 }),
            ]}
            xName="x"
            yName="u"
            testId="viz-profile"
          />
          <div className="grid gap-4 lg:grid-cols-2">
            <XYCard
              title={t("run.viz.k")}
              series={named(seriesByName(adaptive, "k(x)"), "k(x)", { colorIndex: 2 })}
              xName="x"
              yName="k"
              testId="viz-k"
              height={240}
            />
            <XYCard
              title={t("run.viz.dx")}
              subtitle={t("run.viz.logScale")}
              series={named(seriesByName(adaptive, "dx(x) at T"), "Δx", {
                step: true,
                colorIndex: 3,
              })}
              xName="x"
              yName="Δx"
              logY
              testId="viz-dx"
              height={240}
            />
          </div>
          <XYCard
            title={t("run.viz.nodes")}
            series={named(seriesByName(adaptive, "nodes(t)"), t("run.viz.nodes"))}
            xName="t"
            yName={t("run.viz.nodesY")}
            testId="viz-nodes"
            height={220}
          />
          <ScalarsCard result={adaptive} title={t("run.viz.scalars")} />
        </div>
      );
    }
    case "P4": {
      const field = adaptive?.fields[0];
      const [nx = 0, ny = 0] = (field?.shape ?? [0, 0]) as number[];
      const lx = spec.params.Lx;
      const ly = spec.params.Ly;
      // The solver stores row j (constant y) after row j − 1: data[j * nx + i].
      const layout: FieldLayout = "y-major";
      const at = (i: number, j: number) =>
        `${fmt.sig((i / Math.max(1, nx - 1)) * lx, 3)}; ${fmt.sig((j / Math.max(1, ny - 1)) * ly, 3)}`;
      const peaks = field?.data && nx && ny ? fieldExtrema(field.data, [nx, ny], layout) : null;
      const fieldCard = field?.data && nx && ny && peaks && (
        <FieldCard
          title={t("run.viz.p4field")}
          testId="viz-field"
          maxAt={at(...peaks.max)}
          minAt={at(...peaks.min)}
          option={fieldOption(theme, fmt, {
            data: field.data,
            shape: [nx, ny],
            layout,
            xLabels: Array.from({ length: nx }, (_, i) =>
              fmt.sig((i / Math.max(1, nx - 1)) * lx, 2),
            ),
            yLabels: Array.from({ length: ny }, (_, i) =>
              fmt.sig((i / Math.max(1, ny - 1)) * ly, 2),
            ),
            xName: "x",
            yName: "y",
            valueName: "u",
          })}
          rows={field.data.length}
        />
      );
      return (
        <div className="grid gap-4" data-testid="result-viz">
          {note}
          <XYCard
            title={t("run.viz.p4")}
            subtitle={t("run.viz.p4.sub")}
            series={[
              ...named(seriesByName(adaptive, "amplitude analytic"), t("run.viz.analytic"), {
                dashed: true,
                colorIndex: 1,
              }),
              ...named(seriesByName(adaptive, "amplitude numeric"), t("run.viz.numeric"), {
                points: true,
                colorIndex: 0,
              }),
            ]}
            xName="t"
            yName={t("run.viz.amplitude")}
            testId="viz-amplitude"
          />
          {fieldCard || null}
          <ScalarsCard result={adaptive} title={t("run.viz.scalars")} />
        </div>
      );
    }
    case "P5": {
      const mapLambda = seriesByName(adaptive, "λ of |E| map")?.y;
      const zGrid = seriesByName(adaptive, "z grid")?.y;
      const field = adaptive?.fields[0];
      const [nl, nz] = (field?.shape ?? [0, 0]) as number[];
      const spectra: XY[] = [
        ...named(seriesByName(adaptive, "T(λ)"), "T(λ)", { colorIndex: 0 }),
        ...named(seriesByName(adaptive, "R(λ)"), "R(λ)", { colorIndex: 1 }),
        ...named(seriesByName(adaptive, "A(λ)"), "A(λ)", { colorIndex: 2, dashed: true }),
      ];
      const at = (i: number, j: number) =>
        `${fmt.fixed(mapLambda?.[i] ?? Number.NaN, 0)}; ${fmt.fixed(zGrid?.[j] ?? Number.NaN, 0)}`;
      const peaks = field?.data && nl && nz ? fieldExtrema(field.data, [nl, nz]) : null;
      const fieldCard = field?.data && mapLambda && zGrid && nl && nz && peaks && (
        <FieldCard
          title={t("run.viz.p5field")}
          testId="viz-field"
          maxAt={at(...peaks.max)}
          minAt={at(...peaks.min)}
          renderer="canvas"
          option={fieldOption(theme, fmt, {
            data: field.data,
            shape: [nl, nz],
            xLabels: mapLambda.map((l) => fmt.fixed(l, 0)),
            yLabels: zGrid.map((z) => fmt.fixed(z, 0)),
            xName: "λ, nm",
            yName: "z, nm",
            valueName: "|E|",
          })}
          rows={field.data.length}
        />
      );
      return (
        <div className="grid gap-4" data-testid="result-viz">
          {note}
          <XYCard
            title={t("run.viz.p5spectra")}
            subtitle={t("run.viz.p5spectra.sub", {
              n: fmt.int(adaptive?.scalars.samples),
              u: fmt.int(uniform?.scalars.samples),
            })}
            series={spectra}
            xName="λ, nm"
            yName="T, R, A"
            testId="viz-spectra"
          />
          <XYCard
            title={t("run.viz.p5n")}
            series={named(seriesByName(adaptive, "n(z)"), "n(z)", { step: true, colorIndex: 3 })}
            xName="z, nm"
            yName="n"
            testId="viz-nz"
            height={240}
          />
          {fieldCard || null}
          <ScalarsCard result={adaptive} title={t("run.viz.scalars")} />
        </div>
      );
    }
    default:
      return null;
  }
}

/** Heatmap card whose data-table fallback is a summary (a field has thousands of cells). */
function FieldCard({
  title,
  option,
  testId,
  renderer,
  rows,
  maxAt,
  minAt,
}: {
  title: string;
  option: ReturnType<typeof fieldOption>;
  testId: string;
  renderer?: "svg" | "canvas";
  rows: number;
  /** Axis position "x; y" of the field's largest / smallest cell: a probe of the map's orientation. */
  maxAt: string;
  minAt: string;
}) {
  const { t, fmt } = useI18n();
  const stats = useMemo(() => {
    const o = option as { visualMap: { min: number; max: number } };
    return [
      { id: "cells", name: t("run.viz.cells"), value: fmt.int(rows) },
      { id: "min", name: t("run.viz.min"), value: fmt.sig(o.visualMap.min, 5) },
      { id: "max", name: t("run.viz.max"), value: fmt.sig(o.visualMap.max, 5) },
      { id: "maxAt", name: t("run.viz.maxAt"), value: maxAt },
      { id: "minAt", name: t("run.viz.minAt"), value: minAt },
    ];
  }, [option, rows, maxAt, minAt, t, fmt]);
  return (
    <ChartCard
      title={title}
      subtitle={t("run.viz.fieldNote")}
      option={option}
      height={340}
      {...(renderer ? { renderer } : {})}
      testId={testId}
      table={{
        columns: [
          { key: "name", header: t("run.viz.scalar"), cell: (r) => r.name },
          { key: "value", header: t("run.viz.value"), align: "right", cell: (r) => r.value },
        ],
        rows: stats,
        getKey: (r) => r.id,
      }}
    />
  );
}
