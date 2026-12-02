/**
 * Controller-side objects: z_t, Y, U, Π, Z, E, K (SPEC §2).
 */
import { z } from "zod";
import { TaskFeaturesSchema } from "./domain.ts";
import { ProblemIdSchema } from "./problems.ts";
import {
  ComplexityMatrixSchema,
  ResourceSchema,
  StrategySchema,
  TaskGraphSchema,
} from "./strategy.ts";
import { TIMING_SOURCES } from "./timing.ts";

// ───────────────────────────── Y ─────────────────────────────

/** Y = f_ML(X'): forecast of execution time, error and memory/nodes for a (task, strategy) pair. */
export const ExecutionForecastSchema = z.object({
  timeMs: z.number().min(0),
  error: z.number().min(0),
  memoryMB: z.number().min(0),
  /** Predicted number of nodes, when available. */
  nodes: z.number().min(0).optional(),
  /**
   * `heuristic` when the deterministic fallback produced the forecast (SPEC §5.4); `anchored` when
   * that fallback was rescaled to the trained model's level through a covered twin method (FEM /
   * AdaptiveFEM next to a model trained on FDM / AdaptiveFDM — `ScaleAnchoredPredictor`).
   */
  source: z.enum(["ml", "heuristic", "anchored"]),
});
export type ExecutionForecast = z.infer<typeof ExecutionForecastSchema>;

// ───────────────────────────── Π ─────────────────────────────

/** Π: task → resource assignment with launch order. */
export const ExecutionPlanSchema = z.object({
  assignments: z.array(
    z.object({
      subtaskId: z.string(),
      resourceId: z.string(),
      /** Position in the launch order (0-based). */
      order: z.number().int().min(0),
      /** Planned start / finish in the scheduler's time units. */
      start: z.number().min(0).optional(),
      finish: z.number().min(0).optional(),
    }),
  ),
  /** Planned makespan. */
  makespan: z.number().min(0).optional(),
  mode: z.enum(["static", "dynamic", "dynamic-ml"]).default("dynamic"),
});
export type ExecutionPlan = z.infer<typeof ExecutionPlanSchema>;

// ───────────────────────────── U ─────────────────────────────

/** U = Γ(S*, R): launch order, parameters and resource assignment. */
export const ControlDecisionSchema = z.object({
  strategy: StrategySchema,
  plan: ExecutionPlanSchema,
  /** Q(S*, z) score of the chosen strategy. */
  score: z.number().optional(),
  /** Why this strategy was chosen (rule ids / criteria contributions). */
  rationale: z.array(z.string()).default([]),
  /** `correction` is true when U_{t+1} = U_t + ΔU (SPEC §3.5). */
  correction: z.boolean().default(false),
});
export type ControlDecision = z.infer<typeof ControlDecisionSchema>;

// ───────────────────────────── Z ─────────────────────────────

/** A 1D data series (profile, spectrum, convergence curve). */
export const SeriesSchema = z.object({
  name: z.string(),
  x: z.array(z.number()),
  y: z.array(z.number()),
  unit: z.object({ x: z.string().optional(), y: z.string().optional() }).optional(),
});
export type Series = z.infer<typeof SeriesSchema>;

/** A gridded field; large data may be moved to R2 and referenced by `blobKey`. */
export const FieldSchema = z.object({
  name: z.string(),
  /** Grid shape, e.g. [nx, ny]. */
  shape: z.array(z.number().int().positive()).min(1).max(3),
  data: z.array(z.number()).optional(),
  /** R2 key when the array is stored out of line. */
  blobKey: z.string().optional(),
});
export type Field = z.infer<typeof FieldSchema>;

/** Modeling result Z (fields, spectra, scalars). */
export const ModelResultSchema = z.object({
  problem: ProblemIdSchema,
  method: StrategySchema.shape.method,
  scalars: z.record(z.string(), z.number()),
  series: z.array(SeriesSchema).default([]),
  fields: z.array(FieldSchema).default([]),
  wallTimeMs: z.number().min(0),
  /** True when any part of the numbers comes from the virtual cluster (SPEC §9). */
  simulated: z.boolean().default(false),
  meta: z.record(z.string(), z.unknown()).default({}),
});
export type ModelResult = z.infer<typeof ModelResultSchema>;

// ───────────────────────────── E ─────────────────────────────

/** Efficiency vector E: time, per-resource utilization, memory, accuracy, criteria flags. */
export const EfficiencyVectorSchema = z.object({
  timeMs: z.number().min(0),
  /** Where `timeMs` comes from (see `timing.ts`); absent for efficiency vectors without a labelled dispatcher. */
  timing: z.enum([...TIMING_SOURCES, "mixed"]).optional(),
  /** Utilization ρ_j = t_busy,j / T_avail per resource id. */
  utilization: z.record(z.string(), z.number().min(0).max(1)),
  memoryMB: z.number().min(0),
  /** Error estimate (relative L2 or a-posteriori). */
  error: z.number().min(0),
  converged: z.boolean(),
  /** Criteria flags against E_dop (error ≤ ε, time ≤ budget, memory ≤ limit). */
  criteria: z.object({ error: z.boolean(), time: z.boolean(), memory: z.boolean() }),
  /** E ∈ E_dop. */
  admissible: z.boolean(),
});
export type EfficiencyVector = z.infer<typeof EfficiencyVectorSchema>;

// ───────────────────────────── z_t ─────────────────────────────

/** Controller state z_t = (X, C(X), Y, E, L, **C**, R)_t. */
export const ControlStateSchema = z.object({
  /** Adaptation iteration t. */
  t: z.number().int().min(0),
  features: TaskFeaturesSchema,
  /** Integral complexity C(X) ∈ [0, 1]. */
  complexity: z.number().min(0).max(1),
  forecast: ExecutionForecastSchema.optional(),
  efficiency: EfficiencyVectorSchema.optional(),
  level: StrategySchema.shape.level,
  /** Current strategy S_t (absent before the first decision; M2b). */
  strategy: StrategySchema.optional(),
  complexityMatrix: ComplexityMatrixSchema.optional(),
  resources: z.array(ResourceSchema),
  graph: TaskGraphSchema.optional(),
});
export type ControlState = z.infer<typeof ControlStateSchema>;

// ───────────────────────────── K ─────────────────────────────

/** Knowledge base record K_i = (X_i, S_i, Z_i, E_i). */
export const KnowledgeRecordSchema = z.object({
  id: z.string(),
  problem: ProblemIdSchema,
  createdAt: z.number().int().min(0),
  features: TaskFeaturesSchema,
  complexity: z.number().min(0).max(1),
  strategy: StrategySchema,
  /** Result summary: scalars plus a reference to heavy data in R2. */
  result: z.object({
    scalars: z.record(z.string(), z.number()),
    blobKey: z.string().optional(),
    /** Learned models behind the run (`predictor`, `costModel`, `controller` → `kind@version` or `heuristic`). */
    models: z.record(z.string(), z.string()).optional(),
    /** True when any part of the numbers is simulated (demo solver, virtual cluster): such records must not train models. */
    simulated: z.boolean().optional(),
  }),
  efficiency: EfficiencyVectorSchema,
});
export type KnowledgeRecord = z.infer<typeof KnowledgeRecordSchema>;
