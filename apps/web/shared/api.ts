/**
 * Wire types shared by the Worker (producer) and the SPA (consumer).
 * Type-only: no runtime code, no platform globals.
 */

/** Stable error body for every non-2xx JSON response. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    /** Present for `validation_error`. */
    issues?: { path: string; code: string; message: string }[];
  };
}

export type BindingStatus =
  | { status: "ok"; latencyMs: number; detail?: Record<string, unknown> }
  | { status: "error"; error: string };

export interface HealthResponse {
  name: string;
  version: string;
  gitSha: string;
  /** Build/dev mode of the Worker (`development` under `cf dev`, `production` when built). */
  mode: string;
  time: string;
  /** True when every binding reports `ok`. */
  ok: boolean;
  bindings: {
    db: BindingStatus;
    blobs: BindingStatus;
    runs: BindingStatus;
  };
}

// ───────────────────────────── ML / RL registry (M3b) ─────────────────────────────

export type ModelKind = "mlp-predictor" | "rl-policy" | "scheduler-cost" | "depth-sweep";

/** One entry of `GET /api/models` (R2/D1 versions and the bundled smoke models). */
export interface ModelSummary {
  id: string;
  kind: ModelKind;
  name: string;
  version: string;
  source: "r2" | "bundled";
  active: boolean;
  status: string;
  metrics: Record<string, number>;
  trainingRunId?: string | null;
  createdAt: number | null;
}

/** `GET /api/models/:id`. */
export interface ModelDetail extends ModelSummary {
  card: Record<string, unknown>;
  /** Down-sampled training curves (train/val loss; PPO: trainReturn, entropy, valueLoss, …). */
  curves: Record<string, number[]>;
}

/** `POST /api/models/train` (admin) → 202. */
export interface TrainStarted {
  runId: string;
  statusUrl: string;
  params: {
    model: "predictor" | "ppo" | "cost" | "depth-sweep" | "all";
    profile: "smoke" | "full";
    seed: number;
    source: "synthetic" | "kb" | "both";
    activate: boolean;
  };
}

/** `GET /api/training/:runId`. */
export interface TrainingStatus {
  runId: string;
  status: string;
  error: string | null;
  output: unknown;
  progress: {
    stage: string;
    detail?: Record<string, unknown>;
    curves?: Record<string, number[]>;
    models: Array<{ id: string; kind: string; version: string }>;
    updatedAt: number;
  } | null;
}

// ───────────────────────────── M3a: runs, events, KB, experiments ─────────────────────────────

/** Run state machine: queued → running → iterating → succeeded | failed | cancelled. */
export type RunState = "queued" | "running" | "iterating" | "succeeded" | "failed" | "cancelled";

/** Where the subtasks of a run execute (SPEC §7). */
export type ExecutionMode = "edge" | "browser";

/** Solver set of a run: `real` = M2a numerical solvers; `demo` = SyntheticSolver (labelled simulated). */
export type SolverMode = "real" | "demo";

export interface RunOptions {
  execution: ExecutionMode;
  solver: SolverMode;
  maxIterations: number;
  weights?: { alpha?: number; beta?: number; gamma?: number };
  /** Browser runs: size of the client's Web Worker pool (`navigator.hardwareConcurrency`). */
  browserWorkers?: number;
}

/** A row of `GET /api/runs`. */
export interface RunListItem {
  id: string;
  problem: string;
  title: string | null;
  status: RunState;
  outcome: string | null;
  execution: ExecutionMode;
  solver: SolverMode;
  simulated: boolean;
  currentIteration: number;
  maxIterations: number | null;
  createdAt: number;
  finishedAt: number | null;
}

/** Events broadcast on `GET /api/runs/:id/ws` (and replayable with `?since=<seq>`). */
export type RunEventBody =
  | { type: "run.queued"; execution: ExecutionMode; maxIterations: number }
  | { type: "run.started"; complexity: number | null; tier: string | null }
  | { type: "run.resumed"; fromIteration: number }
  | {
      type: "iteration.start";
      iteration: number;
      tier: string;
      method: string;
      level: string;
      h: number;
      subtasks: number;
      resources: { id: string; units: number }[];
    }
  | {
      type: "subtask.start";
      iteration: number;
      attempt: number;
      subtaskId: string;
      method: string;
      resource: string;
      executedOn: string;
    }
  | {
      type: "subtask.end";
      iteration: number;
      attempt: number;
      subtaskId: string;
      method: string;
      resource: string;
      executedOn: string;
      ok: boolean;
      wallMs?: number;
      error?: string;
    }
  | { type: "iteration.end"; iteration: number; row: unknown }
  /** E → S′: the Decision Engine changed the strategy after the previous iteration. */
  | { type: "strategy.change"; iteration: number; changes: string[] }
  /** E → U′: the scheduler fixed the plan locally (no strategy change). */
  | { type: "local.correction"; iteration: number; message: string }
  /** Browser runs: work for the client's pool (post results to `POST /api/runs/:id/subtasks`). */
  | { type: "browser.work"; iteration: number; tasks: BrowserTask[] }
  | { type: "run.done"; status: "succeeded"; outcome: string; iterations: number }
  | { type: "run.failed"; error: string }
  | { type: "run.cancelled" };

export type RunEvent = RunEventBody & { seq: number; ts: number; runId: string };

/** One subtask handed to the browser pool (`browser.work`). */
export interface BrowserTask {
  /** Token identifying this dispatch (must be echoed in the result). */
  ticket: string;
  subtaskId: string;
  iteration: number;
  attempt: number;
  method: string;
  params: Record<string, unknown>;
  subtask: unknown;
  /** Work budget for this subtask (node-steps); the pool's solver stops when it would exceed it. */
  maxNodeSteps?: number;
}

/** Body of `POST /api/runs/:id/subtasks` (browser runs). */
export interface BrowserTaskResult {
  ticket: string;
  ok: boolean;
  /** ModelResult of the subtask (validated by the coordinator). */
  result?: unknown;
  wallMs?: number;
  /** `browser-cpu#<worker index>`. */
  resource?: string;
  error?: string;
}
