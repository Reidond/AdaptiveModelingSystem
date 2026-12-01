/**
 * Training pipelines (profiles `smoke` and `full`) shared by the `ams train` CLI and the
 * Cloudflare `TrainingWorkflow`: dataset generation → chunked training → evaluation → model file.
 * The Workflow calls the same building blocks step by step; the CLI runs them in one process.
 */

import type { KnowledgeRecord } from "../control.ts";
import { concatDatasets, type Dataset } from "./dataset.ts";
import {
  COST_INPUT_NAMES,
  generateCostBatch,
  generatePredictorBatch,
  knowledgeRecordsToDataset,
} from "./datasets.ts";
import { forwardMacs, paramCount } from "./mlp.ts";
import {
  createMlpTrainer,
  DEFAULT_MLP_CONFIG,
  evaluateTest,
  exportMlpModel,
  type MlpTrainConfig,
  type MlpTrainerState,
  trainMlpChunk,
} from "./mlp-trainer.ts";
import type { MlModelFile } from "./model.ts";
import { PREDICTOR_FEATURE_VERSION } from "./predictor.ts";

export type TrainProfile = "smoke" | "full";
export type TrainKind = "predictor" | "ppo" | "cost" | "depth-sweep";
export const TRAIN_KINDS: readonly TrainKind[] = ["predictor", "ppo", "cost", "depth-sweep"];
export type DataSource = "synthetic" | "kb" | "both";

export interface DatasetPlan {
  /** Number of independent generation batches and tasks (predictor) / subtasks (cost) per batch. */
  batches: number;
  perBatch: number;
}

export function predictorPlan(profile: TrainProfile): DatasetPlan {
  return profile === "smoke" ? { batches: 6, perBatch: 25 } : { batches: 100, perBatch: 40 };
}

export function costPlan(profile: TrainProfile): DatasetPlan {
  return profile === "smoke" ? { batches: 2, perBatch: 150 } : { batches: 30, perBatch: 200 };
}

export function predictorMlpConfig(profile: TrainProfile, seed: number): MlpTrainConfig {
  return profile === "smoke"
    ? {
        ...DEFAULT_MLP_CONFIG,
        seed,
        hidden: [32, 32, 32],
        batchSize: 32,
        maxEpochs: 300,
        patience: 30,
      }
    : {
        ...DEFAULT_MLP_CONFIG,
        seed,
        hidden: [64, 64, 64, 64, 64],
        batchSize: 64,
        maxEpochs: 200,
        patience: 30,
        adam: { ...DEFAULT_MLP_CONFIG.adam, lr: 2e-3, weightDecay: 1e-5 },
      };
}

export function costMlpConfig(profile: TrainProfile, seed: number): MlpTrainConfig {
  return profile === "smoke"
    ? { ...DEFAULT_MLP_CONFIG, seed, hidden: [16, 16], batchSize: 32, maxEpochs: 120, patience: 25 }
    : {
        ...DEFAULT_MLP_CONFIG,
        seed,
        hidden: [32, 32, 32],
        batchSize: 64,
        maxEpochs: 250,
        patience: 35,
      };
}

export interface DepthSweepPlan {
  depths: number[];
  width: number;
  maxEpochs: number;
  patience: number;
}

export function depthSweepPlan(profile: TrainProfile): DepthSweepPlan {
  return profile === "smoke"
    ? { depths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], width: 16, maxEpochs: 50, patience: 15 }
    : { depths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], width: 32, maxEpochs: 120, patience: 20 };
}

/** Epochs one Workflow step may run (keeps a step far below the Worker CPU limit). */
export function epochsPerChunk(
  profile: TrainProfile,
  hiddenLayers: number,
  width: number,
  n: number,
): number {
  // ≈ 3·MACs·n floating-point ops per epoch; budget ≈ 6e8 MACs per step (~10 s of JS).
  const macsPerEpoch = 3 * forwardMacs([16, ...new Array(hiddenLayers).fill(width), 3]) * n;
  return Math.max(
    1,
    Math.min(profile === "smoke" ? 200 : 60, Math.floor(6e8 / Math.max(1, macsPerEpoch))),
  );
}

// ───────────────────────────── datasets ─────────────────────────────

export async function buildPredictorDataset(
  profile: TrainProfile,
  seed: number,
  source: DataSource,
  kb: readonly KnowledgeRecord[] = [],
  opts: { trace?: boolean } = {},
): Promise<Dataset> {
  const parts: Dataset[] = [];
  if (source !== "kb") {
    const plan = predictorPlan(profile);
    for (let b = 0; b < plan.batches; b++) {
      parts.push(await generatePredictorBatch(seed, b, plan.perBatch, opts));
    }
  }
  if (source !== "synthetic") {
    const fromKb = knowledgeRecordsToDataset(kb);
    if (fromKb.n > 0) parts.push(fromKb);
  }
  if (parts.length === 0)
    throw new Error("no training samples (source=kb needs knowledge-base records)");
  return concatDatasets(parts);
}

export async function buildCostDataset(profile: TrainProfile, seed: number): Promise<Dataset> {
  const plan = costPlan(profile);
  const parts: Dataset[] = [];
  for (let b = 0; b < plan.batches; b++)
    parts.push(await generateCostBatch(seed, b, plan.perBatch));
  return concatDatasets(parts);
}

// ───────────────────────────── model builders ─────────────────────────────

/** Trains to completion in one process (CLI path); the Workflow steps use `trainMlpChunk` directly. */
export function fitMlp(cfg: MlpTrainConfig, data: Dataset, chunk = 20): MlpTrainerState {
  const state = createMlpTrainer(cfg, data);
  while (!state.done) trainMlpChunk(state, data, chunk);
  return state;
}

export function predictorModel(
  state: MlpTrainerState,
  data: Dataset,
  profile: TrainProfile,
  source: DataSource,
): MlModelFile {
  return exportMlpModel(state, data, {
    kind: "mlp-predictor",
    name: `predictor-${profile}`,
    profile,
    source,
    extra: {
      featureVersion: PREDICTOR_FEATURE_VERSION,
      targets: "sequential single-unit forecast",
    },
    notes: [
      "Targets: log10 of timeMs (work-based time model), relative L2 error and node count of real solver runs (P1–P4).",
      "Methods covered: FDM, AdaptiveFDM, FDTD; other methods use the heuristic predictor.",
    ],
  });
}

export function costModel(
  state: MlpTrainerState,
  data: Dataset,
  profile: TrainProfile,
): MlModelFile {
  return exportMlpModel(state, data, {
    kind: "scheduler-cost",
    name: `cost-${profile}`,
    profile,
    source: "synthetic",
    extra: { featureNames: [...COST_INPUT_NAMES], target: "log10(work / heuristic estimate)" },
    notes: ["estimate(subtask) = subtask.cost · 10^prediction (clamped to ±2 decades)."],
  });
}

// ───────────────────────────── depth sweep ─────────────────────────────

export interface DepthRow {
  hiddenLayers: number;
  width: number;
  params: number;
  forwardMacs: number;
  epochs: number;
  bestEpoch: number;
  stopReason: string;
  /** Test-set normalised Huber loss (the early-stopping criterion's scale). */
  testLoss: number;
  /** Per target: RMSE in log₁₀ units and mean relative error in percent. */
  testRmse: Record<string, number>;
  testRelErrPercent: Record<string, number | null>;
  testR2: Record<string, number>;
  /** Deterministic training work: epochs · n_train · 3 · MACs. */
  trainMacs: number;
  /** Measured training wall time (null where the platform clock does not advance, i.e. Workers). */
  trainMs: number | null;
}

export interface DepthSweepReport {
  kind: "depth-sweep";
  profile: TrainProfile;
  seed: number;
  samples: number;
  width: number;
  rows: DepthRow[];
  bestDepth: number;
  notes: string[];
}

export function depthConfig(
  base: MlpTrainConfig,
  plan: DepthSweepPlan,
  depth: number,
): MlpTrainConfig {
  return {
    ...base,
    hidden: new Array(depth).fill(plan.width),
    maxEpochs: plan.maxEpochs,
    patience: plan.patience,
    batchSize: 32,
  };
}

export function depthRow(state: MlpTrainerState, data: Dataset, trainMs: number | null): DepthRow {
  const test = evaluateTest(state, data);
  const sizes = [state.inputDim, ...state.config.hidden, state.outputDim];
  const nTrain = Math.floor(data.n * (1 - state.config.valFraction - state.config.testFraction));
  return {
    hiddenLayers: state.config.hidden.length,
    width: state.config.hidden[0] ?? 0,
    params: paramCount(sizes),
    forwardMacs: forwardMacs(sizes),
    epochs: state.epoch,
    bestEpoch: state.bestEpoch,
    stopReason: state.stopReason,
    testLoss: test.normalizedLoss,
    testRmse: test.rmse,
    testRelErrPercent: test.meanRelativeErrorPercent,
    testR2: test.r2,
    trainMacs: state.epoch * nTrain * 3 * forwardMacs(sizes),
    trainMs,
  };
}

export function depthSweepReport(
  profile: TrainProfile,
  seed: number,
  data: Dataset,
  plan: DepthSweepPlan,
  rows: DepthRow[],
): DepthSweepReport {
  let best = rows[0];
  for (const r of rows) if (best === undefined || r.testLoss < best.testLoss) best = r;
  return {
    kind: "depth-sweep",
    profile,
    seed,
    samples: data.n,
    width: plan.width,
    rows,
    bestDepth: best?.hiddenLayers ?? 0,
    notes: [
      "One run per depth (same dataset, split and seed); no repetition over seeds, so differences between neighbouring depths are within noise.",
      "trainMs is null where the platform clock does not advance during CPU work (Cloudflare Workers); trainMacs is the deterministic cost.",
    ],
  };
}
