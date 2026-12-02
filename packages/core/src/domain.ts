/**
 * Domain objects of SPEC §2 — task characteristics X, domain Ω, discretization D(Ω,h),
 * method catalog M, method parameters Θ.
 *
 * Pure TypeScript + Zod: no DOM, Node or Cloudflare APIs.
 */
import { z } from "zod";

// ───────────────────────────── Ω ⊂ ℝᵈ ─────────────────────────────

/** Modeling domain Ω ⊂ ℝᵈ, d ∈ {1,2,3}: an axis-aligned box given by [lo, hi] per axis. */
export const DomainSchema = z
  .object({
    dimension: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    /** One [lo, hi] interval per axis; length must equal `dimension`. */
    bounds: z
      .array(z.tuple([z.number(), z.number()]))
      .min(1)
      .max(3),
    geometry: z.enum(["interval", "rectangle", "box", "layered"]).default("interval"),
  })
  .refine((d) => d.bounds.length === d.dimension, {
    message: "bounds must contain exactly one [lo, hi] pair per dimension",
    path: ["bounds"],
  })
  .refine((d) => d.bounds.every(([lo, hi]) => hi > lo), {
    message: "each bound must satisfy hi > lo",
    path: ["bounds"],
  });
export type Domain = z.infer<typeof DomainSchema>;

// ───────────────────────────── X ─────────────────────────────

/**
 * Task characteristics X = {x₁..xₙ} (SPEC §3.4):
 * x₁=N discrete size, x₂=G geometric complexity, x₃=H medium heterogeneity,
 * x₄=ν nonlinearity, x₅=R available resources. `coupling`, `dimension`,
 * `multiphysics` are the optional dashboard extras.
 * Values are raw (un-normalized); the Complexity Estimator normalizes them.
 */
export const TaskFeaturesSchema = z.object({
  /** x₁ — number of discrete degrees of freedom. */
  N: z.number().positive(),
  /** x₂ — geometric complexity. */
  G: z.number().min(0),
  /** x₃ — heterogeneity of the medium (contrast of coefficients). */
  H: z.number().min(0),
  /** x₄ — nonlinearity. */
  nu: z.number().min(0),
  /** x₅ — available resources (relative capacity). */
  R: z.number().min(0),
  /** Coupling / зв'язність of subsystems. */
  coupling: z.number().min(0).optional(),
  dimension: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  multiphysics: z.boolean().optional(),
  /** Accuracy target ε (copied from the spec's tolerance; M2b). */
  accuracyTarget: z.number().positive().optional(),
  /** Time budget in milliseconds (copied from the spec; M2b). */
  timeBudgetMs: z.number().positive().optional(),
});
export type TaskFeatures = z.infer<typeof TaskFeaturesSchema>;

// ───────────────────────────── M ─────────────────────────────

/** Method catalog M = {FDM, FEM, FVM, BEM, FDTD, TMM, …}. Metadata lives in `catalog.ts`. */
export const MethodIdSchema = z.enum([
  "FDM",
  "AdaptiveFDM",
  "FEM",
  "AdaptiveFEM",
  "FVM",
  "BEM",
  "FDTD",
  "TMM",
  "RCWA",
]);
export type MethodId = z.infer<typeof MethodIdSchema>;

/** Θ = {h, τ, ε, r}: space step, time step, tolerance, resource need (+ method extras). */
export const MethodParamsSchema = z.object({
  /** h — space step (or characteristic mesh size). */
  h: z.number().positive().optional(),
  /** τ — time step. */
  tau: z.number().positive().optional(),
  /** ε — target tolerance. */
  epsilon: z.number().positive().default(1e-3),
  /** r — resource need (relative units, e.g. cores). */
  r: z.number().positive().default(1),
  /** Adaptive mesh bounds (AdaptiveFDM / AdaptiveFEM; for AdaptiveFEM they bound the dyadic h-refinement). */
  hMin: z.number().positive().optional(),
  hMax: z.number().positive().optional(),
  /** Number of Fourier harmonics (RCWA/TMM compatibility parameter). */
  harmonics: z.number().int().positive().optional(),
  /** Time-integration scheme where the method offers a choice. */
  scheme: z.enum(["explicit", "backward-euler", "crank-nicolson", "leapfrog"]).optional(),
  /** Mass matrix of FEM / AdaptiveFEM: consistent (Galerkin, default) or row-sum lumped. */
  mass: z.enum(["consistent", "lumped"]).optional(),
});
export type MethodParams = z.infer<typeof MethodParamsSchema>;

// ───────────────────────────── D(Ω,h) ─────────────────────────────

/** Discrete model D(Ω, h). */
export const DiscretizationSchema = z.object({
  domain: DomainSchema,
  /** Step per axis. */
  h: z.array(z.number().positive()).min(1).max(3),
  /** Time step, for evolution problems. */
  tau: z.number().positive().optional(),
  /** Total number of nodes / cells. */
  nodes: z.number().int().positive(),
});
export type Discretization = z.infer<typeof DiscretizationSchema>;
