/**
 * Computes one experiment (chapter 4 tables, or the virtual-cluster scaling study) inside a
 * `SubtaskRunner` invocation. `/api/experiments/:id` calls it over the `SUBTASKS` binding so that the
 * caller can time the whole experiment by the awaited round trip (a Worker's clock does not advance
 * during CPU work, see `edge-rpc.ts`).
 *
 * Per-run times inside the tables cannot be measured in a Worker either: they use the calibrated
 * work model (`timing: "work-model"`, node-steps × `WORK_MS`), which is deterministic — the result
 * is a pure function of the code version, as its cache key assumes.
 */
import {
  type ExperimentId,
  type ExperimentResult,
  type Localized,
  runExperiment,
  SCENARIO_KINDS,
  scalingStudy,
  THESIS_TABLE_4_5,
} from "@ams/core";

export const SCALING_TITLE: Localized = {
  uk: "Масштабування, таблиця 4.5 (віртуальний кластер)",
  en: "Scaling, table 4.5 (virtual cluster)",
};

export interface ExperimentRequest {
  id: ExperimentId | "scaling";
  repeat: number;
  full: boolean;
}

/** The virtual-cluster scaling study shaped like an experiment (all numbers simulated). */
function scalingExperiment(repeat: number): ExperimentResult {
  const procs = [1, 2, 4, 8, 16, 32];
  const col = (
    key: string,
    uk: string,
    en: string,
    source: "computed" | "thesis" = "computed",
  ) => ({
    key,
    label: { uk, en },
    source,
  });
  const tables = SCENARIO_KINDS.map((kind) => {
    const study = scalingStudy(kind, procs);
    const ref = THESIS_TABLE_4_5.rows[kind];
    return {
      id: `scaling-${kind}`,
      title: { uk: `Сценарій: ${study.label}`, en: `Scenario: ${study.label}` },
      columns: [
        col("mode", "Режим", "Mode"),
        col("p", "p", "p"),
        col("time", "T(p), змодельовано", "T(p), simulated"),
        col("speedup", "Прискорення", "Speedup"),
        col("efficiency", "Ефективність", "Efficiency"),
        col("loadBalance", "Збалансованість навантаження", "Load balance"),
        col("commImbalance", "Комунікаційний дисбаланс", "Comm. imbalance"),
        col(
          "reportedInThesis",
          "Наведено в дисертації (p = 16, довідково)",
          "Reported in thesis (p = 16, reference only)",
          "thesis",
        ),
      ],
      rows: study.rows.map((r) => ({
        mode: r.mode,
        p: r.p,
        time: r.time,
        speedup: r.speedup,
        efficiency: r.efficiency,
        loadBalance: r.loadBalance,
        commImbalance: r.commImbalance,
        simulated: true,
        reportedInThesis: r.p === THESIS_TABLE_4_5.p ? ref[r.mode] : null,
      })),
    };
  });
  return {
    experiment: "scaling" as unknown as ExperimentResult["experiment"],
    title: SCALING_TITLE,
    thesisRef: "Table 4.5, fig. 4.11",
    tables,
    summary: { simulated: true, processors: procs, repeat, timing: "simulated" },
    extras: {},
    notes: [
      "All numbers come from the virtual-cluster discrete-event simulation (simulated seconds), never from real parallel runs.",
    ],
    // Simulated seconds are modelled; the compute time of the study itself is timed by the caller.
    timing: "simulated",
    wallTimeMs: 0,
    wallTimeSource: "unmeasured",
  };
}

export async function runExperimentRequest(req: ExperimentRequest): Promise<ExperimentResult> {
  if (req.id === "scaling") return scalingExperiment(req.repeat);
  return runExperiment(
    req.id,
    {},
    { summary: !req.full, repeat: req.repeat, timing: "work-model" },
  );
}
