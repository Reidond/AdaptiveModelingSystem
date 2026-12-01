/**
 * Resumable supervised trainer for the MLP regressors (ML Predictor, scheduler cost model, depth
 * sweep): mini-batch Adam, MSE/Huber loss, input/output standardisation, validation-based early
 * stopping with best-weights restore. All state lives in {@link MlpTrainerState}, which serializes to
 * JSON, so a Cloudflare Workflow can advance it a few epochs per step (CPU limit) and checkpoint
 * between steps. Deterministic for a given (config, dataset).
 */
import { decodeF64, encodeF64 } from "./codec.ts";
import type { Dataset } from "./dataset.ts";
import {
  type Activation,
  type AdamConfig,
  type AdamState,
  adamStep,
  DEFAULT_ADAM,
  forwardMacs,
  type LossKind,
  lossAndGrad,
  Mlp,
  newAdam,
  paramCount,
} from "./mlp.ts";
import {
  type MlModelFile,
  MODEL_FORMAT,
  MODEL_VERSION,
  type ModelKind,
  packNetwork,
  thinCurve,
} from "./model.ts";
import { Rng, type RngState } from "./rng.ts";

export interface MlpTrainConfig {
  seed: number;
  /** Hidden layer widths, e.g. `[64, 64, 64]`. */
  hidden: number[];
  activation: Activation;
  loss: LossKind;
  huberDelta: number;
  adam: AdamConfig;
  batchSize: number;
  maxEpochs: number;
  /** Stop after this many epochs without validation improvement. */
  patience: number;
  /** Fractions of the dataset held out for validation / test (disjoint, fixed by `seed`). */
  valFraction: number;
  testFraction: number;
}

export const DEFAULT_MLP_CONFIG: MlpTrainConfig = {
  seed: 1,
  hidden: [64, 64, 64],
  activation: "tanh",
  loss: "huber",
  huberDelta: 1,
  adam: { ...DEFAULT_ADAM, lr: 3e-3 },
  batchSize: 64,
  maxEpochs: 200,
  patience: 25,
  valFraction: 0.15,
  testFraction: 0.15,
};

export interface MlpTrainerState {
  version: 1;
  config: MlpTrainConfig;
  inputDim: number;
  outputDim: number;
  xMean: number[];
  xStd: number[];
  yMean: number[];
  yStd: number[];
  params: Float64Array;
  adam: AdamState;
  rng: RngState;
  epoch: number;
  bestVal: number;
  bestParams: Float64Array;
  bestEpoch: number;
  sinceBest: number;
  /** Learning-rate multiplier (halved on plateaus). */
  lrScale: number;
  done: boolean;
  stopReason: "running" | "max-epochs" | "early-stop";
  trainCurve: number[];
  valCurve: number[];
}

// ───────────────────────────── data split ─────────────────────────────

export interface Split {
  train: Int32Array;
  val: Int32Array;
  test: Int32Array;
}

/** Deterministic train / val / test split (depends only on `n`, the fractions and the seed). */
export function splitIndices(n: number, cfg: MlpTrainConfig): Split {
  const perm = new Rng(cfg.seed ^ 0x5bd1e995).permutation(n);
  const nTest = Math.min(Math.floor(n * cfg.testFraction), Math.max(0, n - 2));
  const nVal = Math.min(Math.floor(n * cfg.valFraction), Math.max(1, n - nTest - 1));
  return {
    test: perm.slice(0, nTest),
    val: perm.slice(nTest, nTest + nVal),
    train: perm.slice(nTest + nVal),
  };
}

function columnStats(
  rows: Int32Array,
  data: Float64Array,
  dim: number,
): { mean: number[]; std: number[] } {
  const mean = new Array<number>(dim).fill(0);
  for (const r of rows)
    for (let j = 0; j < dim; j++) mean[j] = (mean[j] as number) + (data[r * dim + j] as number);
  for (let j = 0; j < dim; j++) mean[j] = (mean[j] as number) / Math.max(1, rows.length);
  const varr = new Array<number>(dim).fill(0);
  for (const r of rows) {
    for (let j = 0; j < dim; j++)
      varr[j] = (varr[j] as number) + ((data[r * dim + j] as number) - (mean[j] as number)) ** 2;
  }
  const std = varr.map((v) => {
    const s = Math.sqrt(v / Math.max(1, rows.length));
    return s > 1e-9 ? s : 1; // constant columns are only centred
  });
  return { mean, std };
}

// ───────────────────────────── create / train ─────────────────────────────

export function createMlpTrainer(cfg: MlpTrainConfig, data: Dataset): MlpTrainerState {
  if (data.n < 8) throw new Error(`dataset too small to train (${data.n} rows)`);
  const split = splitIndices(data.n, cfg);
  const xs = columnStats(split.train, data.x, data.inputDim);
  const ys = columnStats(split.train, data.y, data.outputDim);
  const sizes = [data.inputDim, ...cfg.hidden, data.outputDim];
  const rng = new Rng(cfg.seed);
  const mlp = Mlp.init({ sizes, activation: cfg.activation }, rng);
  return {
    version: 1,
    config: cfg,
    inputDim: data.inputDim,
    outputDim: data.outputDim,
    xMean: xs.mean,
    xStd: xs.std,
    yMean: ys.mean,
    yStd: ys.std,
    params: mlp.params,
    adam: newAdam(mlp.params.length),
    rng: rng.state(),
    epoch: 0,
    bestVal: Number.POSITIVE_INFINITY,
    bestParams: mlp.params.slice(),
    bestEpoch: 0,
    sinceBest: 0,
    lrScale: 1,
    done: false,
    stopReason: "running",
    trainCurve: [],
    valCurve: [],
  };
}

function normalizedRows(
  s: MlpTrainerState,
  d: Dataset,
  rows: ArrayLike<number>,
  from: number,
  count: number,
  xOut: Float64Array,
  yOut: Float64Array,
): void {
  for (let b = 0; b < count; b++) {
    const r = rows[from + b] as number;
    for (let j = 0; j < s.inputDim; j++) {
      xOut[b * s.inputDim + j] =
        ((d.x[r * s.inputDim + j] as number) - (s.xMean[j] as number)) / (s.xStd[j] as number);
    }
    for (let j = 0; j < s.outputDim; j++) {
      yOut[b * s.outputDim + j] =
        ((d.y[r * s.outputDim + j] as number) - (s.yMean[j] as number)) / (s.yStd[j] as number);
    }
  }
}

function meanLoss(s: MlpTrainerState, mlp: Mlp, d: Dataset, rows: Int32Array): number {
  if (rows.length === 0) return Number.NaN;
  const chunk = 256;
  const ws = mlp.createWorkspace(chunk);
  const x = new Float64Array(chunk * s.inputDim);
  const y = new Float64Array(chunk * s.outputDim);
  const g = new Float64Array(chunk * s.outputDim);
  let total = 0;
  for (let i = 0; i < rows.length; i += chunk) {
    const m = Math.min(chunk, rows.length - i);
    normalizedRows(s, d, rows, i, m, x, y);
    const out = mlp.forwardWs(ws, x, m);
    total += lossAndGrad(s.config.loss, s.config.huberDelta, out, y, m * s.outputDim, g) * m;
  }
  return total / rows.length;
}

/**
 * Advances training by up to `epochs` epochs (stops early on convergence). Mutates and returns the
 * state. The same (state, dataset) always yields the same result.
 */
export function trainMlpChunk(
  state: MlpTrainerState,
  data: Dataset,
  epochs: number,
): MlpTrainerState {
  if (state.done) return state;
  const cfg = state.config;
  const sizes = [state.inputDim, ...cfg.hidden, state.outputDim];
  const mlp = new Mlp({ sizes, activation: cfg.activation }, state.params);
  const split = splitIndices(data.n, cfg);
  const rng = new Rng(state.rng);
  const bs = Math.min(cfg.batchSize, split.train.length);
  const ws = mlp.createWorkspace(bs);
  const x = new Float64Array(bs * state.inputDim);
  const y = new Float64Array(bs * state.outputDim);
  const dOut = new Float64Array(bs * state.outputDim);
  const grads = new Float64Array(mlp.params.length);

  for (let e = 0; e < epochs && !state.done; e++) {
    const perm = rng.permutation(split.train.length);
    const order = new Int32Array(split.train.length);
    for (let i = 0; i < order.length; i++) order[i] = split.train[perm[i] as number] as number;
    let epochLoss = 0;
    let seen = 0;
    for (let i = 0; i + bs <= order.length || (i === 0 && order.length > 0); i += bs) {
      const m = Math.min(bs, order.length - i);
      normalizedRows(state, data, order, i, m, x, y);
      const out = mlp.forwardWs(ws, x, m);
      epochLoss += lossAndGrad(cfg.loss, cfg.huberDelta, out, y, m * state.outputDim, dOut) * m;
      seen += m;
      grads.fill(0);
      mlp.backward(ws, dOut, m, grads);
      adamStep(mlp.params, grads, state.adam, cfg.adam, state.lrScale);
    }
    state.epoch += 1;
    const val = meanLoss(state, mlp, data, split.val);
    state.trainCurve.push(epochLoss / Math.max(1, seen));
    state.valCurve.push(val);
    if (val < state.bestVal * (1 - 1e-4)) {
      state.bestVal = val;
      state.bestParams = mlp.params.slice();
      state.bestEpoch = state.epoch;
      state.sinceBest = 0;
    } else {
      state.sinceBest += 1;
      if (
        state.sinceBest > 0 &&
        state.sinceBest % Math.max(2, Math.floor(cfg.patience / 3)) === 0
      ) {
        state.lrScale *= 0.5;
      }
    }
    if (state.sinceBest >= cfg.patience) {
      state.done = true;
      state.stopReason = "early-stop";
    } else if (state.epoch >= cfg.maxEpochs) {
      state.done = true;
      state.stopReason = "max-epochs";
    }
  }
  state.rng = rng.state();
  return state;
}

// ───────────────────────────── evaluation ─────────────────────────────

export interface RegressionMetrics {
  /** Per output, in the stored (e.g. log₁₀) space. */
  rmse: Record<string, number>;
  mae: Record<string, number>;
  r2: Record<string, number>;
  /** Mean |ŷ/y − 1| in original units for log₁₀ outputs (percent); `null` where undefined. */
  meanRelativeErrorPercent: Record<string, number | null>;
  /** Mean over outputs of the loss in normalised units. */
  normalizedLoss: number;
  n: number;
}

/** Predictions in the stored space for the given rows (using the best weights). */
export function predictRows(
  s: MlpTrainerState,
  d: Dataset,
  rows: Int32Array,
  useBest = true,
): Float64Array {
  const sizes = [s.inputDim, ...s.config.hidden, s.outputDim];
  const mlp = new Mlp(
    { sizes, activation: s.config.activation },
    useBest ? s.bestParams : s.params,
  );
  const out = new Float64Array(rows.length * s.outputDim);
  const chunk = 256;
  const ws = mlp.createWorkspace(chunk);
  const x = new Float64Array(chunk * s.inputDim);
  const y = new Float64Array(chunk * s.outputDim);
  for (let i = 0; i < rows.length; i += chunk) {
    const m = Math.min(chunk, rows.length - i);
    normalizedRows(s, d, rows, i, m, x, y);
    const o = mlp.forwardWs(ws, x, m);
    for (let b = 0; b < m; b++) {
      for (let j = 0; j < s.outputDim; j++) {
        out[(i + b) * s.outputDim + j] =
          (o[b * s.outputDim + j] as number) * (s.yStd[j] as number) + (s.yMean[j] as number);
      }
    }
  }
  return out;
}

export function evaluateRows(s: MlpTrainerState, d: Dataset, rows: Int32Array): RegressionMetrics {
  const pred = predictRows(s, d, rows);
  const rmse: Record<string, number> = {};
  const mae: Record<string, number> = {};
  const r2: Record<string, number> = {};
  const rel: Record<string, number | null> = {};
  for (let j = 0; j < s.outputDim; j++) {
    const name = d.outputNames[j] as string;
    let se = 0;
    let ae = 0;
    let mean = 0;
    for (let i = 0; i < rows.length; i++)
      mean += d.y[(rows[i] as number) * s.outputDim + j] as number;
    mean /= Math.max(1, rows.length);
    let tot = 0;
    let relSum = 0;
    for (let i = 0; i < rows.length; i++) {
      const t = d.y[(rows[i] as number) * s.outputDim + j] as number;
      const p = pred[i * s.outputDim + j] as number;
      se += (p - t) ** 2;
      ae += Math.abs(p - t);
      tot += (t - mean) ** 2;
      relSum += d.outputTransform[j] === "log10" ? Math.abs(10 ** (p - t) - 1) : 0;
    }
    const n = Math.max(1, rows.length);
    rmse[name] = Math.sqrt(se / n);
    mae[name] = ae / n;
    r2[name] = tot > 0 ? 1 - se / tot : 0;
    rel[name] = d.outputTransform[j] === "log10" ? (100 * relSum) / n : null;
  }
  return {
    rmse,
    mae,
    r2,
    meanRelativeErrorPercent: rel,
    normalizedLoss: meanLoss(
      { ...s, params: s.bestParams },
      new Mlp(
        { sizes: [s.inputDim, ...s.config.hidden, s.outputDim], activation: s.config.activation },
        s.bestParams,
      ),
      d,
      rows,
    ),
    n: rows.length,
  };
}

export function evaluateTest(s: MlpTrainerState, d: Dataset): RegressionMetrics {
  return evaluateRows(s, d, splitIndices(d.n, s.config).test);
}

// ───────────────────────────── export ─────────────────────────────

export interface ExportOptions {
  kind: ModelKind;
  name: string;
  profile: string;
  source: string;
  notes?: string[];
  extra?: Record<string, unknown>;
}

/** Packs the best weights into an `ams-model` file with the test-set metrics. */
export function exportMlpModel(s: MlpTrainerState, d: Dataset, opt: ExportOptions): MlModelFile {
  const sizes = [s.inputDim, ...s.config.hidden, s.outputDim];
  const mlp = new Mlp({ sizes, activation: s.config.activation }, s.bestParams.slice());
  const test = evaluateTest(s, d);
  const metrics: Record<string, number> = {
    bestValLoss: s.bestVal,
    bestEpoch: s.bestEpoch,
    epochs: s.epoch,
    testNormalizedLoss: test.normalizedLoss,
    testN: test.n,
    paramCount: paramCount(sizes),
    forwardMacs: forwardMacs(sizes),
  };
  for (const name of d.outputNames) {
    metrics[`testRmse_${name}`] = test.rmse[name] as number;
    metrics[`testR2_${name}`] = test.r2[name] as number;
    const rel = test.meanRelativeErrorPercent[name];
    if (rel !== null && rel !== undefined) metrics[`testRelErrPct_${name}`] = rel;
  }
  return {
    format: MODEL_FORMAT,
    version: MODEL_VERSION,
    kind: opt.kind,
    name: opt.name,
    networks: { main: packNetwork(mlp) },
    preprocessing: {
      inputs: { names: d.inputNames, mean: s.xMean, std: s.xStd },
      outputs: { names: d.outputNames, mean: s.yMean, std: s.yStd, transform: d.outputTransform },
      extra: opt.extra ?? {},
    },
    training: {
      seed: s.config.seed,
      profile: opt.profile,
      source: opt.source,
      samples: d.n,
      iterations: s.epoch,
      hyperparameters: {
        hidden: s.config.hidden,
        activation: s.config.activation,
        loss: s.config.loss,
        batchSize: s.config.batchSize,
        lr: s.config.adam.lr,
        weightDecay: s.config.adam.weightDecay,
        patience: s.config.patience,
        stopReason: s.stopReason,
      },
      metrics,
      curves: { train: thinCurve(s.trainCurve), val: thinCurve(s.valCurve) },
      notes: opt.notes ?? [],
    },
  };
}

// ───────────────────────────── (de)serialization ─────────────────────────────

type Json = Record<string, unknown>;

/** JSON-safe form of the trainer state (arrays as exact float64 base64). */
export function serializeMlpTrainer(s: MlpTrainerState): Json {
  return {
    ...s,
    params: encodeF64(s.params),
    bestParams: encodeF64(s.bestParams),
    adam: { t: s.adam.t, m: encodeF64(s.adam.m), v: encodeF64(s.adam.v) },
    bestVal: Number.isFinite(s.bestVal) ? s.bestVal : null,
  };
}

export function deserializeMlpTrainer(j: Json): MlpTrainerState {
  const adam = j.adam as { t: number; m: string; v: string };
  return {
    ...(j as unknown as MlpTrainerState),
    params: decodeF64(j.params as string),
    bestParams: decodeF64(j.bestParams as string),
    adam: { t: adam.t, m: decodeF64(adam.m), v: decodeF64(adam.v) },
    bestVal: j.bestVal === null ? Number.POSITIVE_INFINITY : (j.bestVal as number),
  };
}
