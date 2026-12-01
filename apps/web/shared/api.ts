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
