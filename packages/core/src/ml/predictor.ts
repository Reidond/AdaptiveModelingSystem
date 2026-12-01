/**
 * ML Predictor inference (SPEC §5.1, thesis 3.4–3.5): `X → preprocessing P → X' → Y = f_ML(X')`.
 *
 * `MLPredictorModel` implements the `MLPredictor` interface of the Decision Engine from an
 * `ams-model` file (kind `mlp-predictor`). The network predicts the *sequential* single-unit
 * forecast (log₁₀ time, error, nodes) of a (task, strategy) pair; the known parallel model of
 * the heuristic predictor (`parallelSpeedup`) turns it into the strategy's wall time. A missing or
 * invalid model, or a method the model was not trained on (e.g. TMM), falls back to the heuristic
 * predictor with a warning — never a crash (SPEC §5.4).
 */
import type { ExecutionForecast } from "../control.ts";
import type { TaskFeatures } from "../domain.ts";
import { METHOD_PROFILES } from "../intelligence/methods.ts";
import {
  HeuristicMLPredictor,
  levelParallelism,
  parallelSpeedup,
  strategyUnits,
} from "../intelligence/predictor.ts";
import type { MLPredictor } from "../modules.ts";
import type { Strategy } from "../strategy.ts";
import type { Mlp } from "./mlp.ts";
import { type MlModelFile, parseModelFile, unpackNetwork } from "./model.ts";

/** Names of the network inputs, in order (the model file stores them too). */
export const PREDICTOR_INPUT_NAMES = [
  "log10N",
  "G",
  "H",
  "nu",
  "dimension",
  "log10Epsilon",
  "coupling",
  "isUniform",
  "isAdaptive",
  "log10h",
  "log10tau",
  "hasTau",
  "log2AdaptiveRange",
] as const;

export const PREDICTOR_OUTPUT_NAMES = ["timeMs", "error", "nodes"] as const;

/** Methods the trained predictor covers (finite-difference family); others use the fallback. */
export const PREDICTOR_METHODS = ["FDM", "AdaptiveFDM", "FDTD"] as const;

/** Feature version stored in the model so incompatible future feature sets are rejected. */
export const PREDICTOR_FEATURE_VERSION = 1;

const log10 = (x: number): number => Math.log10(Math.max(x, 1e-300));

/** X' = P(X, S): the network input vector for a (task, strategy) pair. */
export function predictorInputs(features: TaskFeatures, strategy: Strategy): number[] {
  const p = strategy.params;
  const adaptive = strategy.method === "AdaptiveFDM" || strategy.method === "AdaptiveFEM";
  const hasRange = p.hMin !== undefined && p.hMax !== undefined && p.hMax > 0 && p.hMin > 0;
  return [
    log10(features.N),
    features.G,
    features.H,
    features.nu,
    (features.dimension ?? 1) / 3,
    log10(features.accuracyTarget ?? p.epsilon),
    features.coupling ?? 0,
    adaptive ? 0 : 1,
    adaptive ? 1 : 0,
    p.h !== undefined ? log10(p.h) : 0,
    p.tau !== undefined ? log10(p.tau) : 0,
    p.tau !== undefined ? 1 : 0,
    hasRange ? Math.log2((p.hMax as number) / (p.hMin as number)) : 0,
  ];
}

export interface PredictorLoadResult {
  predictor: MLPredictorModel;
  /** Why the heuristic fallback is used instead (absent when the model is active). */
  warning?: string;
}

export class MLPredictorModel implements MLPredictor {
  private readonly net: Mlp | null;
  private readonly fallback: MLPredictor;
  private readonly scratch: Float64Array[];
  private readonly outBuf: Float64Array;
  /** Set when the model is missing/invalid and the heuristic is used for everything. */
  readonly warning: string | undefined;
  readonly modelName: string | null;

  constructor(
    private readonly model: MlModelFile | null,
    fallback: MLPredictor = new HeuristicMLPredictor(),
    warning?: string,
  ) {
    this.fallback = fallback;
    this.warning = warning;
    this.modelName = model?.name ?? null;
    let net: Mlp | null = null;
    if (model) {
      try {
        net = unpackNetwork(model.networks.main as never);
      } catch (e) {
        this.warning = `invalid predictor network: ${(e as Error).message}`;
      }
    }
    this.net = net;
    this.scratch = net ? net.scratch() : [];
    this.outBuf = new Float64Array(net ? net.outputDim : 0);
  }

  /** Builds a predictor from untrusted JSON (text or object); never throws. */
  static fromJson(input: unknown, fallback?: MLPredictor): PredictorLoadResult {
    const parsed = parseModelFile(input, "mlp-predictor");
    if (!parsed.ok) {
      return {
        predictor: new MLPredictorModel(
          null,
          fallback,
          `${parsed.error}; using heuristic fallback`,
        ),
        warning: parsed.error,
      };
    }
    const m = parsed.model;
    const inputs = m.preprocessing.inputs;
    const net = m.networks.main;
    if (
      !inputs ||
      !m.preprocessing.outputs ||
      inputs.names.length !== PREDICTOR_INPUT_NAMES.length ||
      net?.sizes[0] !== PREDICTOR_INPUT_NAMES.length ||
      net.sizes[net.sizes.length - 1] !== PREDICTOR_OUTPUT_NAMES.length
    ) {
      const warning = "predictor model has an unexpected feature layout; using heuristic fallback";
      return { predictor: new MLPredictorModel(null, fallback, warning), warning };
    }
    return { predictor: new MLPredictorModel(m, fallback) };
  }

  get active(): boolean {
    return this.net !== null && this.model !== null;
  }

  /** Raw sequential forecast of the network (no parallel model); `null` when inactive. */
  predictSequential(
    features: TaskFeatures,
    strategy: Strategy,
  ): { timeMs: number; error: number; nodes: number } | null {
    const net = this.net;
    const pre = this.model?.preprocessing;
    if (!net || !pre?.inputs || !pre.outputs) return null;
    if (!(PREDICTOR_METHODS as readonly string[]).includes(strategy.method)) return null;
    const x = predictorInputs(features, strategy);
    for (let i = 0; i < x.length; i++) {
      x[i] = ((x[i] as number) - (pre.inputs.mean[i] as number)) / (pre.inputs.std[i] as number);
    }
    net.forwardOne(x, this.outBuf, this.scratch);
    const out = new Array<number>(this.outBuf.length);
    for (let j = 0; j < out.length; j++) {
      const v =
        (this.outBuf[j] as number) * (pre.outputs.std[j] as number) +
        (pre.outputs.mean[j] as number);
      out[j] = pre.outputs.transform[j] === "log10" ? 10 ** Math.min(300, Math.max(-300, v)) : v;
    }
    const [timeMs, error, nodes] = out as [number, number, number];
    if (![timeMs, error, nodes].every((v) => Number.isFinite(v) && v >= 0)) return null;
    return { timeMs, error, nodes };
  }

  predict(features: TaskFeatures, strategy: Strategy): ExecutionForecast {
    const seq = this.predictSequential(features, strategy);
    if (!seq) return this.fallback.predict(features, strategy);
    const profile = METHOD_PROFILES[strategy.method];
    const speedup = parallelSpeedup(strategyUnits(strategy), levelParallelism(strategy.level));
    return {
      timeMs: seq.timeMs / speedup,
      error: seq.error,
      memoryMB: (seq.nodes * profile.bytesPerNode) / 1e6,
      nodes: seq.nodes,
      source: "ml",
    };
  }
}
