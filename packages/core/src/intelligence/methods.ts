/**
 * Adaptive method selection (SPEC §3.3, thesis 2.16, 2.20–2.22):
 *
 *   F(m) = w_A·A(m) − w_T·T̂(m) − w_R·R̂(m) + w_S·S(m),   m* = argmax F(m)
 *
 * over the method catalog M, restricted to *executable* methods applicable to the problem.
 * A (forecast accuracy), T̂ (time), R̂ (resource need) and S (stability) are normalized to [0, 1]
 * by heuristic profiles (the SPEC §5.4 fallback of the ML predictor); the selector is re-evaluated
 * for every subdomain and after every adaptation step.
 */
import { methodCatalog } from "../catalog.ts";
import type { MethodId, TaskFeatures } from "../domain.ts";
import type { ObjectiveWeights, ProblemId } from "../problems.ts";
import type { KernelKind } from "./analyzer.ts";
import type { ComplexityEstimatorImpl } from "./complexity.ts";
import { clamp } from "./prng.ts";

/** Heuristic profile of a method: what the (fallback) predictor believes about it. */
export interface MethodProfile {
  /** Convergence order p (error ∝ hᵖ). */
  order: number;
  /** Error constant of the predictor's belief: ε ≈ errorConst·s·(h/L)ᵖ. */
  errorConst: number;
  /** Believed benefit of local adaptation (shrinks the roughness factor). */
  adaptivity: number;
  /** Cost per node-step on one edge-cpu unit, in milliseconds (decomposition estimate). */
  nodeStepMs: number;
  /** Bytes of state per node. */
  bytesPerNode: number;
  /** Time-step count exponent: steps ≈ n^stepExponent, n = nodes per axis. */
  stepExponent: number;
  /** Heuristic scores used by F(m). */
  accuracy: number;
  accuracyPenalty: number;
  time: number;
  resource: number;
  stability: number;
}

export const METHOD_PROFILES: Record<MethodId, MethodProfile> = {
  FDM: {
    order: 2,
    errorConst: 3,
    adaptivity: 0,
    nodeStepMs: 4e-5,
    bytesPerNode: 256,
    stepExponent: 1,
    accuracy: 0.8,
    accuracyPenalty: 0.6,
    time: 0.3,
    resource: 0.2,
    stability: 0.7,
  },
  AdaptiveFDM: {
    order: 2,
    errorConst: 3,
    adaptivity: 0.35,
    nodeStepMs: 5.2e-5,
    bytesPerNode: 330,
    stepExponent: 1,
    accuracy: 0.9,
    accuracyPenalty: 0.25,
    time: 0.45,
    resource: 0.35,
    stability: 0.8,
  },
  FDTD: {
    order: 2,
    errorConst: 3,
    adaptivity: 0,
    nodeStepMs: 3.2e-5,
    bytesPerNode: 256,
    stepExponent: 1,
    accuracy: 0.8,
    accuracyPenalty: 0.55,
    time: 0.25,
    resource: 0.2,
    stability: 0.65,
  },
  TMM: {
    order: 4,
    errorConst: 0.5,
    adaptivity: 0,
    nodeStepMs: 1e-5,
    bytesPerNode: 128,
    stepExponent: 0,
    accuracy: 1,
    accuracyPenalty: 0,
    time: 0.05,
    resource: 0.05,
    stability: 1,
  },
  // Catalog-only methods (not executable): kept so that the explanation can show them rejected.
  FEM: {
    order: 2,
    errorConst: 2.5,
    adaptivity: 0.1,
    nodeStepMs: 0.00012,
    bytesPerNode: 512,
    stepExponent: 1.5,
    accuracy: 0.85,
    accuracyPenalty: 0.3,
    time: 0.7,
    resource: 0.6,
    stability: 0.85,
  },
  AdaptiveFEM: {
    order: 2,
    errorConst: 2.5,
    adaptivity: 0.4,
    nodeStepMs: 0.00016,
    bytesPerNode: 640,
    stepExponent: 1.5,
    accuracy: 0.92,
    accuracyPenalty: 0.2,
    time: 0.8,
    resource: 0.7,
    stability: 0.85,
  },
  FVM: {
    order: 2,
    errorConst: 3,
    adaptivity: 0,
    nodeStepMs: 6e-5,
    bytesPerNode: 300,
    stepExponent: 1.5,
    accuracy: 0.8,
    accuracyPenalty: 0.4,
    time: 0.4,
    resource: 0.3,
    stability: 0.8,
  },
  BEM: {
    order: 1,
    errorConst: 3,
    adaptivity: 0,
    nodeStepMs: 0.0002,
    bytesPerNode: 800,
    stepExponent: 0,
    accuracy: 0.85,
    accuracyPenalty: 0.3,
    time: 0.6,
    resource: 0.7,
    stability: 0.9,
  },
  RCWA: {
    order: 4,
    errorConst: 0.5,
    adaptivity: 0,
    nodeStepMs: 1.6e-5,
    bytesPerNode: 160,
    stepExponent: 0,
    accuracy: 1,
    accuracyPenalty: 0,
    time: 0.1,
    resource: 0.1,
    stability: 1,
  },
};

/** Criteria weights (w_A, w_T, w_R, w_S) of F(m). */
export interface MethodWeights {
  A: number;
  T: number;
  R: number;
  S: number;
}

/** Derive F(m) weights from the user's J = αE + βT + γQ priorities; stability keeps a fixed 0.2. */
export function methodWeightsFromObjectives(o: ObjectiveWeights): MethodWeights {
  const total = o.alpha + o.beta + o.gamma || 1;
  return {
    A: (0.8 * o.alpha) / total,
    T: (0.8 * o.beta) / total,
    R: (0.8 * o.gamma) / total,
    S: 0.2,
  };
}

export interface MethodScore {
  method: MethodId;
  executable: boolean;
  applicable: boolean;
  blocked: boolean;
  /** Normalized criteria in [0, 1]. */
  A: number;
  T: number;
  R: number;
  S: number;
  /** F(m); present for every method, but only meaningful when `eligible`. */
  F: number;
  /** executable ∧ applicable ∧ ¬blocked. */
  eligible: boolean;
  reasons: string[];
}

export interface MethodContext {
  problem: ProblemId;
  kernel: KernelKind;
  /** Features of the (sub)domain the selection is made for. */
  features: TaskFeatures;
  /** Local complexity indicator ℓ ∈ [0, 1] of the (sub)domain. */
  local: number;
  weights: MethodWeights;
  /** Methods excluded after failures (error handling). */
  blocked?: readonly MethodId[];
  /** Whether a solver for (m, problem) is registered; defaults to the catalog flag. */
  isExecutable?: (method: MethodId, problem: ProblemId) => boolean;
}

/** Score every catalog method for one (sub)domain. */
export function scoreMethods(
  ctx: MethodContext,
  estimator: ComplexityEstimatorImpl,
): MethodScore[] {
  const n = estimator.normalize(ctx.features);
  const rough = clamp((ctx.local + n.H + n.nu + n.G) / 2.5);
  return methodCatalog.map((entry) => {
    const profile = METHOD_PROFILES[entry.id];
    const reasons: string[] = [];
    const catalogExecutable = entry.executable;
    const executable = ctx.isExecutable
      ? ctx.isExecutable(entry.id, ctx.problem)
      : catalogExecutable;
    if (!catalogExecutable) reasons.push("not executable: catalog reference method only");
    else if (!executable) reasons.push(`no solver registered for ${entry.id} on ${ctx.problem}`);
    const applicable = entry.problems.includes(ctx.problem);
    if (catalogExecutable && !applicable) reasons.push(`not applicable to ${ctx.problem}`);
    const blocked = ctx.blocked?.includes(entry.id) ?? false;
    if (blocked) reasons.push("blocked after a failed run");
    let accuracy = profile.accuracy;
    if (entry.id === "FDM" && ctx.kernel === "wave") accuracy -= 0.1;
    if (entry.id === "FDTD" && ctx.kernel === "wave") accuracy += 0.1;
    const A = clamp(accuracy - profile.accuracyPenalty * rough);
    const T = clamp(profile.time * (0.4 + 0.6 * n.N));
    const R = clamp(profile.resource * (0.5 + 0.5 * n.N));
    const S = profile.stability;
    const F = ctx.weights.A * A - ctx.weights.T * T - ctx.weights.R * R + ctx.weights.S * S;
    const eligible = executable && applicable && !blocked;
    return { method: entry.id, executable, applicable, blocked, A, T, R, S, F, eligible, reasons };
  });
}

/** m* = argmax F(m) over eligible methods (ties → catalog order); `undefined` when none. */
export function selectMethod(scores: readonly MethodScore[]): MethodScore | undefined {
  let best: MethodScore | undefined;
  for (const s of scores) {
    if (s.eligible && (best === undefined || s.F > best.F + 1e-12)) best = s;
  }
  return best;
}
