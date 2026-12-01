/**
 * Complexity Estimator (SPEC §3.4, thesis 2.23–2.28):
 *   x̃ᵢ = clamp((xᵢ − xᵢ,min)/(xᵢ,max − xᵢ,min)),   C(X) = clamp(w₁Ñ + w₂G̃ + w₃H̃ + w₄ν̃ − w₅R̃),
 * tiers by thresholds C₁, C₂ (table 2.1), and the per-subtask complexity matrix **C** (N×K).
 */
import type { TaskFeatures } from "../domain.ts";
import type { ComplexityEstimator } from "../modules.ts";
import type { ComplexityMatrix, StrategyTier, TaskGraph } from "../strategy.ts";
import {
  type ComplexityConfig,
  type NormalizationBound,
  resolveComplexityConfig,
} from "./config.ts";
import { clamp, mean } from "./prng.ts";

export function normalizeValue(x: number, bound: NormalizationBound): number {
  const f =
    bound.scale === "log10" ? (v: number) => Math.log10(Math.max(v, 1e-300)) : (v: number) => v;
  return clamp((f(x) - f(bound.min)) / (f(bound.max) - f(bound.min)));
}

export interface NormalizedFeatures {
  N: number;
  G: number;
  H: number;
  nu: number;
  R: number;
}

export interface ComplexityBreakdown {
  normalized: NormalizedFeatures;
  /** Signed contributions wᵢ·x̃ᵢ (resources negative). */
  contributions: NormalizedFeatures;
  /** Raw (unclamped) sum. */
  raw: number;
  complexity: number;
  tier: StrategyTier;
}

/** Criteria columns of the complexity matrix **C**, in order. */
export const MATRIX_CRITERIA = [
  "size",
  "geometry",
  "heterogeneity",
  "nonlinearity",
  "communication",
  "complexity",
] as const;

export class ComplexityEstimatorImpl implements ComplexityEstimator {
  readonly config: ComplexityConfig;

  constructor(config?: ComplexityConfig) {
    this.config = config ?? resolveComplexityConfig();
  }

  normalize(features: TaskFeatures): NormalizedFeatures {
    const b = this.config.bounds;
    return {
      N: normalizeValue(features.N, b.N),
      G: normalizeValue(features.G, b.G),
      H: normalizeValue(features.H, b.H),
      nu: normalizeValue(features.nu, b.nu),
      R: normalizeValue(features.R, b.R),
    };
  }

  /** Integral complexity C(X) ∈ [0, 1] (formula 2.24 with the −w₅R̃ resource term). */
  estimate(features: TaskFeatures): number {
    return this.breakdown(features).complexity;
  }

  breakdown(features: TaskFeatures): ComplexityBreakdown {
    const n = this.normalize(features);
    const w = this.config.weights;
    const contributions: NormalizedFeatures = {
      N: w.N * n.N,
      G: w.G * n.G,
      H: w.H * n.H,
      nu: w.nu * n.nu,
      R: -w.R * n.R,
    };
    const raw =
      contributions.N + contributions.G + contributions.H + contributions.nu + contributions.R;
    const complexity = clamp(raw);
    return { normalized: n, contributions, raw, complexity, tier: this.tier(complexity) };
  }

  /** Table 2.1: C < C₁ → base; C₁ ≤ C < C₂ → adaptive; C ≥ C₂ → intelligent. */
  tier(complexity: number): StrategyTier {
    const { C1, C2 } = this.config.thresholds;
    if (complexity < C1) return "base";
    if (complexity < C2) return "adaptive";
    return "intelligent";
  }

  /**
   * Complexity matrix **C** (N×K) of the graph's compute subtasks (nodes with a `subdomain`).
   * Columns (MATRIX_CRITERIA): size, geometry, heterogeneity, nonlinearity, communication and
   * the aggregate local complexity cᵢ = clamp(w₁·sizeᵢ + w₂·geometryᵢ + w₃·hetᵢ + w₄·nlᵢ − w₅R̃).
   * Row values scale the global normalized features by the subtask's relative cost
   * mᵢ = costᵢ / mean(cost): hot subdomains inherit more heterogeneity/nonlinearity than average.
   */
  matrix(graph: TaskGraph, features: TaskFeatures): ComplexityMatrix {
    const rows = graph.nodes.filter((n) => n.subdomain !== undefined);
    const n = this.normalize(features);
    const w = this.config.weights;
    const meanCost = mean(rows.map((r) => r.cost)) || 1;
    const meanMem = mean(rows.map((r) => r.memoryMB ?? 0)) || 1;
    const values = rows.map((r) => {
      const m = r.cost / meanCost;
      const size = clamp(n.N * ((r.memoryMB ?? meanMem) / meanMem));
      const geometry = clamp(n.G * Math.sqrt(m));
      const heterogeneity = clamp(n.H * m);
      const nonlinearity = clamp(n.nu * m);
      const communication = r.communication ?? 0;
      const complexity = clamp(
        w.N * size + w.G * geometry + w.H * heterogeneity + w.nu * nonlinearity - w.R * n.R,
      );
      return [size, geometry, heterogeneity, nonlinearity, communication, complexity];
    });
    return { subtaskIds: rows.map((r) => r.id), criteria: [...MATRIX_CRITERIA], values };
  }
}
