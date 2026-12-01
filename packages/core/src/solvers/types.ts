/**
 * Types shared by the solver modules.
 */
import type { Scheme } from "./diffusion.ts";

/**
 * Solver variants of the thesis comparisons:
 *  - `reference`: the trusted answer (analytic / spectral where one exists, else the fine grid);
 *  - `uniform`:   uniform discretisation with the problem's default fine step;
 *  - `coarse`:    uniform coarse discretisation (P2 h = 0.05, P3 256 cells);
 *  - `adaptive`:  the adaptive method (AdaptiveFDM / adaptive spectral sampling / grid selection).
 */
export const VARIANTS = ["reference", "uniform", "coarse", "adaptive"] as const;
export type Variant = (typeof VARIANTS)[number];

/** Per-run overrides derived from `MethodParams` (Θ) by the `Solver` adapters. */
export interface RunOverrides {
  /** Space step h for uniform variants. */
  h?: number;
  /** Time step τ. */
  tau?: number;
  hMin?: number;
  hMax?: number;
  scheme?: Scheme | "leapfrog";
  /** Target tolerance ε (P4 adaptive grid selection, P5 adaptive sampling). */
  epsilon?: number;
}

/** Density of the dense evaluation grid used to compare profiles (points). */
export const DENSE_POINTS = 401;
