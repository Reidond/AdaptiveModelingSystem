/**
 * Experiment-shaped views of ML artefacts (same table shape as `ams experiment`): the depth sweep
 * of the ML Predictor (thesis fig. 4.5 — error and cost versus the number of hidden layers).
 * Numbers come from a stored depth-sweep report produced by the trainer (`ams train depth-sweep`
 * or the TrainingWorkflow); the thesis' qualitative claim is shown only as a labelled reference.
 */
import type { DepthSweepReport } from "./pipeline.ts";

export function depthSweepExperiment(
  report: DepthSweepReport | null,
  origin: { source: string; path?: string; warning?: string },
): Record<string, unknown> {
  const col = (
    key: string,
    uk: string,
    en: string,
    source: "computed" | "thesis" = "computed",
    unit?: string,
  ) => (unit ? { key, label: { uk, en }, source, unit } : { key, label: { uk, en }, source });
  const rows = (report?.rows ?? []).map((r) => ({
    hiddenLayers: r.hiddenLayers,
    width: r.width,
    params: r.params,
    epochs: r.epochs,
    testLoss: r.testLoss,
    rmseTimeLog10: r.testRmse.timeMs ?? null,
    rmseErrorLog10: r.testRmse.error ?? null,
    rmseNodesLog10: r.testRmse.nodes ?? null,
    relErrTimePercent: r.testRelErrPercent.timeMs ?? null,
    relErrNodesPercent: r.testRelErrPercent.nodes ?? null,
    r2Error: r.testR2.error ?? null,
    forwardMacs: r.forwardMacs,
    trainMacs: r.trainMacs,
    trainMs: r.trainMs,
    best: r.hiddenLayers === report?.bestDepth,
    reportedInThesis: {
      note: "5–6 hidden layers give the best accuracy/cost trade-off (SPEC §5.1)",
    },
  }));
  return {
    experiment: "depth-sweep",
    title: {
      uk: "Рис. 4.5 — похибка ML-предиктора залежно від глибини MLP",
      en: "Fig. 4.5 — ML Predictor error versus MLP depth",
    },
    thesisRef: "4.2, fig. 4.5",
    origin,
    tables: [
      {
        id: "depth-sweep",
        title: { uk: "Глибина MLP: 1–10 прихованих шарів", en: "MLP depth, 1–10 hidden layers" },
        columns: [
          col("hiddenLayers", "Прихованих шарів", "Hidden layers"),
          col("params", "Параметрів", "Parameters"),
          col("epochs", "Епох", "Epochs"),
          col(
            "testLoss",
            "Функція втрат на тестовій вибірці (нормована)",
            "Test loss (normalised)",
          ),
          col("rmseTimeLog10", "RMSE log₁₀ часу", "RMSE log₁₀ time"),
          col("rmseErrorLog10", "RMSE log₁₀ похибки", "RMSE log₁₀ error"),
          col("rmseNodesLog10", "RMSE log₁₀ вузлів", "RMSE log₁₀ nodes"),
          col(
            "relErrTimePercent",
            "Середня відносна похибка часу, %",
            "Mean rel. error of time, %",
            "computed",
            "%",
          ),
          col("forwardMacs", "MAC на прогноз", "MACs per forecast"),
          col("trainMacs", "MAC навчання", "Training MACs"),
          col("trainMs", "Час навчання, мс", "Training time, ms", "computed", "ms"),
          col(
            "reportedInThesis",
            "Наведено в дисертації (довідково)",
            "Reported in thesis (reference only)",
            "thesis",
          ),
        ],
        rows,
      },
    ],
    summary: report
      ? {
          bestDepth: report.bestDepth,
          samples: report.samples,
          width: report.width,
          profile: report.profile,
          seed: report.seed,
        }
      : { bestDepth: null },
    notes: report
      ? report.notes
      : [
          "No depth-sweep report available (pass --model <report.json> or train one with `ams train depth-sweep`).",
        ],
  };
}
