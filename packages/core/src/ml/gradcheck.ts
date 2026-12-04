/**
 * Gradient check of the hand-written trainer (M3g). The analytic gradient — `Mlp.backward` fed
 * with the output gradient of a training loss — is compared with central finite differences of the
 * *same* forward code (`Mlp.forwardWs` + the loss function the trainers call) on seeded random
 * networks, inputs and targets:
 *
 *  - the MLP regressors (ML Predictor, cost model, depth sweep): MSE and Huber (`lossAndGrad`) with
 *    every activation (tanh, relu, silu, identity) at 0, 1, 3 and 5 hidden layers;
 *  - the PPO actor (`actorLossAndGrad`): clipped surrogate, entropy bonus and KL(π ‖ π_ref), each
 *    alone and all together with the production coefficients;
 *  - the PPO critic's Huber value loss (`criticLossAndGrad`);
 *  - the cross-entropy of the behaviour-cloning start and the DAgger fit (`classifierLossAndGrad`).
 *
 * Finite differences: the 4-point central stencil
 * f'(θ) ≈ [8(f(θ+h) − f(θ−h)) − (f(θ+2h) − f(θ−2h))] / 12h (truncation error O(h⁴)), for every
 * parameter. The losses have kinks (ReLU at 0, Huber at |e| = δ, the PPO clip at r = 1 ± ε); inputs
 * and targets are resampled until every kink is at least `margin` away from the base point, and
 * every perturbed evaluation is compared with the base point's branch pattern — a crossed kink is
 * counted in `kinkCrossings` instead of silently spoiling the estimate.
 *
 * Error per parameter tensor: max_i |g_i − ĝ_i| / max(|g_i|, |ĝ_i|, floor), where g is analytic,
 * ĝ numeric and floor = `floor` × the largest |gradient entry| of the whole check (entries far
 * below the gradient's scale are judged by their absolute error). Two *controls* — a backward pass
 * with the wrong activation derivative and a gradient scaled by 1 + 10⁻⁵ — must fail the check,
 * which shows it can see errors of that size. Pure TypeScript.
 */
import { DEFAULT_FIT } from "./dagger.ts";
import {
  type ActorLossCoefs,
  actorLossAndGrad,
  classifierLossAndGrad,
  criticLossAndGrad,
} from "./losses.ts";
import { type Activation, type LossKind, lossAndGrad, Mlp, paramLayout } from "./mlp.ts";
import { DEFAULT_MLP_CONFIG } from "./mlp-trainer.ts";
import { POLICY_FEATURES, softmax3 } from "./policy.ts";
import { actorSizes, BC_SMOOTHING, defaultPpoConfig } from "./ppo.ts";
import { Rng } from "./rng.ts";

/** A check passes when every tensor's error is below this (float64). */
export const GRADCHECK_TOLERANCE = 1e-6;

export interface GradcheckOptions {
  seed: number;
  /** Finite-difference step. */
  h: number;
  /** Minimum distance of every kink from the base point (inputs / targets resampled until it holds). */
  margin: number;
  /** Rows per regression check (the policy checks use twice as many). */
  batch: number;
  /** Error floor as a fraction of the check's largest gradient entry. */
  floor: number;
}

export const DEFAULT_GRADCHECK: GradcheckOptions = {
  seed: 1,
  h: 1e-3,
  margin: 0.05,
  batch: 16,
  floor: 1e-4,
};

export interface TensorError {
  name: string;
  shape: number[];
  maxRelErr: number;
  maxAbsErr: number;
  /** Largest |analytic gradient| in the tensor. */
  maxAbsGrad: number;
}

export interface GradcheckCase {
  id: string;
  group: "mlp" | "ppo-actor" | "ppo-critic" | "classifier";
  description: string;
  sizes: number[];
  activation: Activation;
  /** The objective differentiated, e.g. `huber(δ=1)`. */
  loss: string;
  batch: number;
  params: number;
  maxRelErr: number;
  maxAbsErr: number;
  /** Smallest distance of a kink from the base point; null for a smooth objective. */
  kinkMargin: number | null;
  /** Perturbed evaluations that landed on another branch of a kink (must be 0). */
  kinkCrossings: number;
  /** How many rows / elements exercise each branch (e.g. clipped and unclipped PPO samples). */
  coverage: Record<string, number>;
  tensors: TensorError[];
}

export interface GradcheckReport {
  method: {
    stencil: string;
    h: number;
    margin: number;
    floor: number;
    tolerance: number;
    metric: string;
  };
  seed: number;
  cases: GradcheckCase[];
  /** Deliberately wrong gradients: each must exceed the tolerance. */
  controls: GradcheckCase[];
  summary: {
    cases: number;
    worstRelErr: number;
    worstCase: string;
    kinkCrossings: number;
    /** Every case below the tolerance, no kink crossed, and every control rejected. */
    passed: boolean;
    controlsDetected: boolean;
  };
}

/** A differentiable objective of `net.params`. */
interface Problem {
  net: Mlp;
  /** Objective at the current `net.params`. */
  loss(): number;
  /** Analytic gradient at the current `net.params` (fresh array). */
  grad(): Float64Array;
  /** Branch pattern of the latest `loss()` evaluation ("" for a smooth objective). */
  pattern(): string;
  kinkMargin: number | null;
  coverage: Record<string, number>;
}

interface CaseInfo {
  id: string;
  group: GradcheckCase["group"];
  description: string;
  activation: Activation;
  loss: string;
  batch: number;
}

const HUBER_DELTA = DEFAULT_MLP_CONFIG.huberDelta;

// ───────────────────────────── the comparison ─────────────────────────────

function runCheck(info: CaseInfo, prob: Problem, o: GradcheckOptions): GradcheckCase {
  const params = prob.net.params;
  const analytic = prob.grad();
  prob.loss();
  const base = prob.pattern();
  const numeric = new Float64Array(params.length);
  let crossings = 0;
  const at = (i: number, p0: number, d: number): number => {
    params[i] = p0 + d;
    const v = prob.loss();
    if (prob.pattern() !== base) crossings++;
    return v;
  };
  for (let i = 0; i < params.length; i++) {
    const p0 = params[i] as number;
    const fp1 = at(i, p0, o.h);
    const fm1 = at(i, p0, -o.h);
    const fp2 = at(i, p0, 2 * o.h);
    const fm2 = at(i, p0, -2 * o.h);
    params[i] = p0;
    numeric[i] = (8 * (fp1 - fm1) - (fp2 - fm2)) / (12 * o.h);
  }
  let scale = 0;
  for (let i = 0; i < params.length; i++) {
    scale = Math.max(scale, Math.abs(analytic[i] as number), Math.abs(numeric[i] as number));
  }
  const floor = Math.max(o.floor * scale, Number.MIN_VALUE);
  const tensors: TensorError[] = paramLayout(prob.net.sizes).map((t) => {
    let maxRelErr = 0;
    let maxAbsErr = 0;
    let maxAbsGrad = 0;
    for (let i = t.offset; i < t.offset + t.size; i++) {
      const a = analytic[i] as number;
      const n = numeric[i] as number;
      const err = Math.abs(a - n);
      maxAbsErr = Math.max(maxAbsErr, err);
      maxRelErr = Math.max(maxRelErr, err / Math.max(Math.abs(a), Math.abs(n), floor));
      maxAbsGrad = Math.max(maxAbsGrad, Math.abs(a));
    }
    return { name: t.name, shape: t.shape, maxRelErr, maxAbsErr, maxAbsGrad };
  });
  return {
    ...info,
    sizes: [...prob.net.sizes],
    params: params.length,
    maxRelErr: Math.max(...tensors.map((t) => t.maxRelErr)),
    maxAbsErr: Math.max(...tensors.map((t) => t.maxAbsErr)),
    kinkMargin: prob.kinkMargin,
    kinkCrossings: crossings,
    coverage: prob.coverage,
    tensors,
  };
}

// ───────────────────────────── random problems ─────────────────────────────

/** Production initialisation plus non-zero biases (the init leaves them at 0). */
function initNet(sizes: number[], activation: Activation, rng: Rng, outputScale = 1): Mlp {
  const net = Mlp.init({ sizes, activation }, rng, outputScale);
  for (const t of paramLayout(sizes)) {
    if (!t.name.startsWith("b")) continue;
    for (let i = t.offset; i < t.offset + t.size; i++) net.params[i] = 0.1 * rng.normal();
  }
  return net;
}

function normals(rng: Rng, n: number): Float64Array {
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = rng.normal();
  return x;
}

/** A residual of magnitude in [0.1, 2.5) whose |·| stays `margin` away from `kink` (if given). */
function residual(rng: Rng, kink: number | null, margin: number): number {
  for (;;) {
    const mag = rng.uniform(0.1, 2.5);
    if (kink === null || Math.abs(mag - kink) >= margin) return rng.next() < 0.5 ? -mag : mag;
  }
}

/** Resamples input rows until no hidden pre-activation is within `margin` of the ReLU kink. */
function separateReluKinks(net: Mlp, x: Float64Array, n: number, rng: Rng, margin: number): void {
  const ws = net.createWorkspace(n);
  const din = net.inputDim;
  for (let round = 0; round < 10_000; round++) {
    net.forwardWs(ws, x, n);
    let bad = 0;
    for (let b = 0; b < n; b++) {
      let near = false;
      for (let l = 1; l < net.layers && !near; l++) {
        const w = net.sizes[l] as number;
        const z = ws.z[l] as Float64Array;
        for (let u = 0; u < w; u++) if (Math.abs(z[b * w + u] as number) < margin) near = true;
      }
      if (near) {
        bad++;
        for (let j = 0; j < din; j++) x[b * din + j] = rng.normal();
      }
    }
    if (bad === 0) return;
  }
  throw new Error("could not keep the ReLU kinks away from the inputs");
}

function mlpProblem(
  rng: Rng,
  sizes: number[],
  activation: Activation,
  lossKind: LossKind,
  o: GradcheckOptions,
  /** Control only: run the backward pass with another activation's derivative. */
  backwardActivation?: Activation,
): Problem {
  const net = initNet(sizes, activation, rng);
  const n = o.batch;
  const dout = net.outputDim;
  const x = normals(rng, n * net.inputDim);
  const relu = activation === "relu" && net.layers > 1;
  if (relu) separateReluKinks(net, x, n, rng, o.margin);
  const ws = net.createWorkspace(n);
  const out0 = net.forwardWs(ws, x, n).slice(0, n * dout);
  const huber = lossKind === "huber";
  const y = new Float64Array(n * dout);
  for (let j = 0; j < y.length; j++) {
    y[j] = (out0[j] as number) - residual(rng, huber ? HUBER_DELTA : null, o.margin);
  }
  const dOut = new Float64Array(n * dout);
  const bnet = backwardActivation
    ? new Mlp({ sizes, activation: backwardActivation }, net.params)
    : net;
  const loss = (): number =>
    lossAndGrad(lossKind, HUBER_DELTA, net.forwardWs(ws, x, n), y, n * dout, dOut);
  const pattern = (): string => {
    let s = "";
    if (relu) {
      for (let l = 1; l < net.layers; l++) {
        const z = ws.z[l] as Float64Array;
        for (let i = 0; i < n * (net.sizes[l] as number); i++)
          s += (z[i] as number) > 0 ? "1" : "0";
      }
    }
    if (huber) {
      const out = ws.a[net.layers] as Float64Array;
      for (let j = 0; j < y.length; j++) {
        s += Math.abs((out[j] as number) - (y[j] as number)) <= HUBER_DELTA ? "q" : "l";
      }
    }
    return s;
  };
  // Kink margin and branch coverage at the base point.
  loss();
  let kinkMargin: number | null = null;
  const coverage: Record<string, number> = { rows: n };
  const note = (d: number): void => {
    kinkMargin = Math.min(kinkMargin ?? Number.POSITIVE_INFINITY, d);
  };
  if (relu) {
    let on = 0;
    let off = 0;
    for (let l = 1; l < net.layers; l++) {
      const z = ws.z[l] as Float64Array;
      for (let i = 0; i < n * (net.sizes[l] as number); i++) {
        note(Math.abs(z[i] as number));
        if ((z[i] as number) > 0) on++;
        else off++;
      }
    }
    coverage.reluActive = on;
    coverage.reluInactive = off;
  }
  if (huber) {
    const out = ws.a[net.layers] as Float64Array;
    let quad = 0;
    for (let j = 0; j < y.length; j++) {
      const ae = Math.abs((out[j] as number) - (y[j] as number));
      note(Math.abs(ae - HUBER_DELTA));
      if (ae <= HUBER_DELTA) quad++;
    }
    coverage.huberQuadratic = quad;
    coverage.huberLinear = y.length - quad;
  }
  const grads = new Float64Array(net.params.length);
  return {
    net,
    loss,
    grad: () => {
      loss();
      grads.fill(0);
      bnet.backward(ws, dOut, n, grads);
      return grads.slice();
    },
    pattern,
    kinkMargin,
    coverage,
  };
}

const PPO = defaultPpoConfig("full");
const PROD_COEFS: ActorLossCoefs = {
  clip: PPO.clip,
  entropyCoef: PPO.entropyCoef,
  klCoef: PPO.klCoef,
};

function actorProblem(
  rng: Rng,
  coefs: ActorLossCoefs,
  use: { advantages: boolean; reference: boolean },
  o: GradcheckOptions,
): Problem {
  const sizes = actorSizes(PPO);
  // Output scale 1 (production uses 0.01): a far-from-uniform policy exercises the softmax better.
  const net = initNet(sizes, "tanh", rng);
  const n = 2 * o.batch;
  const x = normals(rng, n * POLICY_FEATURES);
  const ws = net.createWorkspace(n);
  let refLogits: Float64Array | null = null;
  if (use.reference) {
    const ref = net.clone();
    for (let i = 0; i < ref.params.length; i++) {
      ref.params[i] = (ref.params[i] as number) + 0.3 * rng.normal();
    }
    refLogits = ref.forwardWs(ref.createWorkspace(n), x, n).slice(0, n * 3);
  }
  const actions = new Uint8Array(n);
  const advN = new Float64Array(n);
  const logpOld = new Float64Array(n);
  const lo = 1 - coefs.clip;
  const hi = 1 + coefs.clip;
  const p = new Float64Array(3);
  const logits0 = net.forwardWs(ws, x, n);
  for (let b = 0; b < n; b++) {
    actions[b] = rng.int(3);
    advN[b] = use.advantages ? rng.normal() : 0;
    // π_old is chosen so that the ratio r = π/π_old spans both clip edges, `margin` away from each.
    let r = rng.uniform(0.5, 1.7);
    while (Math.abs(r - lo) < o.margin || Math.abs(r - hi) < o.margin) r = rng.uniform(0.5, 1.7);
    softmax3(logits0, b * 3, p);
    logpOld[b] = Math.log(p[actions[b] as number] as number) - Math.log(r);
  }
  const dLogits = new Float64Array(n * 3);
  const loss = (): number => {
    const t = actorLossAndGrad(
      coefs,
      net.forwardWs(ws, x, n),
      refLogits,
      actions,
      logpOld,
      advN,
      n,
      dLogits,
    );
    return (
      (t.surrogate - coefs.entropyCoef * t.entropy + (refLogits ? coefs.klCoef * t.klRef : 0)) / n
    );
  };
  /** Ratio region per row: below, inside or above the clip range. */
  const regions = (): string => {
    const out = ws.a[net.layers] as Float64Array;
    let s = "";
    for (let b = 0; b < n; b++) {
      softmax3(out, b * 3, p);
      const r = Math.exp(Math.log(p[actions[b] as number] as number) - (logpOld[b] as number));
      s += r < lo ? "<" : r > hi ? ">" : "=";
    }
    return s;
  };
  loss();
  const base = regions();
  const out = ws.a[net.layers] as Float64Array;
  let kinkMargin = Number.POSITIVE_INFINITY;
  let clipped = 0;
  for (let b = 0; b < n; b++) {
    softmax3(out, b * 3, p);
    const r = Math.exp(Math.log(p[actions[b] as number] as number) - (logpOld[b] as number));
    kinkMargin = Math.min(kinkMargin, Math.abs(r - lo), Math.abs(r - hi));
    const adv = advN[b] as number;
    if ((adv > 0 && r > hi) || (adv < 0 && r < lo)) clipped++;
  }
  const grads = new Float64Array(net.params.length);
  return {
    net,
    loss,
    grad: () => {
      loss();
      grads.fill(0);
      net.backward(ws, dLogits, n, grads);
      return grads.slice();
    },
    // Without advantages the surrogate is identically 0, so its clip kinks do not matter.
    pattern: use.advantages ? regions : () => "",
    kinkMargin: use.advantages ? kinkMargin : null,
    coverage: {
      rows: n,
      ratioBelowClip: [...base].filter((c) => c === "<").length,
      ratioInsideClip: [...base].filter((c) => c === "=").length,
      ratioAboveClip: [...base].filter((c) => c === ">").length,
      clippedSamples: use.advantages ? clipped : 0,
    },
  };
}

function criticProblem(rng: Rng, o: GradcheckOptions): Problem {
  const sizes = [POLICY_FEATURES, ...PPO.criticHidden, 1];
  const net = initNet(sizes, "tanh", rng);
  const n = 2 * o.batch;
  const x = normals(rng, n * POLICY_FEATURES);
  const ws = net.createWorkspace(n);
  const v0 = net.forwardWs(ws, x, n).slice(0, n);
  const targets = new Float64Array(n);
  for (let b = 0; b < n; b++) targets[b] = (v0[b] as number) - residual(rng, 1, o.margin);
  const dV = new Float64Array(n);
  const loss = (): number => criticLossAndGrad(net.forwardWs(ws, x, n), targets, n, dV) / n;
  const pattern = (): string => {
    const v = ws.a[net.layers] as Float64Array;
    let s = "";
    for (let b = 0; b < n; b++) {
      s += Math.abs((v[b] as number) - (targets[b] as number)) <= 1 ? "q" : "l";
    }
    return s;
  };
  loss();
  let kinkMargin = Number.POSITIVE_INFINITY;
  let quad = 0;
  for (let b = 0; b < n; b++) {
    const ae = Math.abs((v0[b] as number) - (targets[b] as number));
    kinkMargin = Math.min(kinkMargin, Math.abs(ae - 1));
    if (ae <= 1) quad++;
  }
  const grads = new Float64Array(net.params.length);
  return {
    net,
    loss,
    grad: () => {
      loss();
      grads.fill(0);
      net.backward(ws, dV, n, grads);
      return grads.slice();
    },
    pattern,
    kinkMargin,
    coverage: { rows: n, huberQuadratic: quad, huberLinear: n - quad },
  };
}

function classifierProblem(
  rng: Rng,
  smoothing: number,
  weightPower: number,
  o: GradcheckOptions,
): Problem {
  const net = initNet(actorSizes(PPO), "tanh", rng);
  const n = 2 * o.batch;
  const x = normals(rng, n * POLICY_FEATURES);
  const labels = new Uint8Array(n);
  const counts = [0, 0, 0];
  for (let b = 0; b < n; b++) {
    labels[b] = rng.int(3);
    counts[labels[b] as number] = (counts[labels[b] as number] as number) + 1;
  }
  // The trainers' class weights: (n / (3·count))^power.
  const w = counts.map((c) => (c > 0 ? (n / (3 * c)) ** weightPower : 0));
  const ws = net.createWorkspace(n);
  const d = new Float64Array(n * 3);
  const loss = (): number =>
    classifierLossAndGrad(net.forwardWs(ws, x, n), labels, w, smoothing, n, d).loss / n;
  const grads = new Float64Array(net.params.length);
  return {
    net,
    loss,
    grad: () => {
      loss();
      grads.fill(0);
      net.backward(ws, d, n, grads);
      return grads.slice();
    },
    pattern: () => "",
    kinkMargin: null,
    coverage: {
      rows: n,
      class0: counts[0] as number,
      class1: counts[1] as number,
      class2: counts[2] as number,
    },
  };
}

// ───────────────────────────── the suite ─────────────────────────────

const ACTIVATIONS: Activation[] = ["tanh", "relu", "silu", "identity"];
const LOSSES: LossKind[] = ["mse", "huber"];
/** 13 inputs and 3 outputs, as the ML Predictor. */
const DEPTHS: number[][] = [[16], [24, 24, 24], [16, 16, 16, 16, 16]];

const lossLabel = (k: LossKind): string => (k === "huber" ? `huber(δ=${HUBER_DELTA})` : "mse");

export function runGradcheck(opts: Partial<GradcheckOptions> = {}): GradcheckReport {
  const o: GradcheckOptions = { ...DEFAULT_GRADCHECK, ...opts };
  const root = new Rng(o.seed);
  const cases: GradcheckCase[] = [];
  const add = (info: CaseInfo, make: (rng: Rng) => Problem): void => {
    cases.push(runCheck(info, make(root.fork(cases.length)), o));
  };

  for (const loss of LOSSES) {
    add(
      {
        id: `mlp/linear/${loss}/13-3`,
        group: "mlp",
        description: "MLP regressor without hidden layers (linear model)",
        activation: "identity",
        loss: lossLabel(loss),
        batch: o.batch,
      },
      (rng) => mlpProblem(rng, [13, 3], "identity", loss, o),
    );
    for (const activation of ACTIVATIONS) {
      for (const hidden of DEPTHS) {
        const sizes = [13, ...hidden, 3];
        add(
          {
            id: `mlp/${activation}/${loss}/${sizes.join("-")}`,
            group: "mlp",
            description: `MLP regressor, ${hidden.length} hidden layer(s), ${activation}`,
            activation,
            loss: lossLabel(loss),
            batch: o.batch,
          },
          (rng) => mlpProblem(rng, sizes, activation, loss, o),
        );
      }
    }
  }

  const actor = (
    id: string,
    description: string,
    loss: string,
    coefs: ActorLossCoefs,
    use: { advantages: boolean; reference: boolean },
  ): void =>
    add(
      { id, group: "ppo-actor", description, activation: "tanh", loss, batch: 2 * o.batch },
      (rng) => actorProblem(rng, coefs, use, o),
    );
  actor(
    "ppo-actor/surrogate",
    `PPO actor: clipped surrogate alone (ε = ${PROD_COEFS.clip})`,
    "surrogate",
    { clip: PROD_COEFS.clip, entropyCoef: 0, klCoef: 0 },
    { advantages: true, reference: false },
  );
  actor(
    "ppo-actor/entropy",
    "PPO actor: entropy bonus alone (−H, coefficient 1)",
    "-entropy",
    { clip: PROD_COEFS.clip, entropyCoef: 1, klCoef: 0 },
    { advantages: false, reference: true },
  );
  actor(
    "ppo-actor/kl",
    "PPO actor: KL(π ‖ π_ref) alone (coefficient 1)",
    "kl-ref",
    { clip: PROD_COEFS.clip, entropyCoef: 0, klCoef: 1 },
    { advantages: false, reference: true },
  );
  actor(
    "ppo-actor/production",
    `PPO actor: surrogate − ${PROD_COEFS.entropyCoef}·H + ${PROD_COEFS.klCoef}·KL(π ‖ π_ref) (defaultPpoConfig)`,
    "surrogate - c_ent*entropy + c_kl*kl-ref",
    PROD_COEFS,
    { advantages: true, reference: true },
  );
  add(
    {
      id: "ppo-critic/value",
      group: "ppo-critic",
      description: "PPO critic: Huber (δ = 1) value loss on normalised returns",
      activation: "tanh",
      loss: "huber(δ=1)",
      batch: 2 * o.batch,
    },
    (rng) => criticProblem(rng, o),
  );
  add(
    {
      id: "classifier/dagger",
      group: "classifier",
      description: `DAgger fit: cross-entropy, smoothing ${DEFAULT_FIT.smoothing}, class weights^${DEFAULT_FIT.weightPower}`,
      activation: "tanh",
      loss: "weighted-cross-entropy",
      batch: 2 * o.batch,
    },
    (rng) => classifierProblem(rng, DEFAULT_FIT.smoothing, DEFAULT_FIT.weightPower, o),
  );
  add(
    {
      id: "classifier/bc",
      group: "classifier",
      description: `Behaviour-cloning start: cross-entropy, smoothing ${BC_SMOOTHING}, balanced class weights`,
      activation: "tanh",
      loss: "weighted-cross-entropy",
      batch: 2 * o.batch,
    },
    (rng) => classifierProblem(rng, BC_SMOOTHING, 1, o),
  );

  // Controls: wrong gradients the check must reject.
  const controlRng = new Rng(o.seed ^ 0x9e3779b9);
  const controlSizes = [13, 16, 16, 3];
  const controls = [
    runCheck(
      {
        id: "control/wrong-activation-derivative",
        group: "mlp",
        description: "tanh network whose backward pass uses the silu derivative (must fail)",
        activation: "tanh",
        loss: lossLabel("huber"),
        batch: o.batch,
      },
      mlpProblem(controlRng.fork(0), controlSizes, "tanh", "huber", o, "silu"),
      o,
    ),
    (() => {
      const prob = mlpProblem(controlRng.fork(1), controlSizes, "tanh", "huber", o);
      return runCheck(
        {
          id: "control/scaled-gradient",
          group: "mlp",
          description: "correct gradient multiplied by 1 + 1e-5 (must fail)",
          activation: "tanh",
          loss: lossLabel("huber"),
          batch: o.batch,
        },
        { ...prob, grad: () => prob.grad().map((g) => g * (1 + 1e-5)) },
        o,
      );
    })(),
  ];

  let worst = cases[0] as GradcheckCase;
  for (const c of cases) if (c.maxRelErr > worst.maxRelErr) worst = c;
  const crossings = cases.reduce((s, c) => s + c.kinkCrossings, 0);
  const controlsDetected = controls.every((c) => c.maxRelErr > GRADCHECK_TOLERANCE);
  return {
    method: {
      stencil: "4-point central: [8(f(θ+h) − f(θ−h)) − (f(θ+2h) − f(θ−2h))] / 12h",
      h: o.h,
      margin: o.margin,
      floor: o.floor,
      tolerance: GRADCHECK_TOLERANCE,
      metric:
        "per tensor: max_i |g_i − ĝ_i| / max(|g_i|, |ĝ_i|, floor · max_j |ĝ_j|) (g analytic, ĝ finite differences)",
    },
    seed: o.seed,
    cases,
    controls,
    summary: {
      cases: cases.length,
      worstRelErr: worst.maxRelErr,
      worstCase: worst.id,
      kinkCrossings: crossings,
      // A check that cannot see the controls' errors (e.g. too large a `floor`) proves nothing.
      passed:
        crossings === 0 &&
        cases.every((c) => c.maxRelErr < GRADCHECK_TOLERANCE) &&
        controlsDetected,
      controlsDetected,
    },
  };
}
