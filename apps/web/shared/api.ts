/**
 * Wire types shared by the Worker (producer) and the SPA (consumer).
 * Type-only: no runtime code, no platform globals.
 */
import type {
  ComplexityMatrix,
  EfficiencyVector,
  ExperimentResult,
  IterationRow,
  KnowledgeRecord,
  Localized,
  MethodId,
  ProblemId,
  ProblemSpec,
  Strategy,
  StrategyTier,
  TaskFeatures,
} from "@ams/core";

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
      /** Source of `wallMs`: `edge-roundtrip` (coordinator's clock around the RPC), `browser`, `simulated`. */
      timing?: "node" | "browser" | "edge-roundtrip" | "work-model" | "simulated";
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

// ───────────────────────────── M4: response shapes consumed by the UI ─────────────────────────────

/** `GET /api/runs`. */
export interface RunListResponse {
  runs: RunListItem[];
  next: number | null;
}

/** Strategy card of a run (`summary.strategy`, also present while the run is live). */
export interface RunStrategySummary {
  method: MethodId;
  h: number;
  tau: number | null;
  epsilon?: number;
  level: string;
  tier?: StrategyTier;
  subtasks: number;
  resources: { id: string; units: number }[];
  threads: number;
  schedulerMode?: string;
}

/** `GET /api/runs/:id`. */
export interface RunDetail {
  id: string;
  taskId: string;
  problem: ProblemId;
  title: string | null;
  status: RunState;
  outcome: string | null;
  execution: ExecutionMode;
  solver: SolverMode;
  simulated: boolean;
  options: RunOptions | null;
  currentIteration: number;
  maxIterations: number | null;
  error: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  task: {
    spec: ProblemSpec | null;
    features: TaskFeatures | null;
    complexity: number | null;
    tier: StrategyTier | null;
  };
  strategy: RunStrategySummary | null;
  efficiency: EfficiencyVector | null;
  summary: {
    live?: boolean;
    task?: {
      problem: ProblemId;
      dimension: number;
      meshNodes: number;
      nonlinearity: number;
      coupling: number;
      heterogeneity: number;
      complexity: number;
      tier: StrategyTier;
    };
    strategy?: RunStrategySummary | null;
    results?: {
      error: number | null;
      timeMs: number | null;
      converged?: boolean;
      cpuPercent?: number | null;
      gpuPercent?: number | null;
      memoryPercent?: number | null;
      status?: string;
    } | null;
    strategySwitches?: number;
    kb?: { neighbours: number; stored: string | null };
    blobs?: Record<string, number>;
  } | null;
  links: Record<"self" | "iterations" | "events" | "result" | "cancel" | "ws", string>;
}

/** `GET /api/runs/:id/iterations`. */
export interface IterationsResponse {
  runId: string;
  status: RunState;
  iterations: IterationRow[];
}

/** `GET /api/runs/:id/result`. */
export interface RunResultResponse {
  id: string;
  problem: ProblemId;
  status: RunState;
  outcome: string | null;
  error: string | null;
  simulated: boolean;
  solver: SolverMode;
  result: { scalars: Record<string, number>; wallTimeMs: number } | null;
  efficiency: EfficiencyVector | null;
  blobs: { name: string; bytes: number; key: string; url: string }[];
}

/** `POST /api/runs` → 202. */
export interface RunCreated {
  id: string;
  status: RunState;
  problem: ProblemId;
  complexity: number;
  tier: StrategyTier;
  options: RunOptions;
  links: RunDetail["links"];
}

/** Resource inventory entry of `/api/analyze`. */
export interface ResourceView {
  id: string;
  kind: string;
  capacity: number;
  available: boolean;
  simulated: boolean;
  note?: string;
}

/** A candidate strategy with its score and rejection reasons (`/api/decide`). */
export interface CandidateView {
  id: string;
  selected: boolean;
  admissible: boolean;
  source: string;
  method: MethodId;
  h: number | null;
  tau: number | null;
  level: string;
  resources: { id: string; units: number; available: boolean }[];
  forecast: { error: number; timeMs: number; memoryMB: number; nodes: number; source: string };
  requiredUnits: number;
  effectiveUnits: number;
  subtasks: number;
  criteria: { accuracy: number; time: number; resources: number; method: number; prior: number };
  Q: number;
  rejections: string[];
}

/** `POST /api/analyze`. */
export interface AnalyzeResponse {
  problem: ProblemId;
  title: string | null;
  tolerance: number;
  timeBudgetMs: number;
  features: TaskFeatures;
  complexity: {
    value: number;
    raw: number;
    normalized: Record<string, number>;
    contributions: Record<string, number>;
    formula: string;
  };
  tier: StrategyTier;
  strategy: string;
  thresholds: { C1: number; C2: number };
  resources: ResourceView[];
  executable: boolean;
  reason?: string;
  selected: { method: MethodId; level: string; h: number | null; source: string } | null;
  complexityMatrix: ComplexityMatrix | null;
  decomposition: {
    level: string;
    split: number[];
    subtasks: number;
    meshNodes: number;
    subdomains: {
      id: string;
      bounds: [number, number][];
      local: number;
      h: number;
      tau: number | null;
      method: MethodId;
      nodes: number;
      cost: number;
      color: 0 | 1;
    }[];
  } | null;
  neighbours: {
    id: string;
    distance: number;
    problem: ProblemId;
    complexity: number;
    method: MethodId;
    level: string;
    error: number;
    timeMs: number;
    admissible: boolean;
  }[];
}

/** `POST /api/decide`. */
export interface DecideResponse {
  problem: ProblemId;
  tier: StrategyTier;
  complexity: number;
  objectives: { alpha: number; beta: number; gamma: number };
  criteriaWeights: Record<string, number>;
  counts: { total: number; admissible: number };
  relaxed: boolean;
  rl: unknown;
  methodScores: { method: MethodId; A: number; T: number; R: number; S: number; F: number }[];
  selected: CandidateView | null;
  strategy: Strategy | null;
  decision: { score: number | null; rationale: string[]; plan: unknown } | null;
  decomposition: { level: string; split: number[]; subtasks: number; meshNodes: number } | null;
  candidates: CandidateView[];
  candidatesTotal: number;
}

/** `GET /api/kb`. */
export interface KbListResponse {
  records: KnowledgeRecord[];
  total: number;
  nextCursor: string | null;
}

/** `GET /api/kb/:id`. */
export interface KbRecordResponse {
  record: KnowledgeRecord;
  runId: string | null;
  vector: number[];
}

/** `POST /api/kb/neighbours`. */
export interface KbNeighboursResponse {
  query: { problem: ProblemId | null; features: TaskFeatures };
  count: number;
  neighbours: { distance: number; record: KnowledgeRecord }[];
  metric: string;
}

/** `GET /api/experiments`. */
export interface ExperimentIndexResponse {
  codeVersion: string;
  experiments: {
    id: string;
    title: Localized;
    url: string;
    cached: boolean;
    cachedAt: number | null;
    computeMs: number | null;
  }[];
}

/** `GET /api/experiments/:id` (an `ExperimentResult` plus cache info). */
export type ExperimentResponse = ExperimentResult & {
  cache: { hit: boolean; key: string; cachedAt?: number; computeMs?: number; refreshed?: boolean };
};

/** `GET /api/models`. */
export interface ModelsListResponse {
  models: ModelSummary[];
}
