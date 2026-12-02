/**
 * ML Predictor fallback (SPEC §5.1, §5.4): Y = f(X') by transparent heuristics so the system works
 * before models are trained (M3b replaces it through the `MLPredictor` interface). Also a
 * `CalibratedPredictor` wrapper that applies the multiplicative corrections learned by the
 * FeedbackProcessor from observed-vs-forecast ratios.
 *
 * The heuristic deliberately knows only the features X' and the strategy S (like a learned model):
 * it does not see the local solution structure, so it is optimistic for localized problems and the
 * feedback loop has to correct it.
 */
import type { ExecutionForecast } from "../control.ts";
import type { TaskFeatures } from "../domain.ts";
import type { MLPredictor } from "../modules.ts";
import type { Strategy } from "../strategy.ts";
import { METHOD_PROFILES, nodeStepCost } from "./methods.ts";

/** Parallel speedup of p units on `tasks` independent subtasks: p / (1 + 0.04·(p−1)). */
export function parallelSpeedup(units: number, tasks: number): number {
  const p = Math.max(1, Math.min(units, tasks));
  return p / (1 + 0.04 * (p - 1));
}

/** Parallel units a strategy can use: Σ capacity of its available resources. */
export function strategyUnits(strategy: Strategy): number {
  return Math.max(
    1,
    strategy.resources
      .filter((r) => r.available)
      .reduce((acc, r) => acc + r.capacity * r.relativeSpeed, 0),
  );
}

/** Rough number of concurrent subtasks implied by the decomposition level. */
export function levelParallelism(level: Strategy["level"]): number {
  if (level === "L5") return 81;
  if (level === "L4") return 16;
  return 1;
}

export class HeuristicMLPredictor implements MLPredictor {
  predict(features: TaskFeatures, strategy: Strategy): ExecutionForecast {
    const profile = METHOD_PROFILES[strategy.method];
    const d = features.dimension ?? 1;
    const nodes = Math.max(1, features.N);
    const perAxis = nodes ** (1 / d);
    const rough = 1 + features.nu + features.H + 0.5 * features.G;
    const adaptiveBelief = 1 / (1 + profile.adaptivity * 2 * rough);
    const errorFactor = d >= 2 ? (profile.errorFactor2d ?? 1) : 1;
    const error =
      profile.errorConst * rough * adaptiveBelief * perAxis ** -profile.order * errorFactor;
    const steps = Math.max(1, 2 * perAxis ** profile.stepExponent);
    const seq =
      nodes * steps * nodeStepCost(profile, d) * (1 + 0.5 * features.nu + 0.3 * features.H);
    const speedup = parallelSpeedup(strategyUnits(strategy), levelParallelism(strategy.level));
    const timeMs = seq / speedup + 0.0005 * Math.sqrt(nodes);
    const memoryMB = (nodes * profile.bytesPerNode) / 1e6;
    return { timeMs, error, memoryMB, nodes, source: "heuristic" };
  }
}

/** The learned predictor's coverage twin of a method it was not trained on (FEM → FDM, …). */
const COVERED_TWIN: Partial<Record<Strategy["method"], Strategy["method"]>> = {
  FEM: "FDM",
  AdaptiveFEM: "AdaptiveFDM",
};

/**
 * Keeps the heuristic fallback of a method the learned predictor does not cover (FEM, AdaptiveFEM)
 * on the learned predictor's scale. The forecast stays the heuristic one (and is labelled
 * `source: "heuristic"`), but its error and time are multiplied by the ratio of the learned to the
 * heuristic forecast of the covered twin method (FDM / AdaptiveFDM) for the same task and strategy:
 * the heuristic's relation FEM-vs-FDM is kept, its level — optimistic by orders of magnitude on the
 * heterogeneous problems, which the feedback loop would only correct after the first run — is that
 * of the trained model. Such a forecast is labelled `source: "anchored"` (neither the model's nor the
 * plain heuristic's number, SPEC §9). Without a trained model (the twin's forecast is itself
 * heuristic) it is the identity and stays `heuristic`, so heuristic-only runs are unchanged.
 */
export class ScaleAnchoredPredictor implements MLPredictor {
  private readonly heuristic = new HeuristicMLPredictor();

  constructor(private readonly inner: MLPredictor) {}

  predict(features: TaskFeatures, strategy: Strategy): ExecutionForecast {
    const base = this.inner.predict(features, strategy);
    const twin = COVERED_TWIN[strategy.method];
    if (twin === undefined || base.source !== "heuristic") return base;
    const twinStrategy: Strategy = { ...strategy, method: twin };
    const learned = this.inner.predict(features, twinStrategy);
    if (learned.source === "heuristic") return base;
    const heuristic = this.heuristic.predict(features, twinStrategy);
    if (!(heuristic.error > 0) || !(heuristic.timeMs > 0)) return base;
    return {
      ...base,
      error: (base.error * learned.error) / heuristic.error,
      timeMs: (base.timeMs * learned.timeMs) / heuristic.timeMs,
      source: "anchored",
    };
  }
}

/** Multiplicative corrections per method learned from feedback (FeedbackProcessor). */
export interface Calibration {
  error: number;
  time: number;
}

export class CalibratedPredictor implements MLPredictor {
  readonly calibration = new Map<string, Calibration>();

  constructor(private readonly inner: MLPredictor) {}

  predict(features: TaskFeatures, strategy: Strategy): ExecutionForecast {
    const base = this.inner.predict(features, strategy);
    const c = this.calibration.get(strategy.method);
    if (!c) return base;
    return { ...base, error: base.error * c.error, timeMs: base.timeMs * c.time };
  }

  /**
   * Blend an observed/forecast ratio into the correction of `method`: the target correction is
   * `current·ratio` (the forecast already contains the current correction); geometric EMA 0.3/0.7.
   */
  update(method: string, ratio: { error?: number; time?: number }): void {
    const cur = this.calibration.get(method) ?? { error: 1, time: 1 };
    const blend = (old: number, r: number | undefined): number =>
      r === undefined || !Number.isFinite(r) || r <= 0
        ? old
        : Math.min(100, Math.max(0.01, old ** 0.3 * (old * r) ** 0.7));
    this.calibration.set(method, {
      error: blend(cur.error, ratio.error),
      time: blend(cur.time, ratio.time),
    });
  }
}
