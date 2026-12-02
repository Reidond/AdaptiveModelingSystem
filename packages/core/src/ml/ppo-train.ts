/**
 * Training recipe of the P3 Δx policy (M3e), as resumable stages that the in-process driver
 * ({@link trainPpoLocal}, used by `ams train ppo` and the sweeps) and the Cloudflare TrainingWorkflow
 * both run:
 *
 *   BC start (checkpoint 0) → DAgger rounds against the privileged oracle → KL-regularised PPO
 *   → checkpoint selection on the validation split → residual margin → held-out test report.
 *
 * Every checkpoint (BC start, each DAgger round, every `validation.every`-th PPO iteration) is scored
 * on the held-out *validation* split, paired with the heuristic; the best one is shipped, so the
 * result is never worse than the start on validation. The *test* split is touched once, at the end.
 */
import { collectDagger, type DaggerBatch, fitClassifier, mergeDagger } from "./dagger.ts";
import { Mlp } from "./mlp.ts";
import { type MlModelFile, MODEL_FORMAT, MODEL_VERSION, packNetwork } from "./model.ts";
import { PPOPolicyController } from "./policy.ts";
import {
  actorSizes,
  type Checkpoint,
  type CheckpointRecord,
  describePolicy,
  type HeldOutReport,
  type PpoConfig,
  type PpoState,
  ppoIteration,
  type SplitReport,
  warmStart,
} from "./ppo.ts";
import { PRODUCTION_ENV } from "./ppo-env.ts";
import {
  HEURISTIC_ENTRY,
  heldOutTasks,
  type PreparedTask,
  prepareTask,
  reportOf,
  scoreCoarse,
  scoreController,
  splitSize,
  type TaskScore,
  type TaskSplit,
} from "./rl-eval.ts";
import { Rng } from "./rng.ts";

/** Prepared (reference-solved) held-out tasks, reusable across checkpoint evaluations in one process. */
export type PreparedCache = Map<string, PreparedTask>;

const meanOf = (v: readonly number[]): number =>
  v.length === 0 ? 0 : v.reduce((a, b) => a + b, 0) / v.length;

/** The inference controller of an actor (through the f32 model format, as it would be shipped). */
export function actorController(
  actor: Float64Array,
  cfg: PpoConfig,
  margin: number,
): PPOPolicyController {
  const mlp = new Mlp({ sizes: actorSizes(cfg), activation: "tanh" }, actor);
  const model: MlModelFile = {
    format: MODEL_FORMAT,
    version: MODEL_VERSION,
    kind: "rl-policy",
    name: "checkpoint",
    networks: { actor: packNetwork(mlp) },
    // `env` makes the guard of `PPOPolicyController` (trained geometry) apply exactly as it does to the shipped model.
    preprocessing: { extra: { residualMargin: margin, env: cfg.env } },
    training: {
      seed: 0,
      profile: "checkpoint",
      source: "checkpoint",
      samples: 0,
      iterations: 0,
      hyperparameters: {},
      metrics: {},
      curves: {},
      notes: [],
    },
  };
  return new PPOPolicyController(model);
}

/** Held-out tasks `indices` of `split` (all of the first `count` when `indices` is omitted), prepared. */
export function preparedTasks(
  split: TaskSplit,
  count: number,
  indices?: readonly number[],
  cache?: PreparedCache,
): PreparedTask[] {
  const tasks = heldOutTasks(split, count);
  const wanted = indices ?? tasks.map((_, i) => i);
  return wanted.map((i) => {
    const key = `${split}:${i}`;
    const hit = cache?.get(key);
    if (hit) return hit;
    const pt = prepareTask(i, tasks[i] as (typeof tasks)[number], PRODUCTION_ENV);
    cache?.set(key, pt);
    return pt;
  });
}

/** Scores of the actor (with residual `margin`) on tasks of the validation split. */
export function scoreActor(
  cfg: PpoConfig,
  actor: Float64Array,
  margin: number,
  indices?: readonly number[],
  cache?: PreparedCache,
): TaskScore[] {
  const pts = preparedTasks("validation", cfg.validation.tasks, indices, cache);
  return pts.map((pt) => scoreController(pt, actorController(actor, cfg, margin), cfg.reward));
}

/** Heuristic scores on the validation tasks (the paired baseline). */
export function scoreHeuristicValidation(
  cfg: PpoConfig,
  indices?: readonly number[],
  cache?: PreparedCache,
): TaskScore[] {
  return preparedTasks("validation", cfg.validation.tasks, indices, cache).map((pt) =>
    scoreController(pt, undefined, cfg.reward),
  );
}

/**
 * Registers a checkpoint evaluated on the validation split: records it, extends the curves and keeps
 * it as `best` if its mean reward beats the best so far (ties keep the earlier checkpoint).
 */
export function recordCheckpoint(
  state: PpoState,
  actor: Float64Array,
  stage: Checkpoint["stage"],
  iteration: number,
  rewards: readonly number[],
): CheckpointRecord {
  const h = state.valHeuristic ?? [];
  const reward = meanOf(rewards);
  const delta = meanOf(rewards.map((r, i) => r - (h[i] ?? 0)));
  state.curves.valReward?.push(reward);
  state.curves.valDelta?.push(delta);
  const rec: CheckpointRecord = { stage, iteration, reward, delta, margin: 0 };
  state.checkpoints.push(rec);
  if (!state.best || reward > state.best.reward) {
    state.best = { actor: Float64Array.from(actor), stage, iteration, reward, delta };
  }
  return rec;
}

/** Seeds of the DAgger tasks of a round (distinct from the PPO task seeds). */
export function daggerSeeds(cfg: PpoConfig, round: number): number[] {
  return Array.from(
    { length: cfg.teacher.tasksPerRound },
    (_, i) => (cfg.seed * 7_000_003 + round * 1013 + i * 37 + 11) >>> 0,
  );
}

export const teacherMixOf = (cfg: PpoConfig, round: number): number => {
  const mix = cfg.teacher.teacherMix;
  return mix[Math.min(round, mix.length - 1)] ?? 0;
};

/**
 * Fits the actor on the aggregated DAgger data (continuing from its current weights); `range` limits
 * the epochs (a Workflow step runs a slice). `state.daggerRound` advances on the final slice only.
 */
export function fitStudent(
  state: PpoState,
  data: DaggerBatch,
  range?: { from: number; to: number },
): number {
  const cfg = state.config;
  const rng = new Rng(state.rng);
  const actor = new Mlp({ sizes: actorSizes(cfg), activation: "tanh" }, state.actor);
  const acc = fitClassifier(actor, data.features, data.labels, rng, cfg.teacher.fit, range);
  state.actor = actor.params;
  state.rng = rng.state();
  if (!range || range.to >= cfg.teacher.fit.epochs) state.daggerRound += 1;
  return acc;
}

/** Scales the actor's logits by `factor` (last layer weights and biases); the greedy action is unchanged. */
export function sharpenActor(actor: Float64Array, cfg: PpoConfig, factor: number): Float64Array {
  const sizes = actorSizes(cfg);
  const hidden = sizes[sizes.length - 2] as number;
  const last = hidden * 3 + 3;
  const out = Float64Array.from(actor);
  for (let i = out.length - last; i < out.length; i++) out[i] = (out[i] as number) * factor;
  return out;
}

/** Starts PPO from the best checkpoint so far (sharpened); the KL anchor is that same policy. */
export function startPpo(state: PpoState): void {
  const start = sharpenActor(state.best?.actor ?? state.actor, state.config, state.config.sharpen);
  state.actor = start;
  state.refActor = Float64Array.from(start);
}

export interface TrainHooks {
  cache?: PreparedCache;
  log?: (message: string) => void;
}

/** Runs the whole recipe in this process. */
export function trainPpoLocal(state: PpoState, hooks: TrainHooks = {}): PpoState {
  const cfg = state.config;
  const log = hooks.log ?? (() => undefined);
  const evaluating = cfg.validation.tasks > 0;
  const checkpoint = (stage: Checkpoint["stage"], iteration: number): void => {
    if (!evaluating) return;
    const rows = scoreActor(cfg, state.actor, 0, undefined, hooks.cache);
    const rec = recordCheckpoint(
      state,
      state.actor,
      stage,
      iteration,
      rows.map((r) => r.reward),
    );
    log(
      `checkpoint ${stage} #${iteration}: val reward ${rec.reward.toFixed(5)} (Δ vs heuristic ${rec.delta.toExponential(2)})`,
    );
  };

  if (evaluating) {
    state.valHeuristic = scoreHeuristicValidation(cfg, undefined, hooks.cache).map((r) => r.reward);
  }
  if (cfg.warmStart.enabled && !state.warmStartDone) warmStart(state);
  checkpoint("bc", 0);

  if (cfg.teacher.enabled) {
    let data: DaggerBatch | null = null;
    for (let round = 0; round < cfg.teacher.rounds; round++) {
      const student =
        round === 0 ? null : new Mlp({ sizes: actorSizes(cfg), activation: "tanh" }, state.actor);
      const batch = collectDagger(
        cfg.env,
        cfg.teacher,
        cfg.profiles,
        student,
        teacherMixOf(cfg, round),
        daggerSeeds(cfg, round),
      );
      data = data ? mergeDagger([data, batch]) : batch;
      const acc = fitStudent(state, data);
      log(
        `dagger round ${round + 1}/${cfg.teacher.rounds}: ${data.m} labelled cells, accuracy ${acc.toFixed(4)}`,
      );
      checkpoint("dagger", round + 1);
    }
  }

  startPpo(state);
  for (let it = 0; it < cfg.iterations; it++) {
    ppoIteration(state);
    log(
      `ppo ${state.iteration}/${cfg.iterations} return ${(state.curves.trainReturn ?? []).at(-1)?.toFixed(6)}`,
    );
    if (state.iteration % cfg.validation.every === 0 || state.iteration === cfg.iterations) {
      checkpoint("ppo", state.iteration);
    }
  }
  state.done = true;
  finalizeTraining(state, hooks);
  return state;
}

/** Candidate residual margins: 0 (the plain policy), the configured ones, and 1.01 (= the heuristic itself). */
export const residualCandidates = (cfg: PpoConfig): number[] => [...cfg.residualMargins, 1.01];

/**
 * Chooses the residual margin of the shipped policy from the validation rewards of the best
 * checkpoint at each candidate margin (`evaluated`; the plain policy is `best.reward`). A margin must
 * be strictly better than the plain policy to be used.
 */
export function selectResidual(
  state: PpoState,
  evaluated: ReadonlyArray<{ margin: number; reward: number }>,
): { margin: number; validationReward: number; validationDelta: number } {
  const best = state.best;
  let margin = 0;
  let reward = best?.reward ?? Number.NEGATIVE_INFINITY;
  for (const e of evaluated) {
    if (e.reward > reward) {
      reward = e.reward;
      margin = e.margin;
    }
  }
  const h = state.valHeuristic ?? [];
  const validationDelta = h.length > 0 && Number.isFinite(reward) ? reward - meanOf(h) : 0;
  return { margin, validationReward: Number.isFinite(reward) ? reward : 0, validationDelta };
}

/** One held-out task scored for the policy, the heuristic and the uniform coarse mesh. */
export interface HeldOutRow {
  policy: TaskScore;
  heuristic: TaskScore;
  coarse: TaskScore;
}

export function scoreHeldOutTask(
  cfg: PpoConfig,
  actor: Float64Array,
  margin: number,
  index: number,
  cache?: PreparedCache,
  split: "test" | "confirm" = "test",
): HeldOutRow {
  const [pt] = preparedTasks(
    split,
    split === "test" ? cfg.testTasks : cfg.confirmTasks,
    [index],
    cache,
  );
  if (!pt) throw new Error(`no held-out ${split} task ${index}`);
  return {
    policy: scoreController(pt, actorController(actor, cfg, margin), cfg.reward),
    heuristic: scoreController(pt, undefined, cfg.reward),
    coarse: scoreCoarse(pt, cfg.reward),
  };
}

/** Number of tasks of a held-out split that a configuration evaluates. */
export const heldOutCount = (cfg: PpoConfig, split: "test" | "confirm"): number =>
  Math.min(split === "test" ? cfg.testTasks : cfg.confirmTasks, splitSize(split));

function splitReport(
  split: "test" | "confirm",
  rows: readonly HeldOutRow[],
  label: string,
): SplitReport {
  const hRows = rows.map((r) => r.heuristic);
  const heuristic = reportOf(HEURISTIC_ENTRY, hRows);
  const policy = reportOf(
    { id: "policy", label },
    rows.map((r) => r.policy),
    hRows,
  );
  const coarse = reportOf(
    { id: "coarse", label: "Uniform coarse mesh" },
    rows.map((r) => r.coarse),
    hRows,
  );
  return {
    split,
    tasks: rows.length,
    policy,
    heuristic,
    coarse,
    beatsHeuristic: policy.vsHeuristic?.reward.significantWin ?? false,
  };
}

/**
 * Builds the held-out report from per-task rows of the test and confirm splits and installs the shipped
 * policy into the state. `beatsHeuristic` of the confirm split is the activation gate; with no confirm
 * rows the policy is not claimed to win.
 */
export function assembleHeldOut(
  state: PpoState,
  testRows: readonly HeldOutRow[],
  sel: { margin: number; validationReward: number; validationDelta: number },
  confirmRows: readonly HeldOutRow[] = [],
): HeldOutReport {
  const best = state.best;
  const stage = best?.stage ?? "bc";
  const iteration = best?.iteration ?? 0;
  if (best) state.actor = Float64Array.from(best.actor);
  state.residualMargin = sel.margin;
  for (const rec of state.checkpoints) {
    if (rec.stage === stage && rec.iteration === iteration) rec.margin = sel.margin;
  }
  const label = describePolicy(stage, sel.margin);
  const test = splitReport("test", testRows, label);
  const held: HeldOutReport = {
    ...test,
    split: "test",
    selected: {
      stage,
      iteration,
      margin: sel.margin,
      label,
      validationReward: sel.validationReward,
      validationDelta: sel.validationDelta,
    },
    confirm: confirmRows.length > 0 ? splitReport("confirm", confirmRows, label) : null,
  };
  state.heldOut = held;
  state.done = true;
  return held;
}

/**
 * In-process finalisation: the best validation checkpoint, then the residual margin with the best
 * validation reward, then the held-out test split and the confirm split (each touched once).
 */
export function finalizeTraining(state: PpoState, hooks: TrainHooks = {}): HeldOutReport {
  const cfg = state.config;
  const best = state.best;
  const evaluated: Array<{ margin: number; reward: number }> = [];
  if (best && cfg.validation.tasks > 0) {
    for (const m of residualCandidates(cfg)) {
      const rows = scoreActor(cfg, best.actor, m, undefined, hooks.cache);
      const reward = meanOf(rows.map((x) => x.reward));
      hooks.log?.(`residual margin ${m}: val reward ${reward.toFixed(5)}`);
      evaluated.push({ margin: m, reward });
    }
  }
  const sel = selectResidual(state, evaluated);
  const actor = best?.actor ?? state.actor;
  const rowsOf = (split: "test" | "confirm"): HeldOutRow[] =>
    Array.from({ length: heldOutCount(cfg, split) }, (_, i) =>
      scoreHeldOutTask(cfg, actor, sel.margin, i, hooks.cache, split),
    );
  return assembleHeldOut(state, rowsOf("test"), sel, rowsOf("confirm"));
}
