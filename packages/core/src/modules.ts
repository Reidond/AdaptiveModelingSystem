/**
 * Interfaces of the thesis modules (SPEC §6) plus `Solver` and `ResourcePool`.
 *
 * Interfaces only — algorithms arrive in M2 (solvers in M2a, intelligence in M2b).
 * Keep the module names from the thesis in type and doc comments.
 */
import type {
  ControlDecision,
  ControlState,
  EfficiencyVector,
  ExecutionForecast,
  ExecutionPlan,
  KnowledgeRecord,
  ModelResult,
} from "./control.ts";
import type { Discretization, Domain, MethodId, MethodParams, TaskFeatures } from "./domain.ts";
import type { ProblemSpec } from "./problems.ts";
import type { DxController } from "./solvers/controller.ts";
import type {
  ComplexityMatrix,
  DecompositionLevel,
  Resource,
  ResourceKind,
  Strategy,
  StrategyTier,
  Subtask,
  TaskGraph,
} from "./strategy.ts";

/**
 * Minimal structural cancellation signal. The platform `AbortSignal` satisfies it, which keeps
 * `@ams/core` free of DOM / Node / Cloudflare typings.
 */
export interface AbortSignalLike {
  readonly aborted: boolean;
  readonly reason?: unknown;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/** Progress report emitted by solvers and the execution engine. */
export interface ProgressEvent {
  /** Fraction completed in [0, 1]. */
  fraction: number;
  /** Free-form stage label, e.g. `"time-step"`, `"refine"`. */
  stage?: string;
  message?: string;
  /** Optional intermediate scalars (error, nodes, t …). */
  scalars?: Record<string, number>;
}

/** Execution context passed to solvers and engines. */
export interface SolveContext {
  onProgress?: (event: ProgressEvent) => void;
  signal?: AbortSignalLike;
  /** Monotonic millisecond clock; injected so core stays free of platform timers. */
  now?: () => number;
  /**
   * Work budget in node-steps (Σ over time steps of the node count). A solver whose projected or
   * accumulated work exceeds it throws `WorkBudgetError` instead of burning CPU: the platform
   * bounds every dispatched subtask this way, whatever time step the strategy asked for.
   */
  maxNodeSteps?: number;
  /**
   * P3 adaptive variants: Δx controller steering the mesh (the PPO policy of M3b); absent → the
   * deterministic heuristic. Other problems ignore it.
   */
  dxController?: DxController;
}

// ───────────────────────────── Solver ─────────────────────────────

/** A numerical solver: `solve(spec, params, ctx) → ModelResult`. Pure, deterministic. */
export interface Solver {
  readonly method: MethodId;
  /** Problems this solver can execute. */
  readonly problems: readonly ProblemSpec["problem"][];
  solve(spec: ProblemSpec, params: MethodParams, ctx: SolveContext): Promise<ModelResult>;
}

// ───────────────────────────── ResourcePool ─────────────────────────────

/** A pool of parallel execution units of one kind (Web Worker pool, edge fan-out, virtual cluster). */
export interface ResourcePool {
  readonly resource: Resource;
  readonly kind: ResourceKind;
  /** Currently idle units. */
  idle(): number;
  /** Run one subtask on a unit of this pool. */
  run(subtask: Subtask, spec: ProblemSpec, ctx: SolveContext): Promise<ModelResult>;
  /** Release all units. */
  dispose(): Promise<void>;
}

// ───────────────────────────── Modules ─────────────────────────────

/** Problem Analyzer: ProblemSpec → X, Ω, D(Ω,h). */
export interface ProblemAnalyzer {
  analyze(spec: ProblemSpec): {
    features: TaskFeatures;
    domain: Domain;
    discretization: Discretization;
  };
}

/** Complexity Estimator: C(X) and the complexity matrix **C**. */
export interface ComplexityEstimator {
  /** Integral complexity C(X) ∈ [0, 1]. */
  estimate(features: TaskFeatures): number;
  /** Strategy tier by thresholds C₁, C₂ (table 2.1). */
  tier(complexity: number): StrategyTier;
  /** Per-subtask criteria matrix **C** (N×K). */
  matrix(graph: TaskGraph, features: TaskFeatures): ComplexityMatrix;
}

/** ML Predictor: Y = f_ML(X'). Falls back to a heuristic when no model is loaded (SPEC §5.4). */
export interface MLPredictor {
  predict(features: TaskFeatures, strategy: Strategy): ExecutionForecast;
}

/** RL Controller: proposes a strategy (e.g. Δx levels) for a state; Decision Engine still validates. */
export interface RLController {
  /** Returns `null` when no policy is available. */
  selectStrategy(state: ControlState): Strategy | null;
}

/** Decision Engine: candidates → admissibility χ → scoring Q → S* → U = Γ(S*, R). */
export interface DecisionEngine {
  decide(state: ControlState, spec: ProblemSpec): ControlDecision;
  /** Correction after failed criteria: U_{t+1} = U_t + ΔU. */
  correct(previous: ControlDecision, state: ControlState): ControlDecision;
}

/** Scheduler: Π = Schedule(G, S*, R); list scheduling with static / dynamic / dynamic+ML modes. */
export interface Scheduler {
  schedule(graph: TaskGraph, strategy: Strategy, resources: readonly Resource[]): ExecutionPlan;
  /** Rebalance when utilization deviates; never breaks DAG order. */
  rebalance(
    plan: ExecutionPlan,
    graph: TaskGraph,
    utilization: Record<string, number>,
  ): ExecutionPlan;
}

/** Execution Engine: runs a plan on resource pools and reports progress. */
export interface ExecutionEngine {
  execute(
    plan: ExecutionPlan,
    graph: TaskGraph,
    spec: ProblemSpec,
    pools: readonly ResourcePool[],
    ctx: SolveContext,
  ): Promise<ModelResult[]>;
}

/** Resource Manager: inventory and allocation of R. */
export interface ResourceManager {
  list(): Resource[];
  /** Reserve capacity for a subtask; returns the chosen resource or `null`. */
  acquire(subtask: Subtask): Resource | null;
  release(resourceId: string, subtask: Subtask): void;
}

/** Result Aggregator: merges subtask results into the final Z. */
export interface ResultAggregator {
  aggregate(spec: ProblemSpec, partials: readonly ModelResult[]): ModelResult;
}

/** System Monitor: measures E and checks membership in E_dop. */
export interface SystemMonitor {
  observe(
    result: ModelResult,
    plan: ExecutionPlan,
    spec: ProblemSpec,
    elapsedMs: number,
  ): EfficiencyVector;
}

/** Knowledge Base: persists K = (X, S, Z, E) and finds neighbours in normalized feature space. */
export interface KnowledgeBase {
  add(record: KnowledgeRecord): Promise<void>;
  nearest(features: TaskFeatures, k: number): Promise<KnowledgeRecord[]>;
}

// Re-exported for implementers that only import from this module.
export type { DecompositionLevel };
