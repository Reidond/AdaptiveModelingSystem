/**
 * Evaluation harness of the P3 Δx controllers (M3e): a fixed *held-out* task set, per-task scores
 * and 95 % confidence intervals, paired against the heuristic controller.
 *
 * Splits (disjoint by construction): training tasks draw `seed ∈ [1, 100 000]` from the trainer RNG
 * (`sampleTask`); the `validation` split (checkpoint selection) uses seeds from 100 001 and the
 * `test` split (the reported numbers of every training run) seeds from 200 001, on grids of material
 * contrasts that differ between the two; the `confirm` split (seeds from 300 001) was not looked at while
 * the recipe was being developed and is scored once for the frozen recipe. Every split is profiles A–D × contrasts × noise seeds, the remaining k(x)
 * parameters are drawn from a fixed per-task stream in the training ranges (in-distribution).
 *
 * Scores per task: the reward of SPEC §5.2 with the thesis normalisation, `−(α·L2 + β·cost)` with
 * L2 the relative error at t = T and cost = node-steps / reference node-steps (what `ams experiment
 * t4.3` reports), and the same with the time-averaged error (what the trainer maximises).
 */
import { fieldErrors } from "../metrics/index.ts";
import type { DxController } from "../solvers/controller.ts";
import { interpOnto } from "../solvers/math.ts";
import { P3_FINAL_SERIES, runP3 } from "../solvers/p3.ts";
import {
  computeReference,
  DEFAULT_REWARD,
  type EnvConfig,
  type P3Task,
  PRODUCTION_ENV,
  type Reference,
  type RewardWeights,
  taskSpec,
} from "./ppo-env.ts";
import { Rng } from "./rng.ts";

// ───────────────────────────── held-out task sets ─────────────────────────────

export type TaskSplit = "validation" | "test" | "confirm";

/** Seeds of the trainer's own tasks are `1 + rng.int(100000)`; the held-out splits start above. */
export const TRAIN_SEED_MAX = 100_000;

const SPLITS: Record<TaskSplit, { base: number; contrasts: number[]; seeds: number }> = {
  validation: { base: 100_000, contrasts: [5, 16], seeds: 2 },
  test: { base: 200_000, contrasts: [4, 10, 25], seeds: 4 },
  // Untouched while the recipe was developed: scored once, for the frozen recipe (docs/ML.md).
  confirm: { base: 300_000, contrasts: [3.5, 7, 14, 28], seeds: 3 },
};

const PROFILES = ["A", "B", "C", "D"] as const;

/**
 * The tasks of a split, ordered so that every prefix is balanced over profiles
 * (noise seed → contrast → profile). `count` truncates (smoke budgets).
 */
export function heldOutTasks(split: TaskSplit, count?: number): P3Task[] {
  const { base, contrasts, seeds } = SPLITS[split];
  const out: P3Task[] = [];
  let index = 0;
  for (let s = 0; s < seeds; s++) {
    for (const contrast of contrasts) {
      for (const profile of PROFILES) {
        index++;
        const rng = new Rng(base * 7 + index * 7919 + 13);
        out.push({
          profile,
          contrast,
          amplitude: rng.uniform(0.3, 0.95),
          seed: base + index,
          kScale: rng.logUniform(2.5e-6, 1e-5),
          sigma: rng.uniform(0.4, 1.0),
          pulseWidth: rng.uniform(0.004, 0.008),
        });
      }
    }
  }
  return count === undefined ? out : out.slice(0, Math.max(0, Math.min(count, out.length)));
}

export const splitSize = (split: TaskSplit): number =>
  SPLITS[split].contrasts.length * SPLITS[split].seeds * PROFILES.length;

// ───────────────────────────── statistics ─────────────────────────────

export interface Interval {
  mean: number;
  sd: number;
  n: number;
  /** 95 % confidence interval of the mean (Student t). */
  ci95: [number, number];
}

/** Two-sided 95 % Student-t quantile. */
export function tCritical95(df: number): number {
  const table = [
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16,
    2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052,
    2.048, 2.045, 2.042,
  ];
  if (df < 1) return Number.NaN;
  if (df <= table.length) return table[df - 1] as number;
  return 1.96 + 2.4 / df;
}

export function summarize(values: readonly number[]): Interval {
  const n = values.length;
  if (n === 0) return { mean: 0, sd: 0, n: 0, ci95: [0, 0] };
  const mean = values.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, sd: 0, n, ci95: [mean, mean] };
  const sd = Math.sqrt(values.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1));
  const half = (tCritical95(n - 1) * sd) / Math.sqrt(n);
  return { mean, sd, n, ci95: [mean - half, mean + half] };
}

/** Paired difference `a − b` (same tasks): mean, CI, win rate of `a`, and whether the CI is above 0. */
export interface PairedDelta extends Interval {
  winRate: number;
  /** The 95 % CI of the mean difference lies strictly above 0. */
  significantWin: boolean;
}

export function pairedDelta(a: readonly number[], b: readonly number[]): PairedDelta {
  const n = Math.min(a.length, b.length);
  const d: number[] = [];
  let wins = 0;
  for (let i = 0; i < n; i++) {
    const v = (a[i] as number) - (b[i] as number);
    d.push(v);
    if (v > 0) wins++;
  }
  const s = summarize(d);
  return { ...s, winRate: n > 0 ? wins / n : 0, significantWin: n > 1 && s.ci95[0] > 0 };
}

// ───────────────────────────── per-task scoring ─────────────────────────────

export interface PreparedTask {
  index: number;
  task: P3Task;
  env: EnvConfig;
  spec: ReturnType<typeof taskSpec>;
  ref: Reference;
}

export function prepareTask(index: number, task: P3Task, env: EnvConfig): PreparedTask {
  const spec = taskSpec(task, env);
  return { index, task, env, spec, ref: computeReference(spec, env) };
}

export function prepareTasks(tasks: readonly P3Task[], env: EnvConfig): PreparedTask[] {
  return tasks.map((t, i) => prepareTask(i, t, env));
}

export interface TaskScore {
  /** −(α·L2(T) + β·cost): the thesis / `ams experiment t4.3` reward. */
  reward: number;
  /** −(α·time-averaged L2 + β·cost): the quantity the trainer maximises. */
  rewardTimeAvg: number;
  /** Relative L2 error at T, percent. */
  l2Percent: number;
  /** Time-averaged relative L2 error, percent. */
  l2TimeAvgPercent: number;
  /** Node-steps / reference node-steps. */
  cost: number;
  /** Reference node-steps ÷ node-steps (the speed-up in node-steps). */
  nodeStepRatio: number;
  /** Mean node count over the time steps. */
  meanNodes: number;
}

/** Cost is normalised by the *production* reference, as in training (`RolloutController`). */
const costNorm = (env: EnvConfig): number => (PRODUCTION_ENV.referenceNodes + 1) * env.steps;

/** Runs one adaptive P3 solve with `controller` (undefined = the built-in heuristic) and scores it. */
export function scoreController(
  pt: PreparedTask,
  controller: DxController | undefined,
  reward: RewardWeights = DEFAULT_REWARD,
): TaskScore {
  const { ref, spec, env } = pt;
  const T = spec.params.T;
  let j = 0;
  let timeAvg = 0;
  let prevT = 0;
  const result = runP3(
    spec,
    "adaptive",
    {},
    {
      ...(controller ? { controller } : {}),
      snapshots: ref.times.slice(0, -1),
      onSnapshot: (t, x, u) => {
        const uRef = ref.u[j];
        if (uRef) {
          const onRef = interpOnto(x, u, ref.x);
          let s = 0;
          for (let i = 0; i < onRef.length; i++)
            s += ((onRef[i] as number) - (uRef[i] as number)) ** 2;
          const rel = Math.sqrt(s / Math.max(ref.norm2[j] as number, 1e-300));
          timeAvg += ((t - prevT) / T) * rel;
        }
        prevT = t;
        j++;
      },
    },
  );
  const series = result.series.find((s) => s.name === P3_FINAL_SERIES);
  if (!series) throw new Error("P3 result without final profile");
  const refFinal = ref.u[ref.u.length - 1] as Float64Array;
  const e = fieldErrors(interpOnto(series.x, series.y, ref.x), refFinal);
  const nodeSteps = result.scalars.nodeSteps as number;
  const cost = nodeSteps / costNorm(env);
  const l2 = e.relativeL2;
  return {
    reward: -(reward.alpha * l2 + reward.beta * cost),
    rewardTimeAvg: -(reward.alpha * timeAvg + reward.beta * cost),
    l2Percent: l2 * 100,
    l2TimeAvgPercent: timeAvg * 100,
    cost,
    nodeStepRatio: cost > 0 ? 1 / cost : 0,
    meanNodes: nodeSteps / Math.max(1, result.scalars.Nt as number),
  };
}

/** Score of the uniform coarse mesh (a floor for every report). */
export function scoreCoarse(pt: PreparedTask, reward: RewardWeights = DEFAULT_REWARD): TaskScore {
  const { ref, spec, env } = pt;
  const result = runP3(spec, "coarse", {});
  const series = result.series.find((s) => s.name === P3_FINAL_SERIES);
  if (!series) throw new Error("P3 result without final profile");
  const refFinal = ref.u[ref.u.length - 1] as Float64Array;
  const e = fieldErrors(interpOnto(series.x, series.y, ref.x), refFinal);
  const nodeSteps = result.scalars.nodeSteps as number;
  const cost = nodeSteps / costNorm(env);
  const l2 = e.relativeL2;
  const r = -(reward.alpha * l2 + reward.beta * cost);
  return {
    reward: r,
    rewardTimeAvg: r,
    l2Percent: l2 * 100,
    l2TimeAvgPercent: l2 * 100,
    cost,
    nodeStepRatio: cost > 0 ? 1 / cost : 0,
    meanNodes: nodeSteps / Math.max(1, result.scalars.Nt as number),
  };
}

// ───────────────────────────── reports ─────────────────────────────

export interface ControllerEntry {
  id: string;
  label: string;
  /** Builds the controller for a task (the oracle needs the task's reference). `undefined` = heuristic. */
  make: (pt: PreparedTask) => DxController | undefined;
}

export const HEURISTIC_ENTRY: ControllerEntry = {
  id: "heuristic",
  label: "Heuristic Δx (η_th = 0.05, η_low = 0.01)",
  make: () => undefined,
};

export interface ControllerReport {
  id: string;
  label: string;
  n: number;
  reward: Interval;
  rewardTimeAvg: Interval;
  l2Percent: Interval;
  l2TimeAvgPercent: Interval;
  cost: Interval;
  nodeStepRatio: Interval;
  meanNodes: Interval;
  /** Paired comparison with the heuristic (same tasks); absent for the heuristic itself. */
  vsHeuristic?: {
    reward: PairedDelta;
    rewardTimeAvg: PairedDelta;
    l2Percent: PairedDelta;
    nodeStepRatio: PairedDelta;
  };
  perTask?: TaskScore[];
}

const col = (rows: readonly TaskScore[], f: (s: TaskScore) => number): number[] => rows.map(f);

export function reportOf(
  entry: Pick<ControllerEntry, "id" | "label">,
  rows: readonly TaskScore[],
  heuristic?: readonly TaskScore[],
  perTask = false,
): ControllerReport {
  const report: ControllerReport = {
    id: entry.id,
    label: entry.label,
    n: rows.length,
    reward: summarize(col(rows, (s) => s.reward)),
    rewardTimeAvg: summarize(col(rows, (s) => s.rewardTimeAvg)),
    l2Percent: summarize(col(rows, (s) => s.l2Percent)),
    l2TimeAvgPercent: summarize(col(rows, (s) => s.l2TimeAvgPercent)),
    cost: summarize(col(rows, (s) => s.cost)),
    nodeStepRatio: summarize(col(rows, (s) => s.nodeStepRatio)),
    meanNodes: summarize(col(rows, (s) => s.meanNodes)),
  };
  if (heuristic) {
    report.vsHeuristic = {
      reward: pairedDelta(
        col(rows, (s) => s.reward),
        col(heuristic, (s) => s.reward),
      ),
      rewardTimeAvg: pairedDelta(
        col(rows, (s) => s.rewardTimeAvg),
        col(heuristic, (s) => s.rewardTimeAvg),
      ),
      // "a − b" with a = heuristic: positive when the controller has the *lower* error.
      l2Percent: pairedDelta(
        col(heuristic, (s) => s.l2Percent),
        col(rows, (s) => s.l2Percent),
      ),
      nodeStepRatio: pairedDelta(
        col(rows, (s) => s.nodeStepRatio),
        col(heuristic, (s) => s.nodeStepRatio),
      ),
    };
  }
  if (perTask) report.perTask = [...rows];
  return report;
}

export interface EvalReport {
  split: string;
  tasks: number;
  env: EnvConfig;
  reward: RewardWeights;
  taskList: Array<Pick<P3Task, "profile" | "contrast" | "seed">>;
  controllers: ControllerReport[];
  coarse: ControllerReport;
}

/**
 * Evaluates `entries` (the heuristic is always evaluated first and is the baseline of every paired
 * comparison) on the prepared tasks.
 */
export function evaluateEntries(
  prepared: readonly PreparedTask[],
  entries: readonly ControllerEntry[],
  opts: {
    split: string;
    reward?: RewardWeights;
    perTask?: boolean;
    onProgress?: (done: number, total: number, id: string) => void;
  },
): EvalReport {
  const reward = opts.reward ?? DEFAULT_REWARD;
  const first = prepared[0];
  const heuristicRows = prepared.map((pt) => scoreController(pt, undefined, reward));
  const controllers: ControllerReport[] = [
    reportOf(HEURISTIC_ENTRY, heuristicRows, undefined, opts.perTask),
  ];
  let done = 0;
  const total = entries.filter((e) => e.id !== "heuristic").length;
  for (const entry of entries) {
    if (entry.id === "heuristic") continue;
    const rows = prepared.map((pt) => scoreController(pt, entry.make(pt), reward));
    controllers.push(reportOf(entry, rows, heuristicRows, opts.perTask));
    opts.onProgress?.(++done, total, entry.id);
  }
  const coarseRows = prepared.map((pt) => scoreCoarse(pt, reward));
  return {
    split: opts.split,
    tasks: prepared.length,
    env: first?.env ?? PRODUCTION_ENV,
    reward,
    taskList: prepared.map(({ task }) => ({
      profile: task.profile,
      contrast: task.contrast,
      seed: task.seed,
    })),
    controllers,
    coarse: reportOf(
      { id: "coarse", label: "Uniform coarse mesh" },
      coarseRows,
      heuristicRows,
      opts.perTask,
    ),
  };
}
