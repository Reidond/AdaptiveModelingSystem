/**
 * Dense multi-layer perceptron with hand-written forward and backward passes, plus the Adam
 * optimizer and the MSE / Huber losses (thesis 3.2 "MLP regressor"; SPEC §5.1). Pure TypeScript,
 * no dependencies: it trains inside a Cloudflare Worker, a browser Web Worker or Node.
 *
 * Layout: `sizes = [in, h₁, …, h_d, out]`; the weight matrix of layer l is stored row-major as
 * `W[i·out + o]`, followed by its bias, in one flat `params` vector (exactly what Adam updates and
 * what the model file stores). Hidden layers use `activation`; the output layer is linear.
 */
import type { Rng } from "./rng.ts";

export type Activation = "tanh" | "relu" | "silu" | "identity";

export interface MlpSpec {
  /** [input, hidden…, output] widths. */
  sizes: readonly number[];
  activation: Activation;
}

/** Number of scalar parameters of an architecture. */
export function paramCount(sizes: readonly number[]): number {
  let n = 0;
  for (let l = 0; l + 1 < sizes.length; l++) {
    n += (sizes[l] as number) * (sizes[l + 1] as number) + (sizes[l + 1] as number);
  }
  return n;
}

/** One named parameter tensor inside the flat `params` vector (`W1`, `b1`, `W2`, …). */
export interface ParamTensor {
  name: string;
  offset: number;
  size: number;
  /** `[in, out]` for a weight matrix (row-major), `[out]` for a bias. */
  shape: number[];
}

/** The parameter tensors of an architecture in `params` order: W₁, b₁, W₂, b₂, … */
export function paramLayout(sizes: readonly number[]): ParamTensor[] {
  const out: ParamTensor[] = [];
  let off = 0;
  for (let l = 0; l + 1 < sizes.length; l++) {
    const nin = sizes[l] as number;
    const nout = sizes[l + 1] as number;
    out.push({ name: `W${l + 1}`, offset: off, size: nin * nout, shape: [nin, nout] });
    off += nin * nout;
    out.push({ name: `b${l + 1}`, offset: off, size: nout, shape: [nout] });
    off += nout;
  }
  return out;
}

/** Multiply–accumulate operations of one forward pass. */
export function forwardMacs(sizes: readonly number[]): number {
  let n = 0;
  for (let l = 0; l + 1 < sizes.length; l++) n += (sizes[l] as number) * (sizes[l + 1] as number);
  return n;
}

function act(kind: Activation, z: number): number {
  switch (kind) {
    case "tanh":
      return Math.tanh(z);
    case "relu":
      return Math.max(z, 0);
    case "silu":
      return z / (1 + Math.exp(-z));
    default:
      return z;
  }
}

/** d act / d z given pre-activation z and activation value a. */
function dact(kind: Activation, z: number, a: number): number {
  switch (kind) {
    case "tanh":
      return 1 - a * a;
    case "relu":
      return z > 0 ? 1 : 0;
    case "silu": {
      const s = 1 / (1 + Math.exp(-z));
      return s * (1 + z * (1 - s));
    }
    default:
      return 1;
  }
}

/** Scratch buffers of one batch size for training (pre-activations and activations per layer). */
export interface MlpWorkspace {
  batch: number;
  /** a[0] = input copy, a[l] = activation after layer l. */
  a: Float64Array[];
  /** Pre-activations z[l] of layers 1..L (index 0 unused). */
  z: Float64Array[];
  /** Backward deltas (reused). */
  delta: Float64Array[];
}

export class Mlp {
  readonly sizes: readonly number[];
  readonly activation: Activation;
  readonly params: Float64Array;
  private readonly wOff: number[] = [];
  private readonly bOff: number[] = [];

  constructor(spec: MlpSpec, params?: Float64Array) {
    if (spec.sizes.length < 2 || spec.sizes.some((s) => !(s >= 1) || !Number.isInteger(s))) {
      throw new Error(`invalid MLP sizes: ${JSON.stringify(spec.sizes)}`);
    }
    this.sizes = [...spec.sizes];
    this.activation = spec.activation;
    let off = 0;
    for (let l = 0; l + 1 < this.sizes.length; l++) {
      this.wOff.push(off);
      off += (this.sizes[l] as number) * (this.sizes[l + 1] as number);
      this.bOff.push(off);
      off += this.sizes[l + 1] as number;
    }
    if (params && params.length !== off) {
      throw new Error(`parameter vector has ${params.length} entries, architecture needs ${off}`);
    }
    this.params = params ?? new Float64Array(off);
  }

  get layers(): number {
    return this.sizes.length - 1;
  }

  get inputDim(): number {
    return this.sizes[0] as number;
  }

  get outputDim(): number {
    return this.sizes[this.sizes.length - 1] as number;
  }

  /** Glorot/He initialisation; `outputScale` shrinks the last layer (policy heads use 0.01). */
  static init(spec: MlpSpec, rng: Rng, outputScale = 1): Mlp {
    const m = new Mlp(spec);
    for (let l = 0; l < m.layers; l++) {
      const nin = m.sizes[l] as number;
      const nout = m.sizes[l + 1] as number;
      const last = l === m.layers - 1;
      const std =
        spec.activation === "relu" || spec.activation === "silu"
          ? Math.sqrt(2 / nin)
          : Math.sqrt(2 / (nin + nout));
      const scale = last ? std * outputScale : std;
      const w0 = m.wOff[l] as number;
      for (let i = 0; i < nin * nout; i++) m.params[w0 + i] = scale * rng.normal();
    }
    return m;
  }

  clone(): Mlp {
    return new Mlp({ sizes: this.sizes, activation: this.activation }, this.params.slice());
  }

  createWorkspace(batch: number): MlpWorkspace {
    const a: Float64Array[] = [];
    const z: Float64Array[] = [new Float64Array(0)];
    const delta: Float64Array[] = [new Float64Array(0)];
    for (let l = 0; l < this.sizes.length; l++) {
      a.push(new Float64Array(batch * (this.sizes[l] as number)));
      if (l > 0) {
        z.push(new Float64Array(batch * (this.sizes[l] as number)));
        delta.push(new Float64Array(batch * (this.sizes[l] as number)));
      }
    }
    return { batch, a, z, delta };
  }

  /** Forward pass over `n` rows of `x` (row-major n×in); results stay in the workspace. */
  forwardWs(ws: MlpWorkspace, x: Float64Array, n: number): Float64Array {
    const { params } = this;
    const nin0 = this.sizes[0] as number;
    (ws.a[0] as Float64Array).set(x.subarray(0, n * nin0));
    for (let l = 0; l < this.layers; l++) {
      const nin = this.sizes[l] as number;
      const nout = this.sizes[l + 1] as number;
      const w0 = this.wOff[l] as number;
      const b0 = this.bOff[l] as number;
      const src = ws.a[l] as Float64Array;
      const z = ws.z[l + 1] as Float64Array;
      const dst = ws.a[l + 1] as Float64Array;
      const last = l === this.layers - 1;
      for (let b = 0; b < n; b++) {
        const zo = b * nout;
        for (let o = 0; o < nout; o++) z[zo + o] = params[b0 + o] as number;
        const so = b * nin;
        for (let i = 0; i < nin; i++) {
          const v = src[so + i] as number;
          if (v === 0) continue;
          const wr = w0 + i * nout;
          for (let o = 0; o < nout; o++) {
            z[zo + o] = (z[zo + o] as number) + v * (params[wr + o] as number);
          }
        }
        if (last) for (let o = 0; o < nout; o++) dst[zo + o] = z[zo + o] as number;
        else for (let o = 0; o < nout; o++) dst[zo + o] = act(this.activation, z[zo + o] as number);
      }
    }
    return ws.a[this.layers] as Float64Array;
  }

  /**
   * Backward pass: `dOut` (n×out) is dLoss/dOutput; gradients are *added* to `grads` (same layout
   * as `params`). Requires a preceding `forwardWs` on the same rows.
   */
  backward(ws: MlpWorkspace, dOut: Float64Array, n: number, grads: Float64Array): void {
    const L = this.layers;
    (ws.delta[L] as Float64Array).set(dOut.subarray(0, n * this.outputDim));
    for (let l = L - 1; l >= 0; l--) {
      const nin = this.sizes[l] as number;
      const nout = this.sizes[l + 1] as number;
      const w0 = this.wOff[l] as number;
      const b0 = this.bOff[l] as number;
      const d = ws.delta[l + 1] as Float64Array;
      const aPrev = ws.a[l] as Float64Array;
      for (let b = 0; b < n; b++) {
        const dOff = b * nout;
        const aOff = b * nin;
        for (let o = 0; o < nout; o++)
          grads[b0 + o] = (grads[b0 + o] as number) + (d[dOff + o] as number);
        for (let i = 0; i < nin; i++) {
          const v = aPrev[aOff + i] as number;
          if (v === 0) continue;
          const gr = w0 + i * nout;
          for (let o = 0; o < nout; o++) {
            grads[gr + o] = (grads[gr + o] as number) + v * (d[dOff + o] as number);
          }
        }
      }
      if (l > 0) {
        const dPrev = ws.delta[l] as Float64Array;
        const zPrev = ws.z[l] as Float64Array;
        const aP = ws.a[l] as Float64Array;
        for (let b = 0; b < n; b++) {
          const dOff = b * nout;
          const pOff = b * nin;
          for (let i = 0; i < nin; i++) {
            let s = 0;
            const wr = w0 + i * nout;
            for (let o = 0; o < nout; o++) {
              s += (d[dOff + o] as number) * (this.params[wr + o] as number);
            }
            dPrev[pOff + i] =
              s * dact(this.activation, zPrev[pOff + i] as number, aP[pOff + i] as number);
          }
        }
      }
    }
  }

  /** Inference for `n` rows without a persistent workspace. */
  predict(x: Float64Array, n: number): Float64Array {
    const ws = this.createWorkspace(n);
    return this.forwardWs(ws, x, n).slice(0, n * this.outputDim);
  }

  /** Single-sample forward pass writing into `out` (allocation-free hot path for policies). */
  forwardOne(x: ArrayLike<number>, out: Float64Array, scratch: Float64Array[]): void {
    const { params } = this;
    let src: ArrayLike<number> = x;
    for (let l = 0; l < this.layers; l++) {
      const nin = this.sizes[l] as number;
      const nout = this.sizes[l + 1] as number;
      const w0 = this.wOff[l] as number;
      const b0 = this.bOff[l] as number;
      const last = l === this.layers - 1;
      const dst = last ? out : (scratch[l] as Float64Array);
      for (let o = 0; o < nout; o++) dst[o] = params[b0 + o] as number;
      for (let i = 0; i < nin; i++) {
        const v = src[i] as number;
        if (v === 0) continue;
        const wr = w0 + i * nout;
        for (let o = 0; o < nout; o++) dst[o] = (dst[o] as number) + v * (params[wr + o] as number);
      }
      if (!last) for (let o = 0; o < nout; o++) dst[o] = act(this.activation, dst[o] as number);
      src = dst;
    }
  }

  /** Scratch vectors for {@link forwardOne}: one per hidden layer. */
  scratch(): Float64Array[] {
    const s: Float64Array[] = [];
    for (let l = 1; l < this.sizes.length - 1; l++)
      s.push(new Float64Array(this.sizes[l] as number));
    return s;
  }
}

// ───────────────────────────── losses ─────────────────────────────

export type LossKind = "mse" | "huber";

/**
 * Mean loss over all `n·d` elements and its gradient w.r.t. the predictions (written to `grad`).
 * Huber uses quadratic inside `|e| ≤ delta` and linear outside.
 */
export function lossAndGrad(
  kind: LossKind,
  delta: number,
  pred: Float64Array,
  target: Float64Array,
  count: number,
  grad: Float64Array,
): number {
  let sum = 0;
  const inv = 1 / count;
  for (let i = 0; i < count; i++) {
    const e = (pred[i] as number) - (target[i] as number);
    if (kind === "mse") {
      sum += 0.5 * e * e;
      grad[i] = e * inv;
    } else {
      const ae = Math.abs(e);
      if (ae <= delta) {
        sum += 0.5 * e * e;
        grad[i] = e * inv;
      } else {
        sum += delta * (ae - 0.5 * delta);
        grad[i] = delta * Math.sign(e) * inv;
      }
    }
  }
  return sum * inv;
}

// ───────────────────────────── Adam ─────────────────────────────

export interface AdamConfig {
  lr: number;
  beta1: number;
  beta2: number;
  eps: number;
  /** Decoupled (AdamW) weight decay. */
  weightDecay: number;
}

export const DEFAULT_ADAM: AdamConfig = {
  lr: 3e-3,
  beta1: 0.9,
  beta2: 0.999,
  eps: 1e-8,
  weightDecay: 0,
};

export interface AdamState {
  m: Float64Array;
  v: Float64Array;
  /** Step counter. */
  t: number;
}

export function newAdam(size: number): AdamState {
  return { m: new Float64Array(size), v: new Float64Array(size), t: 0 };
}

/** Global-norm gradient clipping in place; returns the pre-clip norm. */
export function clipGradNorm(grads: Float64Array, maxNorm: number): number {
  let s = 0;
  for (let i = 0; i < grads.length; i++) s += (grads[i] as number) ** 2;
  const norm = Math.sqrt(s);
  if (norm > maxNorm && norm > 0) {
    const f = maxNorm / norm;
    for (let i = 0; i < grads.length; i++) grads[i] = (grads[i] as number) * f;
  }
  return norm;
}

export function adamStep(
  params: Float64Array,
  grads: Float64Array,
  state: AdamState,
  cfg: AdamConfig,
  lrScale = 1,
): void {
  state.t += 1;
  const { beta1, beta2, eps } = cfg;
  const c1 = 1 - beta1 ** state.t;
  const c2 = 1 - beta2 ** state.t;
  const lr = cfg.lr * lrScale;
  for (let i = 0; i < params.length; i++) {
    const g = grads[i] as number;
    const m = beta1 * (state.m[i] as number) + (1 - beta1) * g;
    const v = beta2 * (state.v[i] as number) + (1 - beta2) * g * g;
    state.m[i] = m;
    state.v[i] = v;
    let p = params[i] as number;
    if (cfg.weightDecay > 0) p -= lr * cfg.weightDecay * p;
    params[i] = p - (lr * (m / c1)) / (Math.sqrt(v / c2) + eps);
  }
}
