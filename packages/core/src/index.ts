/**
 * @ams/core — public surface.
 * Pure TypeScript: runs in a Cloudflare Worker, a browser Web Worker and Node.
 */
export * from "./catalog.ts";
export * from "./control.ts";
export * from "./domain.ts";
export * from "./experiments/index.ts";
export * from "./metrics/index.ts";
export * from "./modules.ts";
export * from "./problems.ts";
export * from "./solvers/index.ts";
export * from "./solvers/real.ts";
export * from "./strategy.ts";
export * from "./timing.ts";
export { type ValidationIssue, type ValidationResult, validateProblemSpec } from "./validate.ts";

/** Product names (SPEC header). */
export const PRODUCT_NAME = {
  uk: "Інтелектуальна система адаптивного чисельного моделювання",
  en: "Intelligent Adaptive Numerical Modeling System",
  short: "AMS",
} as const;

// M2b — intelligence core (analyzer, complexity, decomposition, decision engine, adaptive loop),
// scheduler + resource manager, virtual cluster, in-memory knowledge base.
export * from "./cluster/index.ts";
export * from "./intelligence/index.ts";
export * from "./kb/index.ts";
// M3b — ML/RL: MLP + PPO trainers, datasets, model format, TS inference.
export * from "./ml/index.ts";
export * from "./scheduler/index.ts";
