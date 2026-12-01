/** `ams analyze <spec>` — Problem Analyzer + Complexity Estimator: X, C(X) and the strategy tier. */
import {
  ComplexityEstimatorImpl,
  DEFAULT_COMPLEXITY_CONFIG,
  ProblemAnalyzerImpl,
} from "../../src/index.ts";
import {
  loadComplexityConfig,
  loadResources,
  loadSpec,
  parseArgs,
  print,
  round,
} from "./shared.ts";

const TIER_STRATEGY = {
  base: "uniform discretization, sequential execution, classic method, no local adaptation",
  adaptive:
    "local mesh refinement, adaptive time step, more accurate method, local decomposition (L4)",
  intelligent:
    "full multi-level decomposition (L5), parallel execution, subtask→resource distribution, automatic method choice, dynamic resource management",
} as const;

export async function analyze(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const { spec, fixture } = loadSpec(p);
  const config = loadComplexityConfig(p);
  const { resources } = loadResources(p);
  const analysis = new ProblemAnalyzerImpl(resources).analyze(spec);
  const estimator = new ComplexityEstimatorImpl(config);
  const b = estimator.breakdown(analysis.features);
  print({
    problem: spec.problem,
    ...(fixture ? { fixture } : {}),
    title: spec.title ?? null,
    tolerance: spec.tolerance,
    timeBudgetMs: spec.timeBudgetMs,
    features: analysis.features,
    featureSources: analysis.model.provenance,
    domain: analysis.domain,
    discretization: analysis.discretization,
    timeDependent: analysis.model.timeDependent,
    kernel: analysis.model.kernel,
    complexity: {
      value: round(b.complexity, 6),
      raw: round(b.raw, 6),
      normalized: b.normalized,
      contributions: b.contributions,
      formula: "C(X) = clamp(w1·N~ + w2·G~ + w3·H~ + w4·nu~ − w5·R~)",
    },
    tier: b.tier,
    strategy: TIER_STRATEGY[b.tier],
    config: {
      weights: config.weights,
      thresholds: config.thresholds,
      bounds: config.bounds,
      defaultsUsed: JSON.stringify(config) === JSON.stringify(DEFAULT_COMPLEXITY_CONFIG),
    },
  });
  return 0;
}
