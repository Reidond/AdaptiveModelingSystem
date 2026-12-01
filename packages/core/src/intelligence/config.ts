/**
 * Configuration of the Complexity Estimator (SPEC §3.4): normalization bounds, weights wᵢ
 * (Σwᵢ = 1) and thresholds C₁, C₂. Also the default resource inventory.
 */
import type { Resource } from "../strategy.ts";

export type Scale = "linear" | "log10";

/** Population bounds (xᵢ,min, xᵢ,max) of formula 2.23, optionally on a log10 scale. */
export interface NormalizationBound {
  min: number;
  max: number;
  scale: Scale;
}

/** Weights of C(X) = w₁Ñ + w₂G̃ + w₃H̃ + w₄ν̃ − w₅R̃. */
export interface ComplexityWeights {
  N: number;
  G: number;
  H: number;
  nu: number;
  R: number;
}

export interface ComplexityConfig {
  bounds: { N: NormalizationBound; G: NormalizationBound; H: NormalizationBound } & {
    nu: NormalizationBound;
    R: NormalizationBound;
  };
  weights: ComplexityWeights;
  thresholds: { C1: number; C2: number };
}

/**
 * Defaults. N is normalized on a log10 scale over [10², 10⁵] discrete unknowns, R over [1, 64]
 * relative capacity units. G, H, ν are dimensionless indices already in [0, 1]. Weights put the
 * emphasis on nonlinearity and heterogeneity; with them the thesis dashboard example (ν=0.75,
 * coupling=0.68, H=0.72, 2D mesh 120) gets C ≈ 0.679 (thesis reports 0.680) → Intelligent.
 */
export const DEFAULT_COMPLEXITY_CONFIG: ComplexityConfig = {
  bounds: {
    N: { min: 100, max: 100_000, scale: "log10" },
    G: { min: 0, max: 1, scale: "linear" },
    H: { min: 0, max: 1, scale: "linear" },
    nu: { min: 0, max: 1, scale: "linear" },
    R: { min: 1, max: 64, scale: "linear" },
  },
  weights: { N: 0.2, G: 0.2, H: 0.25, nu: 0.3, R: 0.05 },
  thresholds: { C1: 0.35, C2: 0.65 },
};

export interface ComplexityConfigInput {
  bounds?: Partial<Record<keyof ComplexityConfig["bounds"], Partial<NormalizationBound>>>;
  weights?: Partial<ComplexityWeights>;
  thresholds?: Partial<ComplexityConfig["thresholds"]>;
}

/**
 * Merge overrides into the defaults and validate. Weights are renormalized to Σwᵢ = 1.
 * Throws `Error` with a readable message on invalid input.
 */
export function resolveComplexityConfig(input: ComplexityConfigInput = {}): ComplexityConfig {
  const base = DEFAULT_COMPLEXITY_CONFIG;
  const bounds = { ...base.bounds };
  for (const key of Object.keys(bounds) as (keyof typeof bounds)[]) {
    const override = input.bounds?.[key];
    if (override) bounds[key] = { ...bounds[key], ...override };
    const b = bounds[key];
    if (!(b.max > b.min)) throw new Error(`bounds.${key}: max must exceed min`);
    if (b.scale === "log10" && b.min <= 0) throw new Error(`bounds.${key}: log10 needs min > 0`);
  }
  const w = { ...base.weights, ...input.weights };
  const total = w.N + w.G + w.H + w.nu + w.R;
  if (Object.values(w).some((x) => x < 0 || !Number.isFinite(x)) || !(total > 0)) {
    throw new Error("weights must be non-negative with a positive sum");
  }
  const weights: ComplexityWeights = {
    N: w.N / total,
    G: w.G / total,
    H: w.H / total,
    nu: w.nu / total,
    R: w.R / total,
  };
  const thresholds = { ...base.thresholds, ...input.thresholds };
  if (!(thresholds.C1 > 0 && thresholds.C1 < thresholds.C2 && thresholds.C2 <= 1)) {
    throw new Error("thresholds must satisfy 0 < C1 < C2 <= 1");
  }
  return { bounds, weights, thresholds };
}

// ───────────────────────────── resources ─────────────────────────────

/**
 * Default resource inventory R (SPEC §7): edge Worker threads, the browser Web Worker pool, an
 * (unavailable unless detected) WebGPU device and the always-simulated virtual cluster.
 * Memory limits: Workers are capped at 128 MB; a browser tab realistically ~2 GB.
 */
export function defaultResources(opts: { cores?: number } = {}): Resource[] {
  const cores = Math.max(1, Math.floor(opts.cores ?? 4));
  return [
    {
      id: "edge-cpu",
      kind: "edge-cpu",
      label: "Edge Worker threads",
      capacity: cores,
      memoryMB: 128,
      relativeSpeed: 1,
      available: true,
      simulated: false,
    },
    {
      id: "browser-cpu",
      kind: "browser-cpu",
      label: "Browser Web Worker pool",
      capacity: cores,
      memoryMB: 2048,
      relativeSpeed: 1,
      available: true,
      simulated: false,
    },
    {
      id: "browser-gpu",
      kind: "browser-gpu",
      label: "WebGPU (n/a unless detected)",
      capacity: 1,
      memoryMB: 1024,
      relativeSpeed: 4,
      available: false,
      simulated: false,
    },
    {
      id: "virtual-cluster",
      kind: "virtual-cluster",
      label: "Virtual cluster (simulated)",
      capacity: 32,
      memoryMB: 4096,
      relativeSpeed: 1,
      available: true,
      simulated: true,
    },
  ];
}

/** x₅ = R: relative capacity of the available, real (non-simulated) resources. */
export function resourceCapacity(resources: readonly Resource[]): number {
  return resources
    .filter((r) => r.available && !r.simulated)
    .reduce((acc, r) => acc + r.capacity * r.relativeSpeed, 0);
}
