/**
 * RL environment for the PPO Δx agent: the **production P3 solver** (`runP3`, adaptive variant)
 * with the policy plugged in through the `DxController` interface — no re-implementation of the
 * numerics. This module adds only the bookkeeping around it:
 *
 *  - task sampling (profiles A–D with randomised k parameters, thesis 4.3);
 *  - reference trajectories (the 4096-cell run, observed at every re-mesh time);
 *  - the rollout recorder: one decision step = one controller call, the "agents" are the cells
 *    (parameter sharing), each with a local reward obtained by distributing the global step
 *    reward  R_k = −(α·w_k·‖u − u_ref‖/‖u_ref‖ + β·cost_k)  over the cells in proportion to their
 *    share of the squared error and of the node-steps, so Σᵢ rᵢ = R_k exactly (SPEC §5.2);
 *  - GAE(λ) along cell lineages (a cell's successor is the next-step cell containing its centre).
 *
 * Reward units (our choice, DEVIATIONS.md): err is the *relative* L2 error as a fraction (not
 * percent), `cost = node-steps / reference node-steps`, w_k = Δt_k/T, α = 1, β = 0.1.
 */
import { fieldErrors } from "../metrics/index.ts";
import { type ProblemSpecOf, ProblemSpecSchema } from "../problems.ts";
import type { CellAction, DxController, MeshState } from "../solvers/controller.ts";
import { HeuristicDxController } from "../solvers/controller.ts";
import { compareP3, P3_FINAL_SERIES, p3Pulse, runP3 } from "../solvers/p3.ts";
import { decodeF32, encodeF32 } from "./codec.ts";
import type { Mlp } from "./mlp.ts";
import { POLICY_ACTIONS, POLICY_FEATURES, policyFeatures, softmax3 } from "./policy.ts";
import type { Rng } from "./rng.ts";

// ───────────────────────────── configuration ─────────────────────────────

/** Environment geometry; the defaults equal the P3 defaults of `ams solve P3` (thesis 4.3). */
export interface EnvConfig {
  steps: number;
  referenceNodes: number;
  coarseNodes: number;
  levels: number;
  remeshEvery: number;
}

export const PRODUCTION_ENV: EnvConfig = {
  steps: 1000,
  referenceNodes: 4096,
  coarseNodes: 256,
  levels: 3,
  remeshEvery: 10,
};

export interface RewardWeights {
  alpha: number;
  beta: number;
}
export const DEFAULT_REWARD: RewardWeights = { alpha: 1, beta: 0.1 };

/** Randomised P3 task: profile + the k(x) parameters varied during training. */
export interface P3Task {
  profile: "A" | "B" | "C" | "D";
  contrast: number;
  amplitude: number;
  seed: number;
  kScale: number;
  sigma: number;
  pulseWidth: number;
}

export function sampleTask(
  rng: Rng,
  profiles: readonly P3Task["profile"][] = ["A", "B", "C", "D"],
): P3Task {
  return {
    profile: rng.pick(profiles),
    contrast: rng.logUniform(3, 30),
    amplitude: rng.uniform(0.3, 0.95),
    seed: 1 + rng.int(100000),
    kScale: rng.logUniform(2.5e-6, 1e-5),
    sigma: rng.uniform(0.4, 1.0),
    pulseWidth: rng.uniform(0.004, 0.008),
  };
}

export function taskSpec(task: P3Task, env: EnvConfig): ProblemSpecOf<"P3"> {
  return ProblemSpecSchema.parse({
    problem: "P3",
    params: {
      profile: task.profile,
      contrast: task.contrast,
      amplitude: task.amplitude,
      seed: task.seed,
      kScale: task.kScale,
      noise: { sigma: task.sigma },
      pulse: { width: task.pulseWidth },
      referenceNodes: env.referenceNodes,
      coarseNodes: env.coarseNodes,
      steps: env.steps,
      adaptive: { levels: env.levels, remeshEvery: env.remeshEvery },
    },
  }) as ProblemSpecOf<"P3">;
}

/** The standard thesis tasks: profiles A–D with the default P3 parameters (as `ams experiment t4.3`). */
export function thesisTaskSpec(profile: P3Task["profile"], env: EnvConfig): ProblemSpecOf<"P3"> {
  return ProblemSpecSchema.parse({
    problem: "P3",
    params: {
      profile,
      referenceNodes: env.referenceNodes,
      coarseNodes: env.coarseNodes,
      steps: env.steps,
      adaptive: { levels: env.levels, remeshEvery: env.remeshEvery },
    },
  }) as ProblemSpecOf<"P3">;
}

// ───────────────────────────── reference ─────────────────────────────

export interface Reference {
  /** Reference node coordinates. */
  x: Float64Array;
  /** Snapshot times (every `remeshEvery` steps, then T). */
  times: number[];
  /** Node values at each snapshot time. */
  u: Float64Array[];
  /** Σ u² at each snapshot (for the relative L2 norm). */
  norm2: number[];
  /** The initial condition on the reference nodes (the state at t = 0, which has no snapshot) and its Σ u². */
  u0: Float64Array;
  norm2_0: number;
  /** Total node-steps of the reference run. */
  nodeSteps: number;
  dt: number;
}

export function computeReference(spec: ProblemSpecOf<"P3">, env: EnvConfig): Reference {
  const p = spec.params;
  const dt = p.T / p.steps;
  const times: number[] = [];
  for (let k = 1; k * env.remeshEvery < p.steps; k++) times.push(k * env.remeshEvery * dt);
  times.push(p.T);
  const u: Float64Array[] = [];
  const norm2: number[] = [];
  let x = new Float64Array(0);
  const result = runP3(
    spec,
    "reference",
    {},
    {
      snapshots: times.slice(0, -1),
      onSnapshot: (_t, nodeX, nodeU) => {
        x = nodeX.slice();
        u.push(nodeU.slice());
        let s = 0;
        for (let i = 0; i < nodeU.length; i++) s += (nodeU[i] as number) ** 2;
        norm2.push(s);
      },
    },
  );
  // t = 0: the analytic pulse with homogeneous Dirichlet ends (as the solver initialises it).
  const u0 = new Float64Array(x.length);
  let norm2_0 = 0;
  for (let i = 1; i < x.length - 1; i++) {
    u0[i] = p3Pulse(p, x[i] as number);
    norm2_0 += (u0[i] as number) ** 2;
  }
  return { x, times, u, norm2, u0, norm2_0, nodeSteps: result.scalars.nodeSteps as number, dt };
}

/** Index of the snapshot belonging to time `t` (decisions happen at multiples of `every·dt`). */
export function snapshotIndex(ref: Reference, t: number, every: number): number {
  const k = Math.round(t / (every * ref.dt)) - 1;
  return Math.max(0, Math.min(ref.times.length - 1, k));
}

// ───────────────────────────── rollouts ─────────────────────────────

interface StepRecord {
  t: number;
  nodeSteps: number;
  n: number;
  x0: Float64Array;
  x1: Float64Array;
  features: Float32Array;
  actions: Uint8Array;
  logp: Float32Array;
  values: Float64Array;
  reward: Float64Array;
  succ: Int32Array;
  /** Set when the interval after this decision is closed: relative L2 at its end, Δt/T, node-step cost. */
  relL2: number;
  weight: number;
  intervalCost: number;
}

export interface EpisodeStats {
  /** −(α·time-averaged relative L2 + β·cost) — the quantity the policy maximises. */
  trainReturn: number;
  /** Time-averaged relative L2 error (fraction). */
  meanL2: number;
  /** Relative L2 at T (fraction). */
  finalL2: number;
  /** node-steps / reference node-steps. */
  cost: number;
  decisions: number;
  cellDecisions: number;
}

/** Sub-sampled training batch (all arrays row-major, float32). */
export interface RolloutBatch {
  m: number;
  features: Float32Array;
  actions: Uint8Array;
  logp: Float32Array;
  adv: Float32Array;
  ret: Float32Array;
  stats: EpisodeStats[];
}

export interface ValueNorm {
  mean: number;
  std: number;
}

export interface RolloutOptions {
  gamma: number;
  lambda: number;
  reward: RewardWeights;
  /** Cells kept per episode for the update (uniform sub-sample). */
  samplesPerEpisode: number;
  valueNorm: ValueNorm;
  /** Multiplies the per-cell rewards before GAE (they are ~1e-7; the reported returns stay unscaled). */
  rewardScale?: number;
}

/** The recording controller: a policy acting in the production P3 solver. */
export class RolloutController implements DxController {
  readonly id = "ppo-rollout";
  readonly steps: StepRecord[] = [];
  private buf: Float64Array = new Float64Array(0);
  private readonly probs = new Float64Array(3);
  private readonly actorWs = new Map<number, ReturnType<Mlp["createWorkspace"]>>();
  private readonly criticWs = new Map<number, ReturnType<Mlp["createWorkspace"]>>();

  constructor(
    private readonly actor: Mlp,
    private readonly critic: Mlp,
    private readonly ref: Reference,
    private readonly env: EnvConfig,
    private readonly opt: RolloutOptions,
    private readonly rng: Rng,
    private readonly T: number,
  ) {}

  private ws(cache: Map<number, ReturnType<Mlp["createWorkspace"]>>, net: Mlp, n: number) {
    // Workspaces are sized to the next power of two so re-meshing does not reallocate every call.
    const cap = 2 ** Math.ceil(Math.log2(Math.max(8, n)));
    let w = cache.get(cap);
    if (!w) {
      w = net.createWorkspace(cap);
      cache.set(cap, w);
    }
    return w;
  }

  decide(state: MeshState): readonly CellAction[] {
    const n = state.cells.length;
    const prev = this.steps[this.steps.length - 1];
    if (prev && state.nodeX && state.nodeU) {
      this.finalize(prev, state.t, state.nodeSteps, state.nodeX, state.nodeU);
    }
    this.buf = policyFeatures(state, this.buf);
    const aOut = this.actor.forwardWs(this.ws(this.actorWs, this.actor, n), this.buf, n);
    const vOut = this.critic.forwardWs(this.ws(this.criticWs, this.critic, n), this.buf, n);
    const rec: StepRecord = {
      t: state.t,
      nodeSteps: state.nodeSteps,
      n,
      x0: new Float64Array(n),
      x1: new Float64Array(n),
      features: Float32Array.from(this.buf.subarray(0, n * POLICY_FEATURES)),
      actions: new Uint8Array(n),
      logp: new Float32Array(n),
      values: new Float64Array(n),
      reward: new Float64Array(n),
      succ: new Int32Array(n).fill(-1),
      relL2: 0,
      weight: 0,
      intervalCost: 0,
    };
    const out: CellAction[] = new Array(n);
    const p = this.probs;
    const { mean, std } = this.opt.valueNorm;
    for (let i = 0; i < n; i++) {
      const c = state.cells[i];
      if (!c) continue;
      rec.x0[i] = c.x0;
      rec.x1[i] = c.x1;
      softmax3(aOut, i * 3, p);
      const u = this.rng.next();
      const k = u < (p[0] as number) ? 0 : u < (p[0] as number) + (p[1] as number) ? 1 : 2;
      rec.actions[i] = k;
      rec.logp[i] = Math.log(Math.max(p[k] as number, 1e-12));
      rec.values[i] = (vOut[i] as number) * std + mean;
      out[i] = POLICY_ACTIONS[k] as CellAction;
    }
    this.steps.push(rec);
    return out;
  }

  /** Closes the interval that followed `prev`: local rewards and the lineage successor map. */
  finalize(
    prev: StepRecord,
    t1: number,
    nodeSteps1: number,
    nx: Float64Array,
    nu: Float64Array,
  ): void {
    const { ref, env, opt } = this;
    const nNew = nx.length - 1;
    const n = prev.n;
    const dtInterval = Math.max(0, t1 - prev.t);
    const weight = this.T > 0 ? dtInterval / this.T : 0;
    // Cost is normalised by the *production* reference (4097 nodes × N_t) in every geometry, so a
    // cheaper training environment keeps the same error/cost trade-off as the thesis task.
    const costNorm = (PRODUCTION_ENV.referenceNodes + 1) * env.steps;
    const intervalCost = Math.max(0, nodeSteps1 - prev.nodeSteps) / costNorm;

    // Successor map: the new cell containing each old cell's centre (both meshes are sorted).
    let q = 0;
    for (let i = 0; i < n; i++) {
      const centre = 0.5 * ((prev.x0[i] as number) + (prev.x1[i] as number));
      while (q < nNew - 1 && (nx[q + 1] as number) <= centre) q++;
      prev.succ[i] = q;
    }

    // Cost share of old cell i: Σ over new cells of overlap/dx, normalised by the new cell count.
    const costShare = new Float64Array(n);
    {
      let i = 0;
      for (let j = 0; j < nNew; j++) {
        const a = nx[j] as number;
        const b = nx[j + 1] as number;
        const dx = b - a;
        while (i > 0 && (prev.x0[i] as number) > a) i--;
        for (let k = i; k < n && (prev.x0[k] as number) < b; k++) {
          const lo = Math.max(a, prev.x0[k] as number);
          const hi = Math.min(b, prev.x1[k] as number);
          if (hi > lo) costShare[k] = (costShare[k] as number) + (hi - lo) / dx;
          if ((prev.x1[k] as number) <= a) i = k;
        }
      }
    }

    // Local squared error against the reference snapshot at t1.
    const err2 = new Float64Array(n);
    let totalErr2 = 0;
    let norm2 = 1;
    if (weight > 0) {
      const si = snapshotIndex(ref, t1, env.remeshEvery);
      const uRef = ref.u[si] as Float64Array;
      norm2 = Math.max(ref.norm2[si] as number, 1e-300);
      let cellIdx = 0;
      let seg = 0; // new-mesh segment for interpolation
      for (let j = 0; j < ref.x.length; j++) {
        const xr = ref.x[j] as number;
        while (cellIdx < n - 1 && xr >= (prev.x1[cellIdx] as number)) cellIdx++;
        while (seg < nNew - 1 && xr > (nx[seg + 1] as number)) seg++;
        const a = nx[seg] as number;
        const b = nx[seg + 1] as number;
        const f = b > a ? (xr - a) / (b - a) : 0;
        const ui = (nu[seg] as number) * (1 - f) + (nu[seg + 1] as number) * f;
        const e = ui - (uRef[j] as number);
        err2[cellIdx] = (err2[cellIdx] as number) + e * e;
        totalErr2 += e * e;
      }
    }
    const relL2 = Math.sqrt(totalErr2 / norm2);
    const errTerm = opt.reward.alpha * weight * relL2;
    for (let i = 0; i < n; i++) {
      const eShare = totalErr2 > 0 ? (err2[i] as number) / totalErr2 : 0;
      const cShare = (costShare[i] as number) / Math.max(1, nNew);
      prev.reward[i] = -(errTerm * eShare + opt.reward.beta * intervalCost * cShare);
    }
    prev.relL2 = relL2;
    prev.weight = weight;
    prev.intervalCost = intervalCost;
  }

  /** Closes the last interval with the final solution; returns the sub-sampled batch + stats. */
  finish(
    finalX: Float64Array,
    finalU: Float64Array,
    totalNodeSteps: number,
    rng: Rng,
  ): RolloutBatch {
    const { opt } = this;
    const last = this.steps[this.steps.length - 1];
    if (last) this.finalize(last, this.T, totalNodeSteps, finalX, finalU);
    // GAE(λ) backward along lineages.
    const adv: Float64Array[] = this.steps.map((s) => new Float64Array(s.n));
    for (let k = this.steps.length - 1; k >= 0; k--) {
      const s = this.steps[k] as StepRecord;
      const next = this.steps[k + 1];
      const nextAdv = adv[k + 1];
      const a = adv[k] as Float64Array;
      for (let i = 0; i < s.n; i++) {
        const si = s.succ[i] as number;
        const hasNext = next !== undefined && nextAdv !== undefined && si >= 0 && si < next.n;
        const vNext = hasNext ? ((next as StepRecord).values[si] as number) : 0;
        const aNext = hasNext ? ((nextAdv as Float64Array)[si] as number) : 0;
        const delta =
          (s.reward[i] as number) * (opt.rewardScale ?? 1) +
          opt.gamma * vNext -
          (s.values[i] as number);
        a[i] = delta + opt.gamma * opt.lambda * aNext;
      }
    }
    // Episode statistics.
    let trainReturn = 0;
    let meanL2 = 0;
    let cost = 0;
    let finalL2 = 0;
    for (const s of this.steps) {
      let r = 0;
      for (let i = 0; i < s.n; i++) r += s.reward[i] as number;
      trainReturn += r;
      meanL2 += s.weight * s.relL2;
      cost += s.intervalCost;
    }
    finalL2 = last?.relL2 ?? 0;
    // Uniform sub-sample of (step, cell) pairs.
    let total = 0;
    for (const s of this.steps) total += s.n;
    const m = Math.min(opt.samplesPerEpisode, total);
    const features = new Float32Array(m * POLICY_FEATURES);
    const actions = new Uint8Array(m);
    const logp = new Float32Array(m);
    const advOut = new Float32Array(m);
    const retOut = new Float32Array(m);
    const offsets: number[] = [];
    let acc = 0;
    for (const s of this.steps) {
      offsets.push(acc);
      acc += s.n;
    }
    const pick = new Set<number>();
    while (pick.size < m) pick.add(rng.int(total));
    let row = 0;
    for (const g of pick) {
      let k = offsets.length - 1;
      while ((offsets[k] as number) > g) k--;
      const s = this.steps[k] as StepRecord;
      const i = g - (offsets[k] as number);
      features.set(
        s.features.subarray(i * POLICY_FEATURES, (i + 1) * POLICY_FEATURES),
        row * POLICY_FEATURES,
      );
      actions[row] = s.actions[i] as number;
      logp[row] = s.logp[i] as number;
      const a = (adv[k] as Float64Array)[i] as number;
      advOut[row] = a;
      retOut[row] = a + (s.values[i] as number);
      row++;
    }
    return {
      m,
      features,
      actions,
      logp,
      adv: advOut,
      ret: retOut,
      stats: [
        {
          trainReturn,
          meanL2,
          finalL2,
          cost,
          decisions: this.steps.length,
          cellDecisions: total,
        },
      ],
    };
  }
}

/** Runs one stochastic episode of `spec` with the given networks; the reference is reused. */
export function runEpisode(
  actor: Mlp,
  critic: Mlp,
  spec: ProblemSpecOf<"P3">,
  ref: Reference,
  env: EnvConfig,
  opt: RolloutOptions,
  rng: Rng,
): RolloutBatch {
  const controller = new RolloutController(
    actor,
    critic,
    ref,
    env,
    opt,
    rng.fork(1),
    spec.params.T,
  );
  const result = runP3(spec, "adaptive", {}, { controller });
  const series = result.series.find((s) => s.name === P3_FINAL_SERIES);
  if (!series) throw new Error("P3 result without final profile");
  return controller.finish(
    Float64Array.from(series.x),
    Float64Array.from(series.y),
    result.scalars.nodeSteps as number,
    rng.fork(2),
  );
}

export function mergeBatches(parts: readonly RolloutBatch[]): RolloutBatch {
  let m = 0;
  for (const p of parts) m += p.m;
  const features = new Float32Array(m * POLICY_FEATURES);
  const actions = new Uint8Array(m);
  const logp = new Float32Array(m);
  const adv = new Float32Array(m);
  const ret = new Float32Array(m);
  let row = 0;
  const stats: EpisodeStats[] = [];
  for (const p of parts) {
    features.set(p.features, row * POLICY_FEATURES);
    actions.set(p.actions, row);
    logp.set(p.logp, row);
    adv.set(p.adv, row);
    ret.set(p.ret, row);
    row += p.m;
    stats.push(...p.stats);
  }
  return { m, features, actions, logp, adv, ret, stats };
}

// ───────────────────────────── imitation data (warm start) ─────────────────────────────

/** Records (features, heuristic action) pairs from episodes controlled by the heuristic. */
export class ImitationController implements DxController {
  readonly id = "heuristic(recording)";
  features: number[][] = [];
  actions: number[] = [];
  private readonly heuristic = new HeuristicDxController(["gradient", "jump", "flux"]);
  private buf: Float64Array = new Float64Array(0);

  constructor(
    private readonly rng: Rng,
    private readonly perDecision: number,
  ) {}

  decide(state: MeshState): readonly CellAction[] {
    const acts = this.heuristic.decide(state);
    this.buf = policyFeatures(state, this.buf);
    const n = state.cells.length;
    const take = Math.min(n, this.perDecision);
    for (let t = 0; t < take; t++) {
      const i = take === n ? t : this.rng.int(n);
      this.features.push(
        Array.from(this.buf.subarray(i * POLICY_FEATURES, (i + 1) * POLICY_FEATURES)),
      );
      this.actions.push(POLICY_ACTIONS.indexOf(acts[i] as CellAction));
    }
    return acts;
  }
}

// ───────────────────────────── evaluation ─────────────────────────────

export interface EvalRow {
  profile: string;
  variant: "reference" | "coarse" | "adaptive-heuristic" | "adaptive-controller";
  nodes: number;
  Nx: number;
  nodeSteps: number;
  costRatio: number;
  l2Percent: number;
  maxPercent: number;
  /** −(α·L2 + β·cost) with L2 as a fraction (the t4.3 `meanReward`). */
  reward: number;
}

/** Evaluates a controller on the given specs against reference / coarse / heuristic baselines. */
export function evaluateOnSpecs(
  specs: ReadonlyArray<{ label: string; spec: ProblemSpecOf<"P3"> }>,
  controller: DxController | undefined,
  reward: RewardWeights = DEFAULT_REWARD,
): EvalRow[] {
  const rows: EvalRow[] = [];
  for (const { label, spec } of specs) {
    const ref = runP3(spec, "reference", {});
    const refSteps = ref.scalars.nodeSteps as number;
    const add = (variant: EvalRow["variant"], r: ReturnType<typeof runP3>) => {
      const c = variant === "reference" ? null : compareP3(ref, r);
      const l2 = c ? c.l2Percent : 0;
      const cost = (r.scalars.nodeSteps as number) / refSteps;
      rows.push({
        profile: label,
        variant,
        nodes: r.scalars.nodes as number,
        Nx: r.scalars.Nx as number,
        nodeSteps: r.scalars.nodeSteps as number,
        costRatio: cost === 0 ? 0 : 1 / cost,
        l2Percent: l2,
        maxPercent: c ? c.maxPercent : 0,
        reward: -(reward.alpha * (l2 / 100) + reward.beta * cost),
      });
    };
    add("reference", ref);
    add("coarse", runP3(spec, "coarse", {}));
    add("adaptive-heuristic", runP3(spec, "adaptive", {}));
    if (controller) add("adaptive-controller", runP3(spec, "adaptive", {}, { controller }));
  }
  return rows;
}

export { fieldErrors };

// ───────────────────────────── (de)serialization of batches ─────────────────────────────

/** JSON form of a rollout batch (float32 base64), for hand-over between Workflow steps via R2. */
export interface RolloutBatchJson {
  m: number;
  features: string;
  actions: string;
  logp: string;
  adv: string;
  ret: string;
  stats: EpisodeStats[];
}

export function rolloutBatchToJson(b: RolloutBatch): RolloutBatchJson {
  return {
    m: b.m,
    features: encodeF32(b.features),
    actions: encodeF32(b.actions),
    logp: encodeF32(b.logp),
    adv: encodeF32(b.adv),
    ret: encodeF32(b.ret),
    stats: b.stats,
  };
}

export function rolloutBatchFromJson(j: RolloutBatchJson): RolloutBatch {
  return {
    m: j.m,
    features: Float32Array.from(decodeF32(j.features)),
    actions: Uint8Array.from(decodeF32(j.actions)),
    logp: Float32Array.from(decodeF32(j.logp)),
    adv: Float32Array.from(decodeF32(j.adv)),
    ret: Float32Array.from(decodeF32(j.ret)),
    stats: j.stats,
  };
}
