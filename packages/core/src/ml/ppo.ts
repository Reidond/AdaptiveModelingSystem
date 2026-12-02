/**
 * PPO actor-critic trainer (thesis 3.6–3.11, "PPO+MLP"; SPEC §5.2): MLP policy over the discrete
 * actions refine/keep/coarsen per cell, value head (a separate MLP), GAE(λ), clipped surrogate
 * objective, entropy bonus, mini-batch epochs; the environment is the production P3 solver
 * (`ppo-env.ts`). The whole trainer state — weights, Adam moments, RNG state, counters, curves —
 * serializes to JSON, so a Workflow can run it in steps under the Worker CPU limit.
 *
 * Optional *warm start*: before PPO, the actor is fitted by behaviour cloning to the heuristic
 * controller's actions on the same features (DEVIATIONS.md). PPO then improves the policy on the
 * thesis reward; the unmodified-heuristic baseline is always reported next to the result.
 */

import { runP3 } from "../solvers/p3.ts";
import { decodeF64, encodeF64 } from "./codec.ts";
import { DEFAULT_FIT, type TeacherConfig } from "./dagger.ts";
import {
  type AdamConfig,
  type AdamState,
  adamStep,
  clipGradNorm,
  DEFAULT_ADAM,
  Mlp,
  newAdam,
} from "./mlp.ts";
import { type MlModelFile, MODEL_FORMAT, MODEL_VERSION, packNetwork, thinCurve } from "./model.ts";
import {
  POLICY_ACTIONS,
  POLICY_FEATURE_NAMES,
  POLICY_FEATURE_VERSION,
  POLICY_FEATURES,
  PPOPolicyController,
  softmax3,
} from "./policy.ts";
import {
  computeReference,
  DEFAULT_REWARD,
  type EnvConfig,
  type EvalRow,
  evaluateOnSpecs,
  ImitationController,
  mergeBatches,
  PRODUCTION_ENV,
  type RolloutBatch,
  runEpisode,
  sampleTask,
  taskSpec,
  thesisTaskSpec,
  type ValueNorm,
} from "./ppo-env.ts";
import type { ControllerReport } from "./rl-eval.ts";
import { Rng, type RngState } from "./rng.ts";

export interface PpoConfig {
  seed: number;
  env: EnvConfig;
  actorHidden: number[];
  criticHidden: number[];
  actorAdam: AdamConfig;
  criticAdam: AdamConfig;
  gamma: number;
  lambda: number;
  clip: number;
  entropyCoef: number;
  epochs: number;
  minibatch: number;
  maxGradNorm: number;
  /** Leading iterations that update only the critic (its advantages are noise until it fits). */
  criticWarmupIterations: number;
  /** PPO iterations in total. */
  iterations: number;
  /** Tasks (each with one reference run) per iteration, and policy episodes per task. */
  tasksPerIteration: number;
  episodesPerTask: number;
  samplesPerEpisode: number;
  reward: { alpha: number; beta: number };
  profiles: Array<"A" | "B" | "C" | "D">;
  warmStart: { enabled: boolean; tasks: number; epochs: number; cellsPerDecision: number };
  /** Privileged-oracle teacher distilled into the policy with DAgger (M3e); runs after the BC start. */
  teacher: TeacherConfig;
  /**
   * The start policy's logits are multiplied by this before PPO (greedy actions unchanged): a policy
   * fitted with label smoothing samples ≈ 10 % random actions, which wrecks the mesh and makes PPO
   * optimise the noise. 1 = off.
   */
  sharpen: number;
  /** KL(π ‖ π_ref) penalty coefficient; π_ref is the policy PPO starts from (BC / distilled). 0 = off. */
  klCoef: number;
  /** Rewards are multiplied by this before GAE (per-cell rewards are ~1e-7). */
  rewardScale: number;
  /** Actor learning-rate schedule over the PPO iterations: constant, or cosine down to `final`× the base rate. */
  lrSchedule: { kind: "constant" | "cosine"; final: number };
  /** Epochs per critic-warm-up iteration (the actor is frozen; the critic fits V of the start policy). */
  criticWarmupEpochs: number;
  /**
   * Checkpoint selection: the actor is scored on the first `tasks` tasks of the held-out *validation*
   * split every `every` PPO iterations (and after the BC start / every DAgger round); the best
   * checkpoint — the start included — is what is shipped. `0` tasks disables the evaluation.
   */
  validation: { tasks: number; every: number };
  /** Residual-policy margins tried on the validation split (see `PPOPolicyController.residualMargin`). */
  residualMargins: number[];
  /** Size of the final held-out *test* evaluation reported with the model (≤ the split size). */
  testTasks: number;
  /**
   * Size of the *confirm*-split evaluation (≤ 48): the gate for activation — `metrics.beatsHeuristic` is
   * 1 only if the paired reward difference on these tasks has a 95 % CI above 0. 0 disables it (never activates).
   */
  confirmTasks: number;
}

export function defaultPpoConfig(profile: "smoke" | "full", seed = 1): PpoConfig {
  const base: PpoConfig = {
    seed,
    env: { ...PRODUCTION_ENV },
    actorHidden: [32, 32],
    criticHidden: [32, 32],
    actorAdam: { ...DEFAULT_ADAM, lr: 3e-4 },
    criticAdam: { ...DEFAULT_ADAM, lr: 1e-3 },
    gamma: 0.97,
    lambda: 0.95,
    clip: 0.2,
    entropyCoef: 0.001,
    epochs: 4,
    minibatch: 256,
    maxGradNorm: 0.5,
    criticWarmupIterations: 4,
    iterations: 20,
    tasksPerIteration: 12,
    episodesPerTask: 2,
    samplesPerEpisode: 1200,
    reward: { ...DEFAULT_REWARD },
    profiles: ["A", "B", "C", "D"],
    warmStart: { enabled: true, tasks: 16, epochs: 20, cellsPerDecision: 60 },
    teacher: {
      enabled: true,
      oracle: { signal: "rep", refineTol: 2e-7, coarsenRatio: 256, lookahead: 1 },
      rounds: 3,
      tasksPerRound: 16,
      teacherMix: [1, 0.5, 0],
      perDecision: 20,
      fit: { ...DEFAULT_FIT },
    },
    sharpen: 3,
    klCoef: 1,
    rewardScale: 1e5,
    lrSchedule: { kind: "cosine", final: 0.1 },
    criticWarmupEpochs: 8,
    validation: { tasks: 16, every: 5 },
    residualMargins: [0.2, 0.4, 0.6, 0.8],
    testTasks: 48,
    confirmTasks: 48,
  };
  if (profile === "smoke") {
    return {
      ...base,
      // A cheaper (but structurally identical) environment: fewer time steps and a smaller reference.
      env: { steps: 400, referenceNodes: 2048, coarseNodes: 256, levels: 3, remeshEvery: 8 },
      criticWarmupIterations: 3,
      iterations: 10,
      tasksPerIteration: 3,
      episodesPerTask: 2,
      samplesPerEpisode: 800,
      warmStart: { enabled: true, tasks: 8, epochs: 25, cellsPerDecision: 100 },
      teacher: {
        ...base.teacher,
        rounds: 2,
        tasksPerRound: 3,
        teacherMix: [1, 0.5],
        fit: { ...DEFAULT_FIT, epochs: 12 },
      },
      validation: { tasks: 4, every: 5 },
      residualMargins: [0.5],
      testTasks: 8,
      confirmTasks: 8,
    };
  }
  return base;
}

export interface PpoState {
  version: 1;
  config: PpoConfig;
  actor: Float64Array;
  critic: Float64Array;
  adamActor: AdamState;
  adamCritic: AdamState;
  rng: RngState;
  iteration: number;
  episodes: number;
  /** Total (step, cell) decisions simulated — the "env steps". */
  cellDecisions: number;
  valueNorm: ValueNorm;
  warmStartDone: boolean;
  done: boolean;
  /** Per-iteration curves. */
  curves: Record<string, number[]>;
  /** The policy KL is measured against (set when PPO starts); null before. */
  refActor: Float64Array | null;
  /** DAgger rounds finished. */
  daggerRound: number;
  /** Heuristic rewards on the validation tasks (the paired baseline of every checkpoint); null until computed. */
  valHeuristic: number[] | null;
  /** Best checkpoint on the validation split (the BC start counts as checkpoint 0). */
  best: Checkpoint | null;
  /** Every evaluated checkpoint, in order. */
  checkpoints: CheckpointRecord[];
  /** Residual margin of the shipped policy (0 = plain policy), tuned on the validation split. */
  residualMargin: number;
  /** Final held-out report (filled by `finalizeTraining`). */
  heldOut: HeldOutReport | null;
}

export interface Checkpoint {
  actor: Float64Array;
  stage: "bc" | "dagger" | "ppo";
  iteration: number;
  /** Mean validation reward and its paired difference to the heuristic. */
  reward: number;
  delta: number;
}

export type CheckpointRecord = Omit<Checkpoint, "actor"> & { margin: number };

/** One held-out split scored for the shipped policy, the heuristic and the coarse mesh. */
export interface SplitReport {
  split: "test" | "confirm";
  tasks: number;
  policy: ControllerReport;
  heuristic: ControllerReport;
  coarse: ControllerReport;
  /** The policy's paired reward difference to the heuristic has a 95 % CI above 0 on this split. */
  beatsHeuristic: boolean;
}

/** The test split (top-level fields) plus the `confirm` split, which gates activation. */
export interface HeldOutReport extends SplitReport {
  split: "test";
  selected: {
    stage: string;
    iteration: number;
    margin: number;
    /** What the shipped controller is (a DAgger student, …), in words. */
    label: string;
    validationReward: number;
    validationDelta: number;
  };
  /** The same on the untouched `confirm` split — the activation gate (`false` if not evaluated). */
  confirm: SplitReport | null;
}

/** Honest description of the shipped controller: a distilled student, not "a PPO policy". */
export function describePolicy(stage: string, margin: number): string {
  if (margin >= 1) return "the heuristic Δx controller (no learned override beat it on validation)";
  const base =
    stage === "ppo"
      ? "DAgger student (distilled from a privileged oracle) fine-tuned with KL-regularised PPO"
      : stage === "dagger"
        ? "DAgger student distilled from a privileged oracle"
        : "behaviour-cloned start (≈ the heuristic)";
  return margin > 0
    ? `${base}, as a residual over the heuristic (override margin ${margin})`
    : base;
}

const CURVES = [
  "trainReturn",
  "meanL2Percent",
  "costRatio",
  "entropy",
  "policyLoss",
  "valueLoss",
  "approxKl",
  "clipFraction",
  "bcAccuracy",
  "klRef",
  "valReward",
  "valDelta",
] as const;

export const actorSizes = (c: PpoConfig): number[] => [POLICY_FEATURES, ...c.actorHidden, 3];
const criticSizes = (c: PpoConfig): number[] => [POLICY_FEATURES, ...c.criticHidden, 1];

export function createPpo(config: PpoConfig): PpoState {
  const rng = new Rng(config.seed);
  const actor = Mlp.init({ sizes: actorSizes(config), activation: "tanh" }, rng, 0.01);
  const critic = Mlp.init({ sizes: criticSizes(config), activation: "tanh" }, rng, 1);
  return {
    version: 1,
    config,
    actor: actor.params,
    critic: critic.params,
    adamActor: newAdam(actor.params.length),
    adamCritic: newAdam(critic.params.length),
    rng: rng.state(),
    iteration: 0,
    episodes: 0,
    cellDecisions: 0,
    valueNorm: { mean: 0, std: 1 },
    warmStartDone: false,
    done: false,
    curves: Object.fromEntries(CURVES.map((k) => [k, [] as number[]])),
    refActor: null,
    daggerRound: 0,
    valHeuristic: null,
    best: null,
    checkpoints: [],
    residualMargin: 0,
    heldOut: null,
  };
}

export const nets = (s: PpoState): { actor: Mlp; critic: Mlp } => ({
  actor: new Mlp({ sizes: actorSizes(s.config), activation: "tanh" }, s.actor),
  critic: new Mlp({ sizes: criticSizes(s.config), activation: "tanh" }, s.critic),
});

// ───────────────────────────── warm start (behaviour cloning) ─────────────────────────────

/** Fits the actor to the heuristic controller's actions (cross-entropy). Returns the final accuracy. */
export function warmStart(state: PpoState): number {
  const cfg = state.config;
  const rng = new Rng(state.rng);
  const { actor } = nets(state);
  const feats: number[][] = [];
  const acts: number[] = [];
  for (let t = 0; t < cfg.warmStart.tasks; t++) {
    const task = sampleTask(rng, cfg.profiles);
    const rec = new ImitationController(rng.fork(t), cfg.warmStart.cellsPerDecision);
    runP3(taskSpec(task, cfg.env), "adaptive", {}, { controller: rec });
    feats.push(...rec.features);
    acts.push(...rec.actions);
  }
  const n = acts.length;
  const x = new Float64Array(n * POLICY_FEATURES);
  for (let i = 0; i < n; i++) x.set(feats[i] as number[], i * POLICY_FEATURES);
  const bs = 256;
  const ws = actor.createWorkspace(bs);
  const xb = new Float64Array(bs * POLICY_FEATURES);
  const d = new Float64Array(bs * 3);
  const grads = new Float64Array(actor.params.length);
  const adam = newAdam(actor.params.length);
  const adamCfg: AdamConfig = { ...DEFAULT_ADAM, lr: 3e-3 };
  const p = new Float64Array(3);
  const smoothing = 0.2;
  // Balanced loss: weight classes by inverse frequency so rare refine/coarsen decisions matter.
  const counts = [0, 0, 0];
  for (const a of acts) counts[a] = (counts[a] as number) + 1;
  const w = counts.map((c) => (c > 0 ? n / (3 * c) : 0));
  let acc = 0;
  for (let epoch = 0; epoch < cfg.warmStart.epochs; epoch++) {
    const perm = rng.permutation(n);
    let correct = 0;
    for (let i = 0; i + bs <= n; i += bs) {
      for (let b = 0; b < bs; b++) {
        const r = perm[i + b] as number;
        xb.set(x.subarray(r * POLICY_FEATURES, (r + 1) * POLICY_FEATURES), b * POLICY_FEATURES);
      }
      const out = actor.forwardWs(ws, xb, bs);
      for (let b = 0; b < bs; b++) {
        const a = acts[perm[i + b] as number] as number;
        softmax3(out, b * 3, p);
        let best = 0;
        for (let k = 1; k < 3; k++) if ((p[k] as number) > (p[best] as number)) best = k;
        if (best === a) correct++;
        for (let k = 0; k < 3; k++) {
          // Label smoothing keeps the cloned policy stochastic, so PPO can still explore.
          const target = k === a ? 1 - smoothing : smoothing / 2;
          d[b * 3 + k] = (((p[k] as number) - target) * (w[a] as number)) / bs;
        }
      }
      grads.fill(0);
      actor.backward(ws, d, bs, grads);
      clipGradNorm(grads, 5);
      adamStep(actor.params, grads, adam, adamCfg);
    }
    acc = correct / Math.max(1, Math.floor(n / bs) * bs);
  }
  state.actor = actor.params;
  state.rng = rng.state();
  state.warmStartDone = true;
  state.curves.bcAccuracy = [acc];
  return acc;
}

// ───────────────────────────── rollouts and update ─────────────────────────────

/**
 * Collects the batch of one iteration. Independent of the trainer state except for the weights and
 * the value normaliser, so Workflow steps can run slices of `taskSeeds` in parallel invocations.
 */
export function collectRollouts(
  cfg: PpoConfig,
  weights: { actor: Float64Array; critic: Float64Array; valueNorm: ValueNorm },
  taskSeeds: readonly number[],
): RolloutBatch {
  const actor = new Mlp({ sizes: actorSizes(cfg), activation: "tanh" }, weights.actor);
  const critic = new Mlp({ sizes: criticSizes(cfg), activation: "tanh" }, weights.critic);
  const parts: RolloutBatch[] = [];
  for (const seed of taskSeeds) {
    const rng = new Rng(seed);
    const task = sampleTask(rng, cfg.profiles);
    const spec = taskSpec(task, cfg.env);
    const ref = computeReference(spec, cfg.env);
    for (let e = 0; e < cfg.episodesPerTask; e++) {
      parts.push(
        runEpisode(
          actor,
          critic,
          spec,
          ref,
          cfg.env,
          {
            gamma: cfg.gamma,
            lambda: cfg.lambda,
            reward: cfg.reward,
            samplesPerEpisode: cfg.samplesPerEpisode,
            valueNorm: weights.valueNorm,
            rewardScale: cfg.rewardScale,
          },
          rng.fork(10 + e),
        ),
      );
    }
  }
  return mergeBatches(parts);
}

/** One PPO update (all epochs) on a merged batch. `criticOnly` skips the actor (critic warm-up). */
export function ppoUpdate(
  state: PpoState,
  batch: RolloutBatch,
  criticOnly = false,
): Record<string, number> {
  const cfg = state.config;
  const rng = new Rng(state.rng);
  const { actor, critic } = nets(state);
  const m = batch.m;
  // Learning-rate schedule of the actor over the iterations that update it (the critic-only warm-up
  // iterations do not count; the critic keeps its rate).
  const actorIters = Math.max(1, cfg.iterations - cfg.criticWarmupIterations);
  const progress =
    actorIters > 1
      ? Math.min(1, Math.max(0, state.iteration - cfg.criticWarmupIterations) / (actorIters - 1))
      : 0;
  const lrFactor =
    cfg.lrSchedule.kind === "cosine"
      ? cfg.lrSchedule.final + (1 - cfg.lrSchedule.final) * 0.5 * (1 + Math.cos(Math.PI * progress))
      : 1;
  const actorAdam: AdamConfig = { ...cfg.actorAdam, lr: cfg.actorAdam.lr * lrFactor };
  // KL anchor: the policy PPO started from (frozen).
  const useKl = cfg.klCoef > 0 && state.refActor !== null && !criticOnly;
  const refNet = useKl
    ? new Mlp({ sizes: actorSizes(cfg), activation: "tanh" }, state.refActor as Float64Array)
    : null;
  // Advantage normalisation.
  let mean = 0;
  for (let i = 0; i < m; i++) mean += batch.adv[i] as number;
  mean /= Math.max(1, m);
  let varr = 0;
  for (let i = 0; i < m; i++) varr += ((batch.adv[i] as number) - mean) ** 2;
  const advStd = Math.sqrt(varr / Math.max(1, m)) + 1e-12;
  // Value-target normalisation (EMA of batch statistics; first batch sets them).
  let rMean = 0;
  for (let i = 0; i < m; i++) rMean += batch.ret[i] as number;
  rMean /= Math.max(1, m);
  let rVar = 0;
  for (let i = 0; i < m; i++) rVar += ((batch.ret[i] as number) - rMean) ** 2;
  const rStd = Math.sqrt(rVar / Math.max(1, m)) + 1e-12;
  const vn = state.valueNorm;
  if (state.iteration === 0) {
    vn.mean = rMean;
    vn.std = rStd;
  }

  const bs = Math.min(cfg.minibatch, m);
  const wsA = actor.createWorkspace(bs);
  const wsC = critic.createWorkspace(bs);
  const wsR = refNet ? refNet.createWorkspace(bs) : null;
  const q = new Float64Array(3);
  const xb = new Float64Array(bs * POLICY_FEATURES);
  const dA = new Float64Array(bs * 3);
  const dC = new Float64Array(bs);
  const gA = new Float64Array(actor.params.length);
  const gC = new Float64Array(critic.params.length);
  const p = new Float64Array(3);
  let sumPolicy = 0;
  let sumValue = 0;
  let sumEntropy = 0;
  let sumKl = 0;
  let sumClip = 0;
  let sumKlRef = 0;
  let count = 0;
  const epochs = criticOnly ? cfg.criticWarmupEpochs : cfg.epochs;

  for (let epoch = 0; epoch < epochs; epoch++) {
    const perm = rng.permutation(m);
    for (let i = 0; i + bs <= m; i += bs) {
      for (let b = 0; b < bs; b++) {
        const r = perm[i + b] as number;
        for (let j = 0; j < POLICY_FEATURES; j++) {
          xb[b * POLICY_FEATURES + j] = batch.features[r * POLICY_FEATURES + j] as number;
        }
      }
      // Critic.
      const v = critic.forwardWs(wsC, xb, bs);
      let vLoss = 0;
      for (let b = 0; b < bs; b++) {
        const r = perm[i + b] as number;
        const target = ((batch.ret[r] as number) - vn.mean) / vn.std;
        const e = (v[b] as number) - target;
        vLoss += 0.5 * e * e;
        dC[b] = Math.max(-1, Math.min(1, e)) / bs;
      }
      gC.fill(0);
      critic.backward(wsC, dC, bs, gC);
      clipGradNorm(gC, cfg.maxGradNorm);
      adamStep(critic.params, gC, state.adamCritic, cfg.criticAdam);
      sumValue += vLoss / bs;

      // Actor.
      const out = actor.forwardWs(wsA, xb, bs);
      const outRef = refNet && wsR ? refNet.forwardWs(wsR, xb, bs) : null;
      let pLoss = 0;
      let ent = 0;
      let kl = 0;
      let klRef = 0;
      let clipped = 0;
      for (let b = 0; b < bs; b++) {
        const r = perm[i + b] as number;
        const a = batch.actions[r] as number;
        const advN = ((batch.adv[r] as number) - mean) / advStd;
        softmax3(out, b * 3, p);
        const logp = Math.log(Math.max(p[a] as number, 1e-12));
        const ratio = Math.exp(logp - (batch.logp[r] as number));
        const lo = 1 - cfg.clip;
        const hi = 1 + cfg.clip;
        const surr1 = ratio * advN;
        const surr2 = Math.max(lo, Math.min(hi, ratio)) * advN;
        pLoss += -Math.min(surr1, surr2);
        kl += (batch.logp[r] as number) - logp;
        const active = !((advN > 0 && ratio > hi) || (advN < 0 && ratio < lo));
        if (!active) clipped++;
        let h = 0;
        for (let k = 0; k < 3; k++)
          h -= (p[k] as number) * Math.log(Math.max(p[k] as number, 1e-12));
        ent += h;
        // KL(π ‖ π_ref) of this state and its gradient w.r.t. the logits: p_k (log p_k − log q_k − KL).
        let klState = 0;
        if (outRef) {
          softmax3(outRef, b * 3, q);
          for (let k = 0; k < 3; k++) {
            klState +=
              (p[k] as number) *
              (Math.log(Math.max(p[k] as number, 1e-12)) -
                Math.log(Math.max(q[k] as number, 1e-12)));
          }
          klRef += klState;
        }
        for (let k = 0; k < 3; k++) {
          const pk = p[k] as number;
          const dlogp = (k === a ? 1 : 0) - pk;
          let g = active ? -advN * ratio * dlogp : 0;
          g += cfg.entropyCoef * pk * (Math.log(Math.max(pk, 1e-12)) + h);
          if (outRef) {
            g +=
              cfg.klCoef *
              pk *
              (Math.log(Math.max(pk, 1e-12)) - Math.log(Math.max(q[k] as number, 1e-12)) - klState);
          }
          dA[b * 3 + k] = criticOnly ? 0 : g / bs;
        }
      }
      if (!criticOnly) {
        gA.fill(0);
        actor.backward(wsA, dA, bs, gA);
        clipGradNorm(gA, cfg.maxGradNorm);
        adamStep(actor.params, gA, state.adamActor, actorAdam);
      }
      sumKlRef += klRef / bs;
      sumPolicy += pLoss / bs;
      sumEntropy += ent / bs;
      sumKl += kl / bs;
      sumClip += clipped / bs;
      count++;
    }
  }
  state.actor = actor.params;
  state.critic = critic.params;
  // Update the value normaliser for the next iteration (EMA).
  vn.mean = 0.8 * vn.mean + 0.2 * rMean;
  vn.std = 0.8 * vn.std + 0.2 * rStd;
  state.rng = rng.state();
  const c = Math.max(1, count);
  return {
    policyLoss: sumPolicy / c,
    valueLoss: sumValue / c,
    entropy: sumEntropy / c,
    approxKl: sumKl / c,
    clipFraction: sumClip / c,
    klRef: sumKlRef / c,
  };
}

/** Task seeds of an iteration (derived from the trainer RNG, so resumable and parallelisable). */
export function iterationSeeds(state: PpoState): number[] {
  return Array.from(
    { length: state.config.tasksPerIteration },
    (_, i) => (state.config.seed * 1_000_003 + state.iteration * 9973 + i * 131 + 7) >>> 0,
  );
}

/** Records the stats of an iteration into the curves and advances counters. */
export function recordIteration(
  state: PpoState,
  batch: RolloutBatch,
  upd: Record<string, number>,
): void {
  const st = batch.stats;
  const n = Math.max(1, st.length);
  const avg = (f: (s: (typeof st)[number]) => number): number =>
    st.reduce((a, s) => a + f(s), 0) / n;
  state.curves.trainReturn?.push(avg((s) => s.trainReturn));
  state.curves.meanL2Percent?.push(avg((s) => s.meanL2) * 100);
  state.curves.costRatio?.push(avg((s) => s.cost));
  state.curves.entropy?.push(upd.entropy as number);
  state.curves.policyLoss?.push(upd.policyLoss as number);
  state.curves.valueLoss?.push(upd.valueLoss as number);
  state.curves.approxKl?.push(upd.approxKl as number);
  state.curves.clipFraction?.push(upd.clipFraction as number);
  state.curves.klRef?.push((upd.klRef as number | undefined) ?? 0);
  state.episodes += st.length;
  state.cellDecisions += st.reduce((a, s) => a + s.cellDecisions, 0);
  state.iteration += 1;
  if (state.iteration >= state.config.iterations) state.done = true;
}

/** One full iteration in-process: roll out, update, record. */
export function ppoIteration(state: PpoState): Record<string, number> {
  if (state.config.warmStart.enabled && !state.warmStartDone) warmStart(state);
  const batch = collectRollouts(state.config, state, iterationSeeds(state));
  const upd = ppoUpdate(state, batch, state.iteration < state.config.criticWarmupIterations);
  recordIteration(state, batch, upd);
  return upd;
}

export function ppoRun(state: PpoState, iterations: number): PpoState {
  for (let i = 0; i < iterations && !state.done; i++) ppoIteration(state);
  return state;
}

// ───────────────────────────── evaluation + export ─────────────────────────────

export interface PpoEvaluation {
  rows: EvalRow[];
  summary: Record<string, number>;
}

/** Greedy evaluation on the thesis tasks A–D (default k parameters) in the *production* geometry. */
export function evaluatePpo(
  actor: Mlp,
  cfg: PpoConfig,
  env: EnvConfig = PRODUCTION_ENV,
  residualMargin = 0,
): PpoEvaluation {
  const model: MlModelFile = {
    format: MODEL_FORMAT,
    version: MODEL_VERSION,
    kind: "rl-policy",
    name: "eval",
    networks: { actor: packNetwork(actor) },
    preprocessing: { extra: { residualMargin } },
    training: {
      seed: 0,
      profile: "eval",
      source: "eval",
      samples: 0,
      iterations: 0,
      hyperparameters: {},
      metrics: {},
      curves: {},
      notes: [],
    },
  };
  const controller = new PPOPolicyController(model);
  const specs = (["A", "B", "C", "D"] as const).map((profile) => ({
    label: profile,
    spec: thesisTaskSpec(profile, env),
  }));
  const rows = evaluateOnSpecs(specs, controller, cfg.reward);
  const mean = (variant: EvalRow["variant"], key: keyof EvalRow): number => {
    const sel = rows.filter((r) => r.variant === variant);
    return sel.reduce((a, r) => a + (r[key] as number), 0) / Math.max(1, sel.length);
  };
  const summary: Record<string, number> = {};
  for (const [tag, variant] of [
    ["policy", "adaptive-controller"],
    ["heuristic", "adaptive-heuristic"],
    ["coarse", "coarse"],
  ] as const) {
    summary[`${tag}MeanReward`] = mean(variant, "reward");
    summary[`${tag}L2Percent`] = mean(variant, "l2Percent");
    summary[`${tag}CostRatio`] = mean(variant, "costRatio");
    summary[`${tag}Nx`] = mean(variant, "Nx");
  }
  return { rows, summary };
}

export function exportPpoModel(
  state: PpoState,
  name: string,
  evaluation: PpoEvaluation,
  profile: string,
): MlModelFile {
  const { actor, critic } = nets(state);
  const c = state.curves;
  const curves: Record<string, number[]> = {};
  for (const k of CURVES) curves[k] = thinCurve(c[k] ?? []);
  return {
    format: MODEL_FORMAT,
    version: MODEL_VERSION,
    kind: "rl-policy",
    name,
    networks: { actor: packNetwork(actor), critic: packNetwork(critic) },
    preprocessing: {
      extra: {
        featureVersion: POLICY_FEATURE_VERSION,
        featureNames: [...POLICY_FEATURE_NAMES],
        actions: [...POLICY_ACTIONS],
        valueNorm: state.valueNorm,
        env: state.config.env,
        reward: state.config.reward,
        residualMargin: state.residualMargin,
        checkpoints: state.checkpoints,
        ...(state.heldOut ? { heldOut: heldOutSummary(state.heldOut) } : {}),
      },
    },
    training: {
      seed: state.config.seed,
      profile,
      source: "synthetic",
      samples: state.cellDecisions,
      iterations: state.iteration,
      hyperparameters: {
        actorHidden: state.config.actorHidden,
        criticHidden: state.config.criticHidden,
        gamma: state.config.gamma,
        lambda: state.config.lambda,
        clip: state.config.clip,
        entropyCoef: state.config.entropyCoef,
        epochs: state.config.epochs,
        minibatch: state.config.minibatch,
        tasksPerIteration: state.config.tasksPerIteration,
        episodesPerTask: state.config.episodesPerTask,
        warmStart: state.config.warmStart,
        teacher: state.config.teacher,
        sharpen: state.config.sharpen,
        klCoef: state.config.klCoef,
        rewardScale: state.config.rewardScale,
        lrSchedule: state.config.lrSchedule,
        criticWarmupEpochs: state.config.criticWarmupEpochs,
        validation: state.config.validation,
        residualMargins: state.config.residualMargins,
        env: state.config.env,
      },
      metrics: {
        ...evaluation.summary,
        episodes: state.episodes,
        cellDecisions: state.cellDecisions,
        bcAccuracy: (state.curves.bcAccuracy ?? [0])[0] ?? 0,
        residualMargin: state.residualMargin,
        ...(state.heldOut ? heldOutMetrics(state) : {}),
      },
      curves,
      notes: [
        "Evaluation: greedy policy on thesis profiles A–D (default k parameters) in the production P3 geometry (4096-cell reference, 256 base cells, 3 levels, N_t = 1000).",
        "Reward −(α·L2 + β·cost), α = 1, β = 0.1, L2 as a fraction, cost = node-steps / reference node-steps.",
        ...(state.heldOut
          ? [
              `Shipped controller: ${state.heldOut.selected.label} (checkpoint ${state.heldOut.selected.stage} #${state.heldOut.selected.iteration}, chosen on the validation split, never on the test or confirm splits).`,
              `Held-out test split (${state.heldOut.tasks} tasks, disjoint from training and validation tasks): paired reward difference to the heuristic ${fmtCi(state.heldOut.policy.vsHeuristic?.reward)}; ${state.heldOut.beatsHeuristic ? "the 95 % CI is above 0" : "the 95 % CI is not above 0"}.`,
              state.heldOut.confirm
                ? `Confirm split (${state.heldOut.confirm.tasks} tasks, untouched): paired reward difference ${fmtCi(state.heldOut.confirm.policy.vsHeuristic?.reward)}; the policy ${state.heldOut.confirm.beatsHeuristic ? "beats" : "does not beat"} the heuristic with a 95 % CI (the activation gate).`
                : "The confirm split was not evaluated: the policy is not claimed to beat the heuristic.",
            ]
          : []),
      ],
    },
  };
}

const fmtCi = (d: { mean: number; ci95: [number, number] } | undefined): string =>
  d
    ? `${d.mean.toExponential(2)} (95 % CI ${d.ci95[0].toExponential(2)} … ${d.ci95[1].toExponential(2)})`
    : "n/a";

/** Per-task rows dropped: the summary that travels with the model file. */
function heldOutSummary(h: HeldOutReport): unknown {
  const strip = (c: ControllerReport): Omit<ControllerReport, "perTask"> => {
    const { perTask: _drop, ...rest } = c;
    return rest;
  };
  return {
    split: h.split,
    tasks: h.tasks,
    policy: strip(h.policy),
    heuristic: strip(h.heuristic),
    coarse: strip(h.coarse),
    selected: h.selected,
    beatsHeuristic: h.beatsHeuristic,
    confirm: h.confirm
      ? {
          tasks: h.confirm.tasks,
          policy: strip(h.confirm.policy),
          heuristic: strip(h.confirm.heuristic),
          coarse: strip(h.confirm.coarse),
          beatsHeuristic: h.confirm.beatsHeuristic,
        }
      : null,
  };
}

function confirmMetrics(h: HeldOutReport): Record<string, number> {
  const c = h.confirm;
  const d = c?.policy.vsHeuristic?.reward;
  return {
    confirmTasks: c?.tasks ?? 0,
    confirmPolicyReward: c?.policy.reward.mean ?? 0,
    confirmHeuristicReward: c?.heuristic.reward.mean ?? 0,
    confirmDeltaReward: d?.mean ?? 0,
    confirmDeltaCiLo: d?.ci95[0] ?? 0,
    confirmDeltaCiHi: d?.ci95[1] ?? 0,
    confirmWinRate: d?.winRate ?? 0,
  };
}

/** Flat numeric metrics of the held-out report (the registry card and the ML/RL page read these). */
function heldOutMetrics(state: PpoState): Record<string, number> {
  const h = state.heldOut as HeldOutReport;
  const d = h.policy.vsHeuristic?.reward;
  return {
    heldOutTasks: h.tasks,
    heldOutPolicyReward: h.policy.reward.mean,
    heldOutPolicyRewardCiLo: h.policy.reward.ci95[0],
    heldOutPolicyRewardCiHi: h.policy.reward.ci95[1],
    heldOutHeuristicReward: h.heuristic.reward.mean,
    heldOutHeuristicRewardCiLo: h.heuristic.reward.ci95[0],
    heldOutHeuristicRewardCiHi: h.heuristic.reward.ci95[1],
    heldOutDeltaReward: d?.mean ?? 0,
    heldOutDeltaCiLo: d?.ci95[0] ?? 0,
    heldOutDeltaCiHi: d?.ci95[1] ?? 0,
    heldOutWinRate: d?.winRate ?? 0,
    heldOutPolicyL2Percent: h.policy.l2Percent.mean,
    heldOutHeuristicL2Percent: h.heuristic.l2Percent.mean,
    heldOutPolicyNodeStepRatio: h.policy.nodeStepRatio.mean,
    heldOutHeuristicNodeStepRatio: h.heuristic.nodeStepRatio.mean,
    heldOutPolicyMeanNodes: h.policy.meanNodes.mean,
    heldOutHeuristicMeanNodes: h.heuristic.meanNodes.mean,
    testBeatsHeuristic: h.beatsHeuristic ? 1 : 0,
    // The activation gate: the 95 % CI of the paired reward difference on the untouched `confirm` split is above 0.
    beatsHeuristic: h.confirm?.beatsHeuristic ? 1 : 0,
    ...confirmMetrics(h),
    selectedIteration: h.selected.iteration,
    validationReward: h.selected.validationReward,
    validationDelta: h.selected.validationDelta,
  };
}

// ───────────────────────────── (de)serialization ─────────────────────────────

type Json = Record<string, unknown>;

export function serializePpo(s: PpoState): Json {
  return {
    ...s,
    actor: encodeF64(s.actor),
    critic: encodeF64(s.critic),
    adamActor: { t: s.adamActor.t, m: encodeF64(s.adamActor.m), v: encodeF64(s.adamActor.v) },
    adamCritic: { t: s.adamCritic.t, m: encodeF64(s.adamCritic.m), v: encodeF64(s.adamCritic.v) },
    refActor: s.refActor ? encodeF64(s.refActor) : null,
    best: s.best ? { ...s.best, actor: encodeF64(s.best.actor) } : null,
  };
}

export function deserializePpo(j: Json): PpoState {
  const a = j.adamActor as { t: number; m: string; v: string };
  const c = j.adamCritic as { t: number; m: string; v: string };
  return {
    ...(j as unknown as PpoState),
    actor: decodeF64(j.actor as string),
    critic: decodeF64(j.critic as string),
    adamActor: { t: a.t, m: decodeF64(a.m), v: decodeF64(a.v) },
    adamCritic: { t: c.t, m: decodeF64(c.m), v: decodeF64(c.v) },
    refActor: typeof j.refActor === "string" ? decodeF64(j.refActor) : null,
    best: j.best
      ? {
          ...(j.best as unknown as Checkpoint),
          actor: decodeF64((j.best as { actor: string }).actor),
        }
      : null,
    daggerRound: (j.daggerRound as number | undefined) ?? 0,
    valHeuristic: (j.valHeuristic as number[] | null | undefined) ?? null,
    checkpoints: (j.checkpoints as CheckpointRecord[] | undefined) ?? [],
    residualMargin: (j.residualMargin as number | undefined) ?? 0,
    heldOut: (j.heldOut as HeldOutReport | null | undefined) ?? null,
  };
}

/** Convenience: finalize a trained state into a model file with the production-geometry evaluation. */
export function finalizePpo(state: PpoState, name: string, profile: string): MlModelFile {
  const { actor } = nets(state);
  const evaluation = evaluatePpo(actor, state.config, PRODUCTION_ENV, state.residualMargin);
  return exportPpoModel(state, name, evaluation, profile);
}
