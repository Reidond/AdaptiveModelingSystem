/**
 * Fan-out jobs of the TrainingWorkflow: independent CPU-bound batches (solver-run data batches,
 * PPO rollouts) that a Workflow step hands to *separate Worker invocations* (an internal admin-only
 * endpoint called through the Worker's own entrypoint), so they use separate CPU budgets and can run
 * on different isolates concurrently. Each job reads/writes R2 and returns only a key + a summary.
 */
import {
  actorSizes,
  collectDagger,
  collectRollouts,
  daggerBatchToJson,
  datasetToJson,
  deserializePpo,
  generateCostBatch,
  generatePredictorBatch,
  type HeldOutRow,
  Mlp,
  rolloutBatchToJson,
  scoreActor,
  scoreHeldOutTask,
  scoreHeuristicValidation,
  type TaskScore,
} from "@ams/core";
import { getJson, putJson } from "./store.ts";

export type TrainingJob =
  | { type: "predictor-data"; key: string; seed: number; batch: number; perBatch: number }
  | { type: "cost-data"; key: string; seed: number; batch: number; perBatch: number }
  | {
      type: "ppo-rollout";
      key: string;
      statePath: string;
      taskSeeds: number[];
    }
  | {
      /** DAgger rollouts of the student in `statePath` (round 0: the teacher alone), labelled by the oracle. */
      type: "dagger-collect";
      key: string;
      statePath: string;
      round: number;
      taskSeeds: number[];
      mix: number;
    }
  | {
      /** Held-out scores of tasks `indices`: the state's current actor, its best checkpoint, or the heuristic. */
      type: "ppo-eval";
      statePath: string;
      what: "actor" | "best" | "heuristic";
      split: "validation" | "test" | "confirm";
      indices: number[];
      margin: number;
    };

export interface JobResult {
  key: string;
  /** Samples produced. */
  n: number;
  /** `self`: ran in its own Worker invocation; `inline`: in the Workflow's invocation (fallback). */
  via: "self" | "inline";
  /** Small payload returned to the Workflow (evaluation scores); large data goes to R2 under `key`. */
  data?: PpoEvalData;
}

/** Result payload of a `ppo-eval` job: one entry per requested index. */
export type PpoEvalData = Array<{ index: number; validation?: TaskScore; held?: HeldOutRow }>;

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
      // The configuration travels with the trainer state, so the job runs exactly what the state describes.
      const state = deserializePpo(await getJson(env, job.statePath));
      const batch = collectRollouts(state.config, state, job.taskSeeds);
      await putJson(env, job.key, rolloutBatchToJson(batch));
      return { key: job.key, n: batch.m, via: "inline" };
    }
    case "dagger-collect": {
      const state = deserializePpo(await getJson(env, job.statePath));
      const cfg = state.config;
      const student =
        job.round === 0
          ? null
          : new Mlp({ sizes: actorSizes(cfg), activation: "tanh" }, state.actor);
      const batch = collectDagger(
        cfg.env,
        cfg.teacher,
        cfg.profiles,
        student,
        job.mix,
        job.taskSeeds,
      );
      await putJson(env, job.key, daggerBatchToJson(batch));
      return { key: job.key, n: batch.m, via: "inline" };
    }
    case "ppo-eval": {
      const state = deserializePpo(await getJson(env, job.statePath));
      const cfg = state.config;
      const actor = job.what === "best" ? (state.best?.actor ?? state.actor) : state.actor;
      const data: PpoEvalData = job.indices.map((index) => {
        if (job.split !== "validation") {
          return {
            index,
            held: scoreHeldOutTask(cfg, actor, job.margin, index, undefined, job.split),
          };
        }
        const score =
          job.what === "heuristic"
            ? scoreHeuristicValidation(cfg, [index])[0]
            : scoreActor(cfg, actor, job.margin, [index])[0];
        return { index, ...(score ? { validation: score } : {}) };
      });
      return { key: "", n: data.length, via: "inline", data };
    }
  }
}

/** Constant-time-ish token check shared with the public models routes is not needed here: the
 *  internal route reuses the admin check. */
export const JOB_PATH = "/api/internal/training/job";
