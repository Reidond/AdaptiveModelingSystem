/**
 * @ams/core — public surface.
 * Pure TypeScript: runs in a Cloudflare Worker, a browser Web Worker and Node.
 */
export * from "./catalog.ts";
export * from "./control.ts";
export * from "./domain.ts";
export * from "./modules.ts";
export * from "./problems.ts";
export * from "./strategy.ts";
export { type ValidationIssue, type ValidationResult, validateProblemSpec } from "./validate.ts";

/** Product names (SPEC header). */
export const PRODUCT_NAME = {
  uk: "Інтелектуальна система адаптивного чисельного моделювання",
  en: "Intelligent Adaptive Numerical Modeling System",
  short: "AMS",
} as const;
