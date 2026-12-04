/**
 * A fully specified run of the production MLP trainer (`createMlpTrainer` + `trainMlpChunk`) for
 * replay in an independent library (M3g reference cross-check). Everything the replay needs is in
 * the output: the standardised train / validation rows, the initial weights, the loss and the Adam
 * settings, plus the trainer's per-epoch losses to compare with.
 *
 * To make the replay exact up to floating-point precision the run is pinned down: full-batch Adam
 * (one minibatch per epoch, so the shuffling order does not matter), patience above the epoch count
 * (no early stop, no learning-rate halving) and initial weights rounded to float32, so a float32
 * library starts from the identical point. The problem is a fixed smooth regression (4 → 2).
 */
import { type Dataset, DatasetBuilder } from "./dataset.ts";
import { type Activation, type LossKind, type ParamTensor, paramLayout } from "./mlp.ts";
import {
  createMlpTrainer,
  DEFAULT_MLP_CONFIG,
  type MlpTrainConfig,
  type MlpTrainerState,
  splitIndices,
  trainMlpChunk,
} from "./mlp-trainer.ts";
import { Rng } from "./rng.ts";

export interface TraceOptions {
  seed: number;
  epochs: number;
  hidden: number[];
  activation: Activation;
  loss: LossKind;
  lr: number;
  rows: number;
}

export const DEFAULT_TRACE: TraceOptions = {
  seed: 1,
  epochs: 300,
  hidden: [16, 16],
  activation: "tanh",
  loss: "huber",
  lr: DEFAULT_MLP_CONFIG.adam.lr,
  rows: 256,
};

export interface MlpTrace {
  problem: string;
  config: {
    sizes: number[];
    activation: Activation;
    loss: LossKind;
    huberDelta: number;
    adam: { lr: number; beta1: number; beta2: number; eps: number; weightDecay: number };
    epochs: number;
    batch: "full";
  };
  layout: ParamTensor[];
  /** Initial weights (float32-representable), flat in `layout` order. */
  init: number[];
  /** Weights after the last epoch. */
  final: number[];
  /** Standardised rows (row-major), exactly what the trainer feeds the network. */
  train: { n: number; x: number[]; y: number[] };
  val: { n: number; x: number[]; y: number[] };
  /** Per epoch: loss of the full training batch before the Adam step. */
  trainCurve: number[];
  /** Per epoch: validation loss after the Adam step. */
  valCurve: number[];
  stopReason: MlpTrainerState["stopReason"];
}

/** y₁ = sin(1.5·x₁) + 0.5·x₂·x₃, y₂ = exp(0.4·x₄) − 0.3·x₁² + 0.05·noise, x ~ U(−2, 2)⁴. */
function traceDataset(seed: number, rows: number): Dataset {
  const rng = new Rng(seed ^ 0x2545f491);
  const b = new DatasetBuilder(["x1", "x2", "x3", "x4"], ["y1", "y2"], ["none", "none"], {
    generator: "ams-trace",
  });
  for (let i = 0; i < rows; i++) {
    const x = [0, 0, 0, 0].map(() => rng.uniform(-2, 2));
    const [x1, x2, x3, x4] = x as [number, number, number, number];
    b.add(x, [
      Math.sin(1.5 * x1) + 0.5 * x2 * x3,
      Math.exp(0.4 * x4) - 0.3 * x1 * x1 + 0.05 * rng.normal(),
    ]);
  }
  return b.build();
}

function standardised(
  s: MlpTrainerState,
  d: Dataset,
  rows: Int32Array,
): { n: number; x: number[]; y: number[] } {
  const x: number[] = [];
  const y: number[] = [];
  for (const r of rows) {
    for (let j = 0; j < s.inputDim; j++) {
      x.push(
        ((d.x[r * s.inputDim + j] as number) - (s.xMean[j] as number)) / (s.xStd[j] as number),
      );
    }
    for (let j = 0; j < s.outputDim; j++) {
      y.push(
        ((d.y[r * s.outputDim + j] as number) - (s.yMean[j] as number)) / (s.yStd[j] as number),
      );
    }
  }
  return { n: rows.length, x, y };
}

export function mlpTrainingTrace(opts: Partial<TraceOptions> = {}): MlpTrace {
  const o: TraceOptions = { ...DEFAULT_TRACE, ...opts };
  const data = traceDataset(o.seed, o.rows);
  const cfg: MlpTrainConfig = {
    ...DEFAULT_MLP_CONFIG,
    seed: o.seed,
    hidden: o.hidden,
    activation: o.activation,
    loss: o.loss,
    adam: { ...DEFAULT_MLP_CONFIG.adam, lr: o.lr },
    batchSize: data.n,
    maxEpochs: o.epochs,
    // The learning rate halves every ⌊patience/3⌋ epochs without improvement: never within the run.
    patience: 3 * (o.epochs + 1),
    valFraction: 0.2,
    testFraction: 0,
  };
  const state = createMlpTrainer(cfg, data);
  for (let i = 0; i < state.params.length; i++) {
    state.params[i] = Math.fround(state.params[i] as number);
  }
  state.bestParams = state.params.slice();
  const init = Array.from(state.params);
  trainMlpChunk(state, data, o.epochs);
  const split = splitIndices(data.n, cfg);
  const sizes = [data.inputDim, ...o.hidden, data.outputDim];
  return {
    problem:
      "y1 = sin(1.5·x1) + 0.5·x2·x3, y2 = exp(0.4·x4) − 0.3·x1² + 0.05·noise, x ~ U(−2, 2)^4 (float32), inputs and targets standardised on the train split",
    config: {
      sizes,
      activation: o.activation,
      loss: o.loss,
      huberDelta: cfg.huberDelta,
      adam: { ...cfg.adam },
      epochs: state.epoch,
      batch: "full",
    },
    layout: paramLayout(sizes),
    init,
    final: Array.from(state.params),
    train: standardised(state, data, split.train),
    val: standardised(state, data, split.val),
    trainCurve: [...state.trainCurve],
    valCurve: [...state.valCurve],
    stopReason: state.stopReason,
  };
}
