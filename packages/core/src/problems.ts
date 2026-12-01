/**
 * ProblemSpec — operator equation A(u,X)=f with boundary/initial conditions B(u)=g,
 * as a discriminated union over the problem catalog P1–P6 (SPEC §4).
 *
 * Every parameter has a default taken from SPEC §4, so `{ "problem": "P1" }` is a valid,
 * fully-specified input once normalized.
 */
import { z } from "zod";
import { TaskFeaturesSchema } from "./domain.ts";

// ─────────────────────── common requirements ───────────────────────

/** Objective weights J = αE + βT + γQ (SPEC §3.1). Non-negative, at least one positive. */
export const ObjectiveWeightsSchema = z
  .object({
    /** α — error weight. */
    alpha: z.number().min(0).default(1),
    /** β — time weight. */
    beta: z.number().min(0).default(0.1),
    /** γ — resource-cost weight. */
    gamma: z.number().min(0).default(0.1),
  })
  .refine((w) => w.alpha + w.beta + w.gamma > 0, {
    message: "at least one of alpha, beta, gamma must be positive",
  });
export type ObjectiveWeights = z.infer<typeof ObjectiveWeightsSchema>;

const requirements = {
  /** User priorities α/β/γ. */
  objectives: ObjectiveWeightsSchema.prefault({}),
  /** Tolerance ε of the result. */
  tolerance: z.number().positive().default(1e-3),
  /** Wall-clock time budget in milliseconds. */
  timeBudgetMs: z.number().positive().default(60_000),
  /**
   * Optional user/fixture overrides of the extracted task characteristics X (M2b): lets a task
   * declare e.g. its nonlinearity or heterogeneity explicitly. Absent → derived from the params.
   */
  featureOverrides: TaskFeaturesSchema.partial().optional(),
};

const positive = z.number().positive();
const interval = z
  .tuple([z.number(), z.number()])
  .refine(([lo, hi]) => hi > lo, { message: "interval must satisfy hi > lo" });

// ─────────────────────── P1 — 1D diffusion, analytic ───────────────────────

export const P1ParamsSchema = z.object({
  /** Diffusion coefficient D. */
  D: positive.default(0.01),
  domain: interval.default([-1, 1]),
  /** Start time t₀ of the analytic initial profile (δ(x) is not representable). */
  t0: positive.default(1e-3),
  /** Report times. */
  times: z.array(positive).min(1).default([0.01, 0.05, 0.1]),
  /** Probe points x ∈ {−1, −0.5, 0, 0.5, 1}. */
  probes: z.array(z.number()).min(1).default([-1, -0.5, 0, 0.5, 1]),
  /** Uniform fine reference grid: h = 0.01, Δt = 0.001. */
  uniform: z.object({ h: positive.default(0.01), dt: positive.default(0.001) }).prefault({}),
  /** Adaptive grid bounds, split/merge thresholds η_th / η_low and the re-mesh period (steps). */
  adaptive: z
    .object({
      hMin: positive.default(0.01),
      hMax: positive.default(0.1),
      splitThreshold: positive.default(0.05),
      mergeThreshold: positive.default(0.01),
      remeshEvery: z.number().int().positive().default(5),
    })
    .prefault({}),
});

// ─────────────────────── P2 — 1D diffusion, adaptive mesh ───────────────────────

export const P2ParamsSchema = z.object({
  D: positive.default(0.01),
  domain: interval.default([0, 1]),
  /** Final time. */
  T: positive.default(0.1),
  /** Gaussian bump initial profile. */
  bump: z.object({ center: z.number().default(0.5), width: positive.default(0.08) }).prefault({}),
  /** Adaptive FDM cell sizes. */
  hMin: positive.default(0.01),
  hMax: positive.default(0.1),
  /** Split threshold η_th and merge threshold η_low of the refinement indicator. */
  splitThreshold: positive.default(0.05),
  mergeThreshold: positive.default(0.01),
  /** Uniform comparison grids (thesis table 4.6 shape): [fine h, coarse h]. */
  uniformSteps: z.array(positive).min(1).default([0.01, 0.05]),
  /** Time step Δt (thesis 4.5: 0.01) and scheme; all variants share them. */
  dt: positive.default(0.01),
  scheme: z.enum(["explicit", "backward-euler", "crank-nicolson"]).default("crank-nicolson"),
  /** Adaptive mesh: re-mesh period in time steps. */
  remeshEvery: z.number().int().positive().default(1),
});

// ─────────────────────── P3 — heterogeneous heat (RL testbed) ───────────────────────

export const P3ParamsSchema = z.object({
  /** k(x) profile: A two-layer jump, B three-layer, C sinusoidal, D correlated noise. */
  profile: z.enum(["A", "B", "C", "D"]).default("A"),
  length: positive.default(1),
  T: positive.default(1),
  /** Conductivity contrast of the layered profiles. */
  contrast: positive.default(10),
  /** Amplitude of k = 1 + a·sin(6πx) for profile C. */
  amplitude: z.number().min(0).max(0.99).default(0.8),
  /** Seed for the correlated-noise profile D. */
  seed: z.number().int().default(1),
  /** Reference fine uniform grid and coarse uniform grid node counts. */
  referenceNodes: z.number().int().min(8).default(4096),
  coarseNodes: z.number().int().min(8).default(256),
  /** Explicit-scheme stability limit αΔt/Δx² ≤ cflLimit. */
  cflLimit: positive.max(0.5).default(0.45),
  /** Time scheme; implicit variants keep the 4096-node reference tractable. */
  scheme: z.enum(["explicit", "backward-euler", "crank-nicolson"]).default("crank-nicolson"),
  /** Conductivity scale k₀ (k(x) = k₀·shape(x)); chosen so the run is informative yet takes seconds. */
  kScale: positive.default(5e-6),
  /** Implicit schemes: number of time steps N_t (Δt = T/N_t), shared by all variants. */
  steps: z.number().int().min(1).default(1000),
  /** Initial condition: Σ_c exp(−(x − c)²/(2·width²)) over the pulse centres (fractions of L), Dirichlet-0 ends. */
  pulse: z
    .object({
      centers: z.array(z.number().min(0).max(1)).min(1).default([0.3, 0.5, 0.7]),
      width: positive.default(0.005),
    })
    .prefault({}),
  /** Correlated-noise profile D: correlation length ℓ and log-conductivity std σ. */
  noise: z
    .object({ correlationLength: positive.default(0.05), sigma: z.number().min(0).default(0.7) })
    .prefault({}),
  /** Node (cell) count of the `uniform` variant; defaults to `coarseNodes`. */
  uniformNodes: z.number().int().min(8).optional(),
  /** Adaptive variant: Δx ∈ [Δx_coarse / 2^levels, Δx_coarse], thresholds, re-mesh period. */
  adaptive: z
    .object({
      levels: z.number().int().min(1).max(8).default(3),
      splitThreshold: positive.default(0.05),
      mergeThreshold: positive.default(0.01),
      remeshEvery: z.number().int().positive().default(10),
    })
    .prefault({}),
});

// ─────────────────────── P4 — 2D damped wave ───────────────────────

export const P4ParamsSchema = z.object({
  /** Rectangle Lx × Ly with Dirichlet boundaries. */
  Lx: positive.default(1),
  Ly: positive.default(1),
  /** Wave speed c. */
  c: positive.default(0.5),
  /** Damping γ in u_tt + γ u_t = c² Δu. */
  gamma: z.number().min(0).default(0.5),
  /** Initial mode sin(mπx/Lx)·sin(nπy/Ly). */
  mode: z
    .object({
      m: z.number().int().positive().default(1),
      n: z.number().int().positive().default(1),
    })
    .prefault({}),
  /** Grid intervals along x (the grid has `grid + 1` points per axis incl. boundaries; y scales with Ly/Lx). */
  grid: z.number().int().min(8).default(64),
  /** Report times t = 0.1..0.5. */
  times: z.array(positive).min(1).default([0.1, 0.2, 0.3, 0.4, 0.5]),
  /** Leapfrog Δt as a fraction of the CFL limit c·Δt·√(1/Δx² + 1/Δy²) ≤ 1. */
  courant: positive.max(1).default(0.7),
  /** Adaptive grid selection: start grid and the maximum number of doublings. */
  adaptive: z
    .object({
      startGrid: z.number().int().min(4).default(8),
      maxDoublings: z.number().int().min(1).max(8).default(5),
    })
    .prefault({}),
});

// ─────────────────────── P5 — TE multilayer optics ───────────────────────

export const OpticalLayerSchema = z.object({
  /** Refractive index n. */
  n: positive,
  /** Thickness in nm. */
  d: positive,
  /** Extinction coefficient κ ≥ 0 (complex index ñ = n + iκ); omitted = lossless. */
  k: z.number().min(0).optional(),
});
export type OpticalLayer = z.infer<typeof OpticalLayerSchema>;

export const P5ParamsSchema = z
  .object({
    /** Incidence angle in degrees (0 = normal). */
    angleDeg: z.number().min(0).max(89).default(0),
    /** Wavelength range in nm. */
    lambda: interval.default([400, 800]),
    /** Uniform wavelength sample count. */
    samples: z.number().int().min(2).default(401),
    /** Incident medium (air) and substrate indices. */
    nIncident: positive.default(1.0),
    nSubstrate: positive.default(1.4),
    /** Substrate extinction coefficient κ ≥ 0. */
    kSubstrate: z.number().min(0).default(0),
    /** Layer stack from the incident side: 1.5/100 nm → 2.0/50 nm → 1.7/200 nm. */
    layers: z
      .array(OpticalLayerSchema)
      .min(1)
      .default([
        { n: 1.5, d: 100 },
        { n: 2.0, d: 50 },
        { n: 1.7, d: 200 },
      ]),
    /** Fourier harmonics (RCWA compatibility; ignored by TMM). */
    harmonics: z.number().int().positive().default(15),
    /** Depth points per layer for the |E(z,λ)| map. */
    depthPointsPerLayer: z.number().int().positive().default(100),
    /** Adaptive spectral sampling (refine λ near resonances) vs uniform grid. */
    adaptiveSampling: z.boolean().default(true),
    /** Adaptive sampler: initial uniform points, interpolation tolerance on T/R, min step (nm), point cap. */
    adaptive: z
      .object({
        initialPoints: z.number().int().min(3).default(41),
        tolerance: positive.default(0.01),
        minStepNm: positive.default(0.1),
        maxPoints: z.number().int().min(8).default(2001),
      })
      .prefault({}),
    /** Dense uniform grid of the `reference` variant (0.1 nm). */
    referenceSamples: z.number().int().min(11).default(4001),
  })
  .refine((p) => p.lambda[0] > 0, { message: "wavelength must be positive", path: ["lambda"] });

// ─────────────────────── P6 — parallel performance ───────────────────────

export const P6ParamsSchema = z.object({
  /** (a) mesh hot spots, (b) multilayer systems, (c) multiphysics with heavy kernels. */
  scenario: z.enum(["hotspots", "multilayer", "multiphysics"]).default("hotspots"),
  /** Processor counts p. */
  processors: z.array(z.number().int().positive()).min(1).default([1, 2, 4, 8, 16, 32]),
  /** Scheduling modes to compare. */
  modes: z
    .array(z.enum(["static", "dynamic", "dynamic-ml"]))
    .min(1)
    .default(["static", "dynamic", "dynamic-ml"]),
  /** Mesh refinement ratio h₀ → ratio·h₀ in the hot spots (scenario a). */
  hotspotRefinement: positive.default(0.01),
  /** Layers (scenario b) and parameter contrast. */
  layers: z.number().int().min(10).max(300).default(100),
  contrast: positive.max(1e6).default(1e6),
  /** Subtask count of the synthetic graph. */
  subtasks: z.number().int().positive().default(81),
  /** Mesh points per axis of the 2D model domain (N = mesh²); thesis dashboard example: 120. */
  mesh: z.number().int().min(8).default(120),
  /** Simulate processor counts beyond the real resource count on the virtual cluster. */
  useVirtualCluster: z.boolean().default(true),
  seed: z.number().int().default(1),
});

// ─────────────────────── discriminated union ───────────────────────

export const ProblemIdSchema = z.enum(["P1", "P2", "P3", "P4", "P5", "P6"]);
export type ProblemId = z.infer<typeof ProblemIdSchema>;

const make = <I extends ProblemId, P extends z.ZodType>(problem: I, params: P) =>
  z.object({
    problem: z.literal(problem),
    /** Optional human-readable label. */
    title: z.string().max(200).optional(),
    params: params as P,
    ...requirements,
  });

export const ProblemSpecSchema = z.discriminatedUnion("problem", [
  make("P1", P1ParamsSchema.prefault({})),
  make("P2", P2ParamsSchema.prefault({})),
  make("P3", P3ParamsSchema.prefault({})),
  make("P4", P4ParamsSchema.prefault({})),
  make("P5", P5ParamsSchema.prefault({})),
  make("P6", P6ParamsSchema.prefault({})),
]);
export type ProblemSpec = z.infer<typeof ProblemSpecSchema>;
/** Input accepted by the schema (defaults omitted). */
export type ProblemSpecInput = z.input<typeof ProblemSpecSchema>;

export type ProblemSpecOf<I extends ProblemId> = Extract<ProblemSpec, { problem: I }>;

/** Param schemas keyed by problem id (used by the catalog to publish JSON Schema). */
export const PROBLEM_PARAM_SCHEMAS = {
  P1: P1ParamsSchema,
  P2: P2ParamsSchema,
  P3: P3ParamsSchema,
  P4: P4ParamsSchema,
  P5: P5ParamsSchema,
  P6: P6ParamsSchema,
} as const satisfies Record<ProblemId, z.ZodType>;
