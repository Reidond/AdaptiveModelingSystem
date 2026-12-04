/**
 * Losses of the policy trainers and their gradients w.r.t. the network outputs: the PPO actor
 * (clipped surrogate, entropy bonus, KL(π ‖ π_ref)), the PPO critic (Huber value loss) and the
 * 3-way classifier of the behaviour-cloning start and the DAgger fit (class-weighted, label-smoothed
 * cross-entropy). The trainers (`ppo.ts`, `dagger.ts`) and the gradient check (`gradcheck.ts`) call
 * the same functions, so the check differentiates exactly the code that trains the models.
 *
 * Each function returns the loss *sums* over the minibatch (the trainers log them divided by `bs`)
 * and writes d(objective)/d(output) for the minibatch-mean objective named in its doc comment.
 */
import { softmax3 } from "./policy.ts";

export interface ActorLossCoefs {
  /** PPO clip range ε: the ratio is clipped to [1 − ε, 1 + ε]. */
  clip: number;
  entropyCoef: number;
  /** Weight of KL(π ‖ π_ref); used only when reference logits are given. */
  klCoef: number;
}

export interface ActorLossTerms {
  /** Σ −min(r·Â, clip(r, 1 ± ε)·Â): the clipped surrogate, as a loss. */
  surrogate: number;
  /** Σ H(π(·|s)). */
  entropy: number;
  /** Σ (log π_old(a|s) − log π(a|s)): approximate KL to the behaviour policy (diagnostic only). */
  approxKl: number;
  /** Σ KL(π(·|s) ‖ π_ref(·|s)); 0 without reference logits. */
  klRef: number;
  /** Samples whose surrogate is clipped (they contribute no surrogate gradient). */
  clipped: number;
}

/**
 * PPO actor loss of one minibatch. Objective (minimised):
 * `(surrogate − entropyCoef·entropy + klCoef·klRef) / bs`, the KL term only with `refLogits`.
 * `logits` / `refLogits` are bs×3 row-major; `actions`, `logpOld` (log π_old(a|s)) and `advN`
 * (normalised advantages) have one entry per row. `dLogits` (bs×3) receives d objective / d logits.
 */
export function actorLossAndGrad(
  c: ActorLossCoefs,
  logits: Float64Array,
  refLogits: Float64Array | null,
  actions: ArrayLike<number>,
  logpOld: ArrayLike<number>,
  advN: ArrayLike<number>,
  bs: number,
  dLogits: Float64Array,
): ActorLossTerms {
  const p = new Float64Array(3);
  const q = new Float64Array(3);
  const lo = 1 - c.clip;
  const hi = 1 + c.clip;
  let surrogate = 0;
  let entropy = 0;
  let approxKl = 0;
  let klRef = 0;
  let clipped = 0;
  for (let b = 0; b < bs; b++) {
    const a = actions[b] as number;
    const adv = advN[b] as number;
    const old = logpOld[b] as number;
    softmax3(logits, b * 3, p);
    const logp = Math.log(Math.max(p[a] as number, 1e-12));
    const ratio = Math.exp(logp - old);
    const surr1 = ratio * adv;
    const surr2 = Math.max(lo, Math.min(hi, ratio)) * adv;
    surrogate += -Math.min(surr1, surr2);
    approxKl += old - logp;
    const active = !((adv > 0 && ratio > hi) || (adv < 0 && ratio < lo));
    if (!active) clipped++;
    let h = 0;
    for (let k = 0; k < 3; k++) h -= (p[k] as number) * Math.log(Math.max(p[k] as number, 1e-12));
    entropy += h;
    // KL(π ‖ π_ref) of this state and its gradient w.r.t. the logits: p_k (log p_k − log q_k − KL).
    let klState = 0;
    if (refLogits) {
      softmax3(refLogits, b * 3, q);
      for (let k = 0; k < 3; k++) {
        klState +=
          (p[k] as number) *
          (Math.log(Math.max(p[k] as number, 1e-12)) - Math.log(Math.max(q[k] as number, 1e-12)));
      }
      klRef += klState;
    }
    for (let k = 0; k < 3; k++) {
      const pk = p[k] as number;
      const dlogp = (k === a ? 1 : 0) - pk;
      let g = active ? -adv * ratio * dlogp : 0;
      g += c.entropyCoef * pk * (Math.log(Math.max(pk, 1e-12)) + h);
      if (refLogits) {
        g +=
          c.klCoef *
          pk *
          (Math.log(Math.max(pk, 1e-12)) - Math.log(Math.max(q[k] as number, 1e-12)) - klState);
      }
      dLogits[b * 3 + k] = g / bs;
    }
  }
  return { surrogate, entropy, approxKl, klRef, clipped };
}

/**
 * PPO critic loss of one minibatch: Huber (δ = 1) of the normalised value error e = v − target,
 * objective `Σ huber(e) / bs`. Returns the sum; `dValues` receives d objective / d v = clip(e, ±1)/bs.
 */
export function criticLossAndGrad(
  values: Float64Array,
  targets: ArrayLike<number>,
  bs: number,
  dValues: Float64Array,
): number {
  let loss = 0;
  for (let b = 0; b < bs; b++) {
    const e = (values[b] as number) - (targets[b] as number);
    const ae = Math.abs(e);
    loss += ae <= 1 ? 0.5 * e * e : ae - 0.5;
    dValues[b] = Math.max(-1, Math.min(1, e)) / bs;
  }
  return loss;
}

/**
 * Class-weighted, label-smoothed cross-entropy of the 3-way policy classifier (behaviour-cloning
 * start, DAgger fit). Objective `Σ_b w[a_b]·(−Σ_k t_bk·log p_bk) / bs` with targets
 * t = 1 − smoothing on the label and smoothing/2 on the other two classes. Returns the loss sum and
 * the number of rows whose argmax is the label; `dLogits` receives d objective / d logits.
 */
export function classifierLossAndGrad(
  logits: Float64Array,
  labels: ArrayLike<number>,
  classWeights: readonly number[],
  smoothing: number,
  bs: number,
  dLogits: Float64Array,
): { loss: number; correct: number } {
  const p = new Float64Array(3);
  let loss = 0;
  let correct = 0;
  for (let b = 0; b < bs; b++) {
    const a = labels[b] as number;
    softmax3(logits, b * 3, p);
    let best = 0;
    for (let k = 1; k < 3; k++) if ((p[k] as number) > (p[best] as number)) best = k;
    if (best === a) correct++;
    let ce = 0;
    for (let k = 0; k < 3; k++) {
      const target = k === a ? 1 - smoothing : smoothing / 2;
      ce -= target * Math.log(Math.max(p[k] as number, 1e-12));
      dLogits[b * 3 + k] = (((p[k] as number) - target) * (classWeights[a] as number)) / bs;
    }
    loss += (classWeights[a] as number) * ce;
  }
  return { loss, correct };
}
