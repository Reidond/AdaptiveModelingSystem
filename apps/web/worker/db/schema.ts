/**
 * D1 schema (Drizzle). Columns derive from the SPEC §2 objects; nested objects are stored as
 * JSON text columns. Timestamps are epoch milliseconds.
 *
 * Generate SQL migrations with `pnpm --filter @ams/web db:generate`; they are applied with
 * `cf d1 migrations apply` (never by Drizzle at runtime).
 */
import type {
  ControlDecision,
  EfficiencyVector,
  IterationRow,
  KnowledgeRecord,
  ModelResult,
  ProblemSpec,
  Strategy,
  TaskFeatures,
} from "@ams/core";
import { sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

const createdAt = () =>
  integer("created_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`);

const updatedAt = () =>
  integer("updated_at", { mode: "timestamp_ms" }).notNull().default(sql`(unixepoch() * 1000)`);

/** A modeling task: ProblemSpec + analysed features X and complexity C(X). */
export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    title: text("title"),
    /** Problem id P1..P6. */
    problem: text("problem").notNull(),
    spec: text("spec", { mode: "json" }).$type<ProblemSpec>().notNull(),
    /** X — task characteristics. */
    features: text("features", { mode: "json" }).$type<TaskFeatures>(),
    /** C(X) ∈ [0, 1]. */
    complexity: real("complexity"),
    /** Strategy tier: base | adaptive | intelligent. */
    tier: text("tier"),
    status: text("status").notNull().default("draft"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("tasks_problem_idx").on(t.problem), index("tasks_created_idx").on(t.createdAt)],
);

/** Strategies S = {m, Θ, L, R} chosen for a task, one row per decision/correction. */
export const strategies = sqliteTable(
  "strategies",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** Adaptation iteration t at which it was chosen. */
    iteration: integer("iteration").notNull().default(0),
    method: text("method").notNull(),
    /** Θ. */
    params: text("params", { mode: "json" }).$type<Strategy["params"]>().notNull(),
    /** Decomposition level L1..L5. */
    level: text("level").notNull(),
    /** R — resources assigned. */
    resources: text("resources", { mode: "json" }).$type<Strategy["resources"]>().notNull(),
    /** heuristic | ml | rl | user | kb. */
    source: text("source").notNull().default("heuristic"),
    /** Q(S, z) score. */
    score: real("score"),
    /** Full control decision U (strategy + plan + rationale). */
    decision: text("decision", { mode: "json" }).$type<ControlDecision>(),
    createdAt: createdAt(),
  },
  (t) => [index("strategies_task_idx").on(t.taskId, t.iteration)],
);

/** A run of a task (one pass of the closed adaptation loop). */
export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    strategyId: text("strategy_id").references(() => strategies.id, { onDelete: "set null" }),
    /** queued | running | succeeded | failed | cancelled. */
    status: text("status").notNull().default("queued"),
    /** Π — execution plan. */
    plan: text("plan", { mode: "json" }).$type<ControlDecision["plan"]>(),
    /** Z summary (scalars); heavy arrays live in R2 under `resultKey`. */
    result: text("result", { mode: "json" }).$type<Pick<ModelResult, "scalars" | "wallTimeMs">>(),
    resultKey: text("result_key"),
    /** E — final efficiency vector. */
    efficiency: text("efficiency", { mode: "json" }).$type<EfficiencyVector>(),
    /** True if any part of the numbers is simulated (virtual cluster). */
    simulated: integer("simulated", { mode: "boolean" }).notNull().default(false),
    error: text("error"),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
    createdAt: createdAt(),
    // ── M3a (additive) ──
    /** Where subtasks execute: `edge` (inline + fan-out) or `browser` (Web Worker pool). */
    execution: text("execution").notNull().default("edge"),
    /** Solver set: `real` (M2a solvers) or `demo` (SyntheticSolver, labelled simulated). */
    solver: text("solver").notNull().default("real"),
    /** Run options as submitted (maxIterations, weights, …). */
    options: text("options", { mode: "json" }).$type<Record<string, unknown>>(),
    maxIterations: integer("max_iterations"),
    /** Last started adaptation iteration (live progress). */
    currentIteration: integer("current_iteration").notNull().default(0),
    /** Loop outcome: converged | max-iterations | failed | cancelled. */
    outcome: text("outcome"),
    /** Dashboard summary of the loop (task / strategy / results cards). */
    summary: text("summary", { mode: "json" }).$type<Record<string, unknown>>(),
    /** SHA-256 prefix of the client IP (abuse limits; never the address itself). */
    ipHash: text("ip_hash"),
    /** Liveness stamp refreshed by the run coordinator; stale runs stop counting as active. */
    heartbeatAt: integer("heartbeat_at"),
  },
  (t) => [
    index("runs_task_idx").on(t.taskId),
    index("runs_status_idx").on(t.status),
    index("runs_created_idx").on(t.createdAt),
  ],
);

/** One adaptation iteration of a run (feeds the adaptation-history table and charts). */
export const iterations = sqliteTable(
  "iterations",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    /** Iteration index k. */
    k: integer("k").notNull(),
    method: text("method"),
    h: real("h"),
    level: text("level"),
    subtasks: integer("subtasks"),
    resources: text("resources", { mode: "json" }).$type<string[]>(),
    /** C^(k). */
    complexity: real("complexity"),
    error: real("error"),
    timeMs: real("time_ms"),
    criteriaMet: integer("criteria_met", { mode: "boolean" }),
    /** Correction applied after this iteration: initial | U' (local) | S' (strategy). */
    correction: text("correction"),
    createdAt: createdAt(),
    // ── M3a (additive) ──
    tier: text("tier"),
    /** Real wall-clock time of the iteration's subtask execution. */
    wallMs: real("wall_ms"),
    /** The full adaptation-history row (thesis screens Д1–Д5). */
    row: text("row", { mode: "json" }).$type<IterationRow>(),
  },
  (t) => [uniqueIndex("iterations_run_k_uq").on(t.runId, t.k)],
);

/** Generic metric samples (utilization, error, memory …) for monitoring charts. */
export const metrics = sqliteTable(
  "metrics",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    /** Iteration index, when the sample belongs to one. */
    k: integer("k"),
    name: text("name").notNull(),
    value: real("value").notNull(),
    unit: text("unit"),
    labels: text("labels", { mode: "json" }).$type<Record<string, string>>(),
    createdAt: createdAt(),
  },
  (t) => [index("metrics_run_name_idx").on(t.runId, t.name)],
);

/** Knowledge base K_i = (X_i, S_i, Z_i, E_i). */
export const kbRecords = sqliteTable(
  "kb_records",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").references(() => tasks.id, { onDelete: "set null" }),
    runId: text("run_id").references(() => runs.id, { onDelete: "set null" }),
    problem: text("problem").notNull(),
    /** X_i. */
    features: text("features", { mode: "json" }).$type<TaskFeatures>().notNull(),
    /** Normalized feature vector used for kNN lookup. */
    featureVector: text("feature_vector", { mode: "json" }).$type<number[]>().notNull(),
    complexity: real("complexity").notNull(),
    /** S_i. */
    strategy: text("strategy", { mode: "json" }).$type<Strategy>().notNull(),
    /** Z_i summary. */
    result: text("result", { mode: "json" }).$type<KnowledgeRecord["result"]>().notNull(),
    /** E_i. */
    efficiency: text("efficiency", { mode: "json" }).$type<EfficiencyVector>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("kb_problem_idx").on(t.problem),
    index("kb_created_idx").on(t.createdAt),
    // SQL prefilter of the kNN lookup: same problem, nearest complexity.
    index("kb_problem_complexity_idx").on(t.problem, t.complexity),
  ],
);

/** Trained model registry (ML predictor, RL policy, scheduler cost model); weights live in R2. */
export const models = sqliteTable(
  "models",
  {
    id: text("id").primaryKey(),
    /** mlp-predictor | rl-policy | scheduler-cost | depth-sweep (report, never active). */
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    version: text("version").notNull(),
    /** R2 key of the exported weights JSON. */
    blobKey: text("blob_key"),
    /** Architecture / hyper-parameters (the "model card"). */
    card: text("card", { mode: "json" }).$type<Record<string, unknown>>(),
    /** Training/evaluation metrics. */
    metrics: text("metrics", { mode: "json" }).$type<Record<string, number>>(),
    active: integer("active", { mode: "boolean" }).notNull().default(false),
    /** M3b: ready | failed. */
    status: text("status").notNull().default("ready"),
    /** M3b: down-sampled training curves (full curves are inside the R2 model file). */
    curves: text("curves", { mode: "json" }).$type<Record<string, number[]>>(),
    /** M3b: Workflow instance (training run) that produced the model. */
    trainingRunId: text("training_run_id"),
    createdAt: createdAt(),
  },
  (t) => [index("models_kind_idx").on(t.kind, t.active)],
);

/**
 * Computed thesis experiments (SPEC §8.6). One row per (experiment, params, code version); the
 * payload (tables, spectra …) is stored in R2 under `blobKey` because it can exceed D1's row limit.
 */
export const experimentCache = sqliteTable(
  "experiment_cache",
  {
    /** `<experiment>:<params hash>:<code version>`. */
    id: text("id").primaryKey(),
    experiment: text("experiment").notNull(),
    params: text("params", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    codeVersion: text("code_version").notNull(),
    blobKey: text("blob_key").notNull(),
    bytes: integer("bytes").notNull(),
    /** Time the computation took (ms). */
    computeMs: real("compute_ms").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("experiment_cache_exp_idx").on(t.experiment, t.codeVersion)],
);
