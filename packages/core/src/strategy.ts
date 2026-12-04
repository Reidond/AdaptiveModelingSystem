/**
 * Strategy S = {m, Θ, L, R}, decomposition levels L₁..L₅, resources R, subtask DAG G,
 * complexity matrix **C** (SPEC §2, §3.2, §3.4, §3.6).
 */
import { z } from "zod";
import { MethodIdSchema, MethodParamsSchema } from "./domain.ts";

// ───────────────────────────── L ─────────────────────────────

/** Decomposition levels L = {L₁..L₅}: physical, math model, method, spatial, resources. */
export const DecompositionLevelSchema = z.enum(["L1", "L2", "L3", "L4", "L5"]);
export type DecompositionLevel = z.infer<typeof DecompositionLevelSchema>;

export const DECOMPOSITION_LEVELS: readonly {
  id: DecompositionLevel;
  name: { uk: string; en: string };
}[] = [
  { id: "L1", name: { uk: "Фізичний рівень", en: "Physical level" } },
  { id: "L2", name: { uk: "Математична модель", en: "Mathematical model" } },
  { id: "L3", name: { uk: "Чисельний метод", en: "Numerical method" } },
  { id: "L4", name: { uk: "Просторова декомпозиція", en: "Spatial decomposition" } },
  { id: "L5", name: { uk: "Ресурсний рівень", en: "Resource level" } },
];

// ───────────────────────────── R ─────────────────────────────

/**
 * Resource kinds (SPEC §7 mapping of R = {CPU, GPU, Cluster}):
 * - `edge-cpu`: in-Worker execution (and edge fan-out);
 * - `browser-cpu`: browser Web Worker pool;
 * - `browser-gpu`: WebGPU (optional, reported unavailable when absent — never faked);
 * - `virtual-cluster`: discrete-event simulation of p processors (always `simulated`).
 */
export const ResourceKindSchema = z.enum([
  "edge-cpu",
  "browser-cpu",
  "browser-gpu",
  "virtual-cluster",
]);
export type ResourceKind = z.infer<typeof ResourceKindSchema>;

export const ResourceSchema = z.object({
  id: z.string().min(1),
  kind: ResourceKindSchema,
  label: z.string().optional(),
  /** Parallel units (threads / workers / simulated processors). */
  capacity: z.number().int().positive().default(1),
  /** Memory limit in MB, if known. */
  memoryMB: z.number().positive().optional(),
  /** Speed relative to one edge-cpu unit. */
  relativeSpeed: z.number().positive().default(1),
  /** False when the resource does not exist in the current environment (e.g. no WebGPU). */
  available: z.boolean().default(true),
  /** True for virtual resources: results must be labelled as simulated. */
  simulated: z.boolean().default(false),
});
export type Resource = z.infer<typeof ResourceSchema>;

// ───────────────────────────── S ─────────────────────────────

/** Strategy tiers of table 2.1 (selected by C(X) against thresholds C₁, C₂). */
export const StrategyTierSchema = z.enum(["base", "adaptive", "intelligent"]);
export type StrategyTier = z.infer<typeof StrategyTierSchema>;

/** Computation strategy S = {m, Θ, L, R}. */
export const StrategySchema = z.object({
  /** m — numerical method. */
  method: MethodIdSchema,
  /** Θ — method parameters. */
  params: MethodParamsSchema,
  /** L — deepest decomposition level applied. */
  level: DecompositionLevelSchema,
  /** R — resources assigned. */
  resources: z.array(ResourceSchema),
  tier: StrategyTierSchema.optional(),
  /** Who proposed it: rule-based heuristic, ML ranking, RL policy, the user or the KB. */
  source: z.enum(["heuristic", "ml", "rl", "user", "kb"]).default("heuristic"),
});
export type Strategy = z.infer<typeof StrategySchema>;

// ───────────────────────────── G = (V, E) ─────────────────────────────

/** Subtask v ∈ V of the DAG G (a subdomain, a wavelength band, a layer group …). */
export const SubtaskSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  /** Spatial extent Ω_i as [lo, hi] per axis, if applicable. */
  subdomain: z
    .array(z.tuple([z.number(), z.number()]))
    .max(3)
    .optional(),
  method: MethodIdSchema,
  params: MethodParamsSchema,
  /** Estimated relative cost (from complexity / ML cost model). */
  cost: z.number().min(0),
  /** Estimated memory in MB. */
  memoryMB: z.number().min(0).optional(),
  /** Whether the subtask can run in parallel with its siblings. */
  parallelizable: z.boolean().default(true),
  /** Communication intensity in [0, 1]. */
  communication: z.number().min(0).max(1).optional(),
  /** Resource kinds that can execute it. */
  admissibleKinds: z.array(ResourceKindSchema).optional(),
});
export type Subtask = z.infer<typeof SubtaskSchema>;

export const TaskEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  /** Data or time dependency. */
  kind: z.enum(["data", "time"]).default("data"),
  /** Transfer volume (relative units) for the communication model. */
  weight: z.number().min(0).optional(),
});
export type TaskEdge = z.infer<typeof TaskEdgeSchema>;

/** Subtask DAG G = (V, E). */
export const TaskGraphSchema = z.object({
  nodes: z.array(SubtaskSchema),
  edges: z.array(TaskEdgeSchema),
});
export type TaskGraph = z.infer<typeof TaskGraphSchema>;

// ───────────────────────────── C (N×K) ─────────────────────────────

/** Complexity matrix **C** ∈ ℝ^{N×K}: per-subtask criteria values. */
export const ComplexityMatrixSchema = z
  .object({
    /** Row labels — subtask ids (length N). */
    subtaskIds: z.array(z.string()),
    /** Column labels — criteria names (length K). */
    criteria: z.array(z.string()),
    /** N×K values, row-major. */
    values: z.array(z.array(z.number())),
  })
  .refine(
    (m) =>
      m.values.length === m.subtaskIds.length &&
      m.values.every((row) => row.length === m.criteria.length),
    { message: "values must be an N×K matrix matching subtaskIds × criteria" },
  );
export type ComplexityMatrix = z.infer<typeof ComplexityMatrixSchema>;
