import { useCallback, useMemo } from "react";
import { ChartCard, type ChartTable } from "../../charts/ChartCard.tsx";
import {
  opticsBudgetOption,
  opticsFieldOption,
  opticsIndexOption,
  opticsSpacingOption,
  opticsSpectrumOption,
} from "../../charts/experiments-optics.ts";
import { useChartTheme } from "../../charts/theme.ts";
import { useI18n } from "../../i18n/index.tsx";
import { Card } from "../../ui/Page.tsx";
import {
  ChartSlot,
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
  tableOf,
  thinRows,
  useFormatters,
} from "./common.tsx";
import { useProfiles } from "./useProfiles.ts";

interface Spectrum {
  lambda: number[];
  T: number[];
  R: number[];
}

interface Recommendations {
  optimize_layers?: {
    layer_index: number;
    recommendation?: string;
    reason?: string;
    current_thickness_nm: number;
    computed_thickness_nm?: number;
    deviation_percent?: number;
    target_wavelength_nm?: number;
    recommended_thickness_range_nm?: [number, number];
    notes: string;
    notes_en: string;
  }[];
  add_intermediate_layer?: {
    between_layers: [number, number];
    recommended_refractive_index: number;
    recommended_thickness_nm: number;
    interface_reflectance: number;
    notes: string;
    notes_en: string;
  } | null;
  broadband_optimization?: {
    target_range_nm: [number, number];
    reference_wavelength_nm: number;
    mean_transmission: number;
    transmission_ripple: number;
    notes: string;
    notes_en: string;
  } | null;
}

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;

export function OpticsSection({ data }: { data: Payload }) {
  const { t, fmt, lang } = useI18n();
  const f = useFormatters();
  const theme = useChartTheme();
  const prof = useProfiles("p5");

  const spectrum = asRecord(data.extras.uniformSpectrum) as unknown as Spectrum | undefined;
  const adaptive = asRecord(data.extras.adaptiveSpectrum) as unknown as
    | { lambda: number[]; T: number[] }
    | undefined;
  const rec = asRecord(data.extras.recommendations) as Recommendations | undefined;
  const spectrumTable = tableOf(data, "optics-spectrum");
  const fieldTable = tableOf(data, "optics-field");
  const samplingTable = tableOf(data, "optics-sampling");
  const layerRows = rowsOf(data, "optics-field");
  const samplingRows = rowsOf(data, "optics-sampling");

  const stats: StatItem[] = [
    {
      key: "samples",
      label: t("experiments.optics.samples"),
      value: `${fmt.int(summaryNum(data, "samplesUniform"))} / ${fmt.int(summaryNum(data, "samplesAdaptive"))}`,
      hint: t("experiments.optics.samplesHint"),
    },
    {
      key: "meanT",
      label: t("experiments.optics.meanT"),
      value: f.sig(summaryNum(data, "meanT"), 4),
    },
    {
      key: "range",
      label: t("experiments.optics.rangeT"),
      value: `${f.sig(summaryNum(data, "Tmin"), 3)}–${f.sig(summaryNum(data, "Tmax"), 3)}`,
      hint: t("experiments.optics.rangeHint", { l: fmt.int(summaryNum(data, "lambdaTmax")) }),
    },
    {
      key: "energy",
      label: t("experiments.optics.energy"),
      value: f.sci(summaryNum(data, "maxEnergyDeviation"), 1),
      hint: t("experiments.optics.energyHint"),
    },
    {
      key: "layer",
      label: t("experiments.optics.strongest"),
      value: t("experiments.optics.strongestValue", {
        layer: fmt.int(summaryNum(data, "strongestFieldLayer")),
        l: fmt.int(summaryNum(data, "strongestFieldLambdaNm")),
      }),
      hint: t("experiments.optics.strongestHint", {
        n: f.sig(summaryNum(data, "strongestFieldLayerN"), 3),
        ref: t("experiments.refHint", { v: t("experiments.optics.thesisLayer") }),
      }),
    },
  ];

  const spectrumOption = useMemo(
    () =>
      spectrum
        ? opticsSpectrumOption({ theme, fmt }, spectrum, adaptive ?? null, {
            x: t("experiments.axis.lambda"),
            T: "T(λ)",
            R: "R(λ)",
            adaptive: t("experiments.legend.adaptiveSamples"),
          })
        : null,
    [spectrum, adaptive, theme, fmt, t],
  );
  const indexOption = useMemo(
    () =>
      opticsIndexOption(
        { theme, fmt },
        layerRows.map((r) => ({ n: numAt(r, "n"), d: numAt(r, "thicknessNm") })),
        { x: t("experiments.axis.z"), y: t("experiments.axis.n") },
      ),
    [layerRows, theme, fmt, t],
  );
  const fieldOption = useMemo(
    () =>
      prof.data
        ? opticsFieldOption({ theme, fmt }, prof.data, {
            x: t("experiments.axis.z"),
            y: t("experiments.axis.lambda"),
            value: "|E|",
          })
        : null,
    [prof.data, theme, fmt, t],
  );
  const uniformSpacing =
    spectrum && spectrum.lambda.length > 1
      ? ((spectrum.lambda[spectrum.lambda.length - 1] as number) - (spectrum.lambda[0] as number)) /
        (spectrum.lambda.length - 1)
      : null;
  const spacingOption = useMemo(
    () =>
      adaptive
        ? opticsSpacingOption({ theme, fmt }, adaptive.lambda, uniformSpacing, {
            x: t("experiments.axis.lambda"),
            y: t("experiments.axis.dlambda"),
            adaptive: t("experiments.legend.adaptive"),
            uniform: t("experiments.legend.uniform"),
          })
        : null,
    [adaptive, uniformSpacing, theme, fmt, t],
  );
  const stackName = useCallback(
    (i: number) =>
      i === 0 ? t("experiments.optics.stack.thesis") : t("experiments.optics.stack.bragg"),
    [t],
  );
  const budgetOption = useMemo(
    () =>
      opticsBudgetOption(
        { theme, fmt },
        samplingRows.map((r, i) => ({
          stack: stackName(i),
          uniform: isNum(r.uniformPoints) ? r.uniformPoints : null,
          adaptive: isNum(r.adaptivePoints) ? r.adaptivePoints : null,
        })),
        {
          y: t("experiments.axis.points"),
          uniform: t("experiments.legend.uniform"),
          adaptive: t("experiments.legend.adaptive"),
        },
      ),
    [samplingRows, theme, fmt, t, stackName],
  );

  const spectrumChartTable = useMemo<ChartTable<Row>>(() => {
    const rows: Row[] = spectrum
      ? spectrum.lambda.map((l, i) => ({ lambda: l, T: spectrum.T[i], R: spectrum.R[i] }))
      : [];
    return {
      columns: [
        numColumn("lambda", t("experiments.axis.lambda"), f.sig, 4),
        numColumn("T", "T", f.sig, 5),
        numColumn("R", "R", f.sig, 5),
      ],
      rows: thinRows(rows, 80).rows,
      getKey: (_, i) => i,
    };
  }, [spectrum, f, t]);
  const indexChartTable = useMemo<ChartTable<Row>>(
    () => ({
      columns: [
        numColumn("layer", t("experiments.col.layer"), f.sig, 3),
        numColumn("n", "n", f.sig, 3),
        numColumn("thicknessNm", t("experiments.col.thicknessNm"), f.sig, 4),
      ],
      rows: layerRows,
      getKey: (_, i) => i,
    }),
    [layerRows, f, t],
  );
  const fieldChartTable = useMemo<ChartTable<Row>>(
    () => ({
      columns: [
        numColumn("lambda", t("experiments.axis.lambda"), f.sig, 4),
        numColumn("maxAbsE", t("experiments.col.maxE"), f.sig, 4),
        numColumn("zAtMax", t("experiments.col.zAtMax"), f.sig, 4),
      ],
      rows: (prof.data?.summary ?? []) as unknown as Row[],
      getKey: (_, i) => i,
    }),
    [prof.data, f, t],
  );
  const spacingChartTable = useMemo<ChartTable<Row>>(() => {
    const rows: Row[] = [];
    if (adaptive) {
      for (let i = 0; i + 1 < adaptive.lambda.length; i++) {
        const a = adaptive.lambda[i] as number;
        const b = adaptive.lambda[i + 1] as number;
        rows.push({ lambda: (a + b) / 2, d: b - a });
      }
    }
    return {
      columns: [
        numColumn("lambda", t("experiments.axis.lambda"), f.sig, 4),
        numColumn("d", t("experiments.axis.dlambda"), f.sig, 3),
      ],
      rows,
      getKey: (_, i) => i,
    };
  }, [adaptive, f, t]);
  const budgetChartTable = useMemo<ChartTable<Row>>(
    () => ({
      columns: [
        { key: "stack", header: t("experiments.col.stack"), cell: (r) => String(r.stack) },
        numColumn("uniformPoints", t("experiments.legend.uniform"), f.sig, 4),
        numColumn("adaptivePoints", t("experiments.legend.adaptive"), f.sig, 4),
      ],
      rows: samplingRows.map((r, i) => ({ ...r, stack: stackName(i) })),
      getKey: (_, i) => i,
    }),
    [samplingRows, f, t, stackName],
  );

  const layerOf = (r: NonNullable<Recommendations["optimize_layers"]>[number]) =>
    t("experiments.optics.rec.layer", { n: fmt.int(r.layer_index) });

  return (
    <>
      <StatGrid items={stats} />
      {spectrumTable && (
        <ExperimentTableCard
          table={spectrumTable}
          tweaks={{
            lambda: { digits: 3 },
            T: { digits: 5 },
            R: { digits: 5 },
            A: { cell: (r) => (isNum(r.A) && Math.abs(r.A) < 1e-9 ? "0" : f.sig(r.A, 3)) },
          }}
          footer={t("experiments.optics.spectrumNote")}
        />
      )}
      {fieldTable && <ExperimentTableCard table={fieldTable} tweaks={{ layer: { digits: 2 } }} />}
      {samplingTable && (
        <ExperimentTableCard
          table={samplingTable}
          tweaks={{
            stack: { cell: (r) => stackName(samplingRows.indexOf(r)) },
            peakToleranceNm: { digits: 2 },
            truthPeaks: { cell: (r) => fmt.int(numAt(r, "truthPeaks")) },
            uniformPoints: {
              cell: (r) => (isNum(r.uniformPoints) ? fmt.int(r.uniformPoints) : f.dash),
            },
            adaptivePoints: {
              cell: (r) => (isNum(r.adaptivePoints) ? fmt.int(r.adaptivePoints) : f.dash),
            },
            uniformPeakErrorNm: { digits: 3 },
            adaptivePeakErrorNm: { digits: 3 },
            savingFactor: {
              cell: (r) => (isNum(r.savingFactor) ? `${f.sig(r.savingFactor, 3)}×` : f.dash),
            },
            uniformMeanDeviationPercent: { digits: 3 },
            adaptiveMeanDeviationPercent: { digits: 3 },
          }}
          footer={t("experiments.optics.samplingNote")}
        />
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard
          title={t("experiments.optics.spectrum.title")}
          subtitle={t("experiments.optics.spectrum.sub")}
          option={spectrumOption}
          table={spectrumChartTable}
          testId="exp-chart-spectrum"
          height={320}
          footer={t("experiments.tableDownsampled", { n: 80 })}
        />
        <ChartCard
          title={t("experiments.optics.index.title")}
          subtitle={t("experiments.optics.index.sub")}
          option={indexOption}
          table={indexChartTable}
          testId="exp-chart-index"
          height={320}
        />
        <ChartSlot
          query={prof}
          option={fieldOption}
          table={fieldChartTable}
          title={t("experiments.optics.field.title")}
          subtitle={t("experiments.optics.field.sub")}
          testId="exp-chart-field"
          renderer="canvas"
          height={340}
          className="lg:col-span-2"
          footer={t("experiments.optics.field.note", {
            stride: fmt.int(prof.data?.stride ?? 1),
            samples: fmt.int(prof.data?.samples ?? 0),
          })}
        />
        <ChartCard
          title={t("experiments.optics.spacing.title")}
          subtitle={`${t("experiments.optics.spacing.sub")} · ${t("chart.logScale")}`}
          option={spacingOption}
          table={spacingChartTable}
          testId="exp-chart-spacing"
          height={320}
        />
        <ChartCard
          title={t("experiments.optics.budget.title")}
          subtitle={t("experiments.optics.budget.sub")}
          option={budgetOption}
          table={budgetChartTable}
          testId="exp-chart-budget"
          height={320}
        />
      </div>

      <Card
        title={t("experiments.optics.rec.title")}
        subtitle={t("experiments.optics.rec.sub")}
        testId="exp-recommendations"
      >
        {!rec ? (
          <p className="m-0 text-sm text-muted">{t("experiments.optics.rec.none")}</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-3">
            <section className="rounded-lg bg-sunken p-3">
              <h3 className="m-0 mb-2 text-sm font-semibold">
                {t("experiments.optics.rec.layers")}
              </h3>
              <ul className="m-0 list-none space-y-2.5 p-0 text-sm">
                {(rec.optimize_layers ?? []).map((r) => (
                  <li key={`${r.layer_index}-${r.recommendation ?? r.reason ?? ""}`}>
                    <div className="font-medium">{layerOf(r)}</div>
                    <div className="text-muted">{lang === "uk" ? r.notes : r.notes_en}</div>
                    <div className="tnum text-xs text-muted">
                      {r.recommended_thickness_range_nm
                        ? t("experiments.optics.rec.range", {
                            now: f.sig(r.current_thickness_nm, 3),
                            lo: f.sig(r.recommended_thickness_range_nm[0], 3),
                            hi: f.sig(r.recommended_thickness_range_nm[1], 3),
                          })
                        : t("experiments.optics.rec.quarter", {
                            now: f.sig(r.current_thickness_nm, 3),
                            to: f.sig(r.computed_thickness_nm, 3),
                            dev: f.sig(r.deviation_percent, 3),
                            l: fmt.int(r.target_wavelength_nm),
                          })}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
            <section className="rounded-lg bg-sunken p-3">
              <h3 className="m-0 mb-2 text-sm font-semibold">
                {t("experiments.optics.rec.intermediate")}
              </h3>
              {rec.add_intermediate_layer ? (
                <div className="text-sm">
                  <div className="font-medium">
                    {t("experiments.optics.rec.between", {
                      a: fmt.int(rec.add_intermediate_layer.between_layers[0]),
                      b: fmt.int(rec.add_intermediate_layer.between_layers[1]),
                    })}
                  </div>
                  <div className="text-muted">
                    {lang === "uk"
                      ? rec.add_intermediate_layer.notes
                      : rec.add_intermediate_layer.notes_en}
                  </div>
                  <div className="tnum text-xs text-muted">
                    {t("experiments.optics.rec.intermediateValues", {
                      n: f.sig(rec.add_intermediate_layer.recommended_refractive_index, 4),
                      d: f.sig(rec.add_intermediate_layer.recommended_thickness_nm, 3),
                      r: fmt.pct(rec.add_intermediate_layer.interface_reflectance, 2),
                    })}
                  </div>
                </div>
              ) : (
                <p className="m-0 text-sm text-muted">{t("experiments.optics.rec.none")}</p>
              )}
            </section>
            <section className="rounded-lg bg-sunken p-3">
              <h3 className="m-0 mb-2 text-sm font-semibold">
                {t("experiments.optics.rec.broadband")}
              </h3>
              {rec.broadband_optimization ? (
                <div className="text-sm">
                  <div className="text-muted">
                    {lang === "uk"
                      ? rec.broadband_optimization.notes
                      : rec.broadband_optimization.notes_en}
                  </div>
                  <div className="tnum mt-1 text-xs text-muted">
                    {t("experiments.optics.rec.broadbandValues", {
                      lo: fmt.int(rec.broadband_optimization.target_range_nm[0]),
                      hi: fmt.int(rec.broadband_optimization.target_range_nm[1]),
                      mean: f.sig(rec.broadband_optimization.mean_transmission, 4),
                      ripple: f.sig(rec.broadband_optimization.transmission_ripple, 3),
                    })}
                  </div>
                </div>
              ) : (
                <p className="m-0 text-sm text-muted">{t("experiments.optics.rec.none")}</p>
              )}
            </section>
          </div>
        )}
        <p className="mt-3 mb-0 text-xs text-muted">{t("experiments.optics.rec.note")}</p>
      </Card>
    </>
  );
}
