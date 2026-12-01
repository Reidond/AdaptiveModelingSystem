/**
 * Fan-out jobs of the TrainingWorkflow: independent CPU-bound batches (solver-run data batches,
 * PPO rollouts) that a Workflow step hands to *separate Worker invocations* (an internal admin-only
 * endpoint called through the Worker's own entrypoint), so they use separate CPU budgets and can run
 * on different isolates concurrently. Each job reads/writes R2 and returns only a key + a summary.
 */
import {
  collectRollouts,
  datasetToJson,
  defaultPpoConfig,
  deserializePpo,
  generateCostBatch,
  generatePredictorBatch,
  rolloutBatchToJson,
  type TrainProfile,
} from "@ams/core";
import { getJson, putJson } from "./store.ts";

export type TrainingJob =
  | { type: "predictor-data"; key: string; seed: number; batch: number; perBatch: number }
  | { type: "cost-data"; key: string; seed: number; batch: number; perBatch: number }
  | {
      type: "ppo-rollout";
      key: string;
      statePath: string;
      profile: TrainProfile;
      seed: number;
      taskSeeds: number[];
    };

export interface JobResult {
  key: string;
  /** Samples produced. */
  n: number;
  /** `self`: ran in its own Worker invocation; `inline`: in the Workflow's invocation (fallback). */
  via: "self" | "inline";
}

export async function runTrainingJob(env: Env, job: TrainingJob): Promise<JobResult> {
  switch (job.type) {
    case "predictor-data": {
      const d = await generatePredictorBatch(job.seed, job.batch, job.perBatch);
      await putJson(env, job.key, datasetToJson(d));
      return { key: job.key, n: d.n, via: "inline" };
    }
    case "cost-data": {
      const d = await generateCostBatch(job.seed, job.batch, job.perBatch);
      await putJson(env, job.key, datasetToJson(d));
      return { key: job.key, n: d.n, via: "inline" };
    }
    case "ppo-rollout": {
      const cfg = defaultPpoConfig(job.profile, job.seed);
      const state = deserializePpo(await getJson(env, job.statePath));
      const batch = collectRollouts(cfg, state, job.taskSeeds);
      await putJson(env, job.key, rolloutBatchToJson(batch));
      return { key: job.key, n: batch.m, via: "inline" };
    }
  }
}

/** Constant-time-ish token check shared with the public models routes is not needed here: the
 *  internal route reuses the admin check. */
export const JOB_PATH = "/api/internal/training/job";
