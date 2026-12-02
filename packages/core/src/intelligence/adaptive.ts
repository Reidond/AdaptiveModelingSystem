/**
 * Adaptive loop (SPEC §1, §3.7, thesis 3.31–3.40):
 *
 *   X → C(X) → S = {m, Θ, L, R} → U → (R, Z) → E → K,  with E → U′ (scheduler-local) or E → S′
 *
 * `runAdaptive(spec, deps)` iterates: decide (Decision Engine) → decompose → execute every
 * subtask through the Solver registry → schedule/measure (virtual execution of the real durations
 * on the assigned resources) → System Monitor E → if E ∈ E_dop stop and store in the KB, else
 * correct at the cheapest sufficient level. C(X) is recomputed each iteration from the mesh of the
 * previous strategy (crossing C₁/C₂ switches the tier). Errors never crash the run: failing
 * subtasks are retried with a halved time step, then their method is blocked and the engine
 * decides again; the loop is bounded by `maxIterations`.
 *
 * The trace is shaped for the thesis screens (Д1–Д5): iteration, method, h, level L, subtasks,
 * resources, error, time, utilization, criteria met.
 */
import type {
  EfficiencyVector,
  ExecutionForecast,
  KnowledgeRecord,
  ModelResult,
} from "../control.ts";
import type { MethodId, MethodParams, TaskFeatures } from "../domain.ts";
import type { Neighbour } from "../kb/memory.ts";
import type { AbortSignalLike, MLPredictor, ResultAggregator, RLController } from "../modules.ts";
import type { ObjectiveWeights, ProblemId, ProblemSpec } from "../problems.ts";
import type { CostModel } from "../scheduler/cost-model.ts";
import { expandUnits, type SchedMode } from "../scheduler/listsched.ts";
import { HeuristicScheduler, planFromResult, summarizeSchedule } from "../scheduler/scheduler.ts";
import type { DxController } from "../solvers/controller.ts";
import { isWorkBudgetError } from "../solvers/runtime.ts";
import type { DecompositionLevel, Resource, Strategy, StrategyTier, Subtask } from "../strategy.ts";
import { type AggregateTiming, combineTiming, type TimingSource } from "../timing.ts";
import { axisNodesFor, buildProblemModel, hReference, nodesFor } from "./analyzer.ts";
import { defaultResources } from "./config.ts";
import { DecisionEngineImpl, type DecisionReport, strategyKey } from "./decision.ts";
import type { Decomposition } from "./decomposition.ts";
import { workFactorOf } from "./methods.ts";
import { SystemMonitorImpl } from "./monitor.ts";
import { at, round, sum } from "./prng.ts";
import type { SolverRegistry, SubtaskSolveContext } from "./solver-registry.ts";

/**
 * Knowledge base as the loop uses it. `InMemoryKnowledgeBase` (sync) and the D1-backed one of the
 * platform (async) both satisfy it.
 */
export interface KnowledgeStore {
  query(
    features: TaskFeatures,
    k: number,
    opts?: { problem?: ProblemId },
  ): Neighbour[] | Promise<Neighbour[]>;
  add(record: KnowledgeRecord): Promise<void>;
  size(): number | Promise<number>;
}

/** One subtask handed to a dispatcher (a graph node with a subdomain, plus the attempt's Θ). */
export interface SubtaskDispatchRequest {
  spec: ProblemSpec;
  subtask: Subtask;
  method: MethodId;
  params: MethodParams;
  iteration: number;
  attempt: number;
  /** Compute subtasks in this iteration (dispatchers run a lone subtask inline). */
  batchSize: number;
}

export interface SubtaskOutcome {
  result: ModelResult;
  /** Wall-clock milliseconds the subtask took where it ran (not counting queueing). */
  wallMs: number;
  /** Unit that executed it, e.g. `edge-cpu#2`, `browser-cpu#0`. */
  resource: string;
  /** `inline | fanout | browser | …` — how it was executed. */
  executedOn: string;
  /** Where `wallMs` comes from (a dispatcher that does not label its times leaves it out). */
  timing?: TimingSource;
}

/** Hooks a dispatcher uses to tell the loop that a subtask really started on a unit. */
export interface DispatchHooks {
  started(resource: string): void;
}

/**
 * Where subtasks execute. The default runs them in-process through the solver registry; the
 * platform plugs in edge fan-out (separate Worker invocations) or the browser Web Worker pool.
 */
export interface SubtaskDispatcher {
  /** Subtasks in flight at once (default 1). */
  concurrency: number;
  dispatch(req: SubtaskDispatchRequest, hooks: DispatchHooks): Promise<SubtaskOutcome>;
}

export interface SubtaskEvent {
  phase: "start" | "end";
  iteration: number;
  attempt: number;
  subtaskId: string;
  method: MethodId;
  /** Unit it ran on (`edge-cpu#1`, `browser-cpu#3` …). */
  resource: string;
  executedOn: string;
  h?: number;
  ok?: boolean;
  wallMs?: number;
  /** Source of `wallMs` (end events of a labelled dispatcher). */
  timing?: TimingSource;
  error?: string;
}

/** Everything the loop needs to continue after an interruption (persisted by the run coordinator). */
export interface AdaptiveCheckpoint {
  version: 1;
  /** Iteration to run next. */
  nextIteration: number;
  meshStep: number;
  prevStrategy?: Strategy;
  prevEfficiency?: EfficiencyVector;
  blocked: MethodId[];
  failed: string[];
  trace: IterationRow[];
  events: RunEvent[];
  /** Predictor calibration learned by the FeedbackProcessor, per method. */
  calibration: Record<string, { error: number; time: number }>;
  /** Last successful iteration (for the final KB record). */
  last?: {
    efficiency: EfficiencyVector;
    strategy: Strategy;
    result: ModelResult;
    subtaskCount: number;
  };
  converged: boolean;
  noStrategy: boolean;
}

/** Thrown inside the loop when `deps.signal` aborts; `runAdaptive` turns it into status `cancelled`. */
export class RunCancelledError extends Error {
  readonly code = "cancelled";
  constructor() {
    super("run cancelled");
    this.name = "RunCancelledError";
  }
}

export interface AdaptiveDeps {
  solvers: SolverRegistry;
  resources?: readonly Resource[];
  kb?: KnowledgeStore;
  /** Id generator for the KB record of this run (default `kb-<problem>-<size+1>`). */
  newKbId?: () => string;
  /** Execution backend for subtasks (default: in-process registry call, sequential). */
  dispatcher?: SubtaskDispatcher;
  /** Cooperative cancellation: checked between iterations and before every dispatch. */
  signal?: AbortSignalLike;
  /**
   * Bound on the dispatched work, in node-steps (nodes × time steps of the strategy's own Θ).
   * A strategy whose decomposition plans more than `subtaskNodeSteps` for one subtask or
   * `iterationNodeSteps` for the iteration is rejected before anything is dispatched (it counts as
   * a failed strategy and the engine decides again); solvers also get `subtaskNodeSteps` as
   * `SolveContext.maxNodeSteps`, which stops a subtask whose real work overshoots the plan.
   * Absent → unbounded (CLI, tests).
   */
  workBudget?: { subtaskNodeSteps?: number; iterationNodeSteps?: number };
  onSubtask?: (event: SubtaskEvent) => void;
  /** Called with the decision of an iteration right before its subtasks are dispatched. */
  onIterationStart?: (info: {
    iteration: number;
    tier: StrategyTier;
    method: MethodId;
    level: DecompositionLevel;
    h: number;
    subtasks: number;
    resources: ResourceUse[];
  }) => void | Promise<void>;
  /** Called after every iteration with the state needed to resume the loop. */
  onCheckpoint?: (checkpoint: AdaptiveCheckpoint) => void | Promise<void>;
  /** Continue a previous run from its last checkpoint. */
  resume?: AdaptiveCheckpoint;
  ml?: MLPredictor;
  rl?: RLController;
  /** P3 adaptive subtasks: Δx controller steering the mesh (the PPO policy); absent → heuristic. */
  dxController?: DxController;
  /** Runtime cost model of the scheduler's `dynamic-ml` mode (default: the heuristic estimate). */
  costModel?: CostModel;
  /**
   * Which learned models drive this run — `predictor`, `costModel`, `controller` → `kind@version`
   * or `heuristic`. Recorded on every iteration row and on the KB record (provenance).
   */
  models?: Record<string, string>;
  /** Maximum adaptation iterations (default 8). */
  maxIterations?: number;
  /** Retries of a failing subtask with τ halved (default 2). */
  maxRetries?: number;
  allowSimulated?: boolean;
  weights?: Partial<ObjectiveWeights>;
  /** Pilot coarsening: iteration 0 starts on a mesh `pilot` × coarser than the reference (default 4). */
  pilot?: number;
  /**
   * Run iteration 0 as the table-2.1 baseline probe (classic method, coarse pilot mesh,
   * sequential) so its measurement calibrates the predictor (default true).
   */
  probe?: boolean;
  /** Override the tier-based scheduler mode. */
  schedulerMode?: SchedMode;
  now?: () => number;
  onIteration?: (row: IterationRow) => void;
}

export interface ResourceUse {
  id: string;
  units: number;
}

export interface IterationRow {
  iteration: number;
  status: "ok" | "solver-error";
  /** C(X^(k)) used for this iteration's decision and its tier. */
  complexity: number;
  tier: StrategyTier;
  method: MethodId;
  /** Who proposed the strategy: heuristic generator, KB prior, RL policy. */
  source: Strategy["source"];
  /** Subdomain method counts when L₅ mixes methods. */
  methodMix: Record<string, number>;
  h: number;
  tau?: number;
  level: DecompositionLevel;
  subtasks: number;
  meshNodes: number;
  resources: ResourceUse[];
  threads: number;
  schedulerMode: SchedMode;
  /** `null` when the iteration failed before producing a result. */
  error: number | null;
  timeMs: number | null;
  utilization: Record<string, number>;
  utilizationMean: number;
  memoryMB: number;
  criteria: { error: boolean; time: boolean; memory: boolean };
  criteriaMet: boolean;
  /** How this iteration came about: the initial decision, a strategy change S′ or a local plan fix U′. */
  correction: "initial" | "S'" | "U'";
  /** What changed relative to the previous iteration's strategy. */
  changes: string[];
  /** Y of the chosen strategy; `source` says who produced it (`ml`, `heuristic` or `anchored`, SPEC §9). */
  forecast: { error: number; timeMs: number; source?: ExecutionForecast["source"] };
  /** observed / forecast (what the FeedbackProcessor calibrates). */
  ratio: { error: number; time: number };
  /** Admissible / total candidates of the decision. */
  candidates: { admissible: number; total: number };
  message?: string;
  /** Measurements of the real execution of this iteration's subtasks. */
  execution?: ExecutionStats;
  /** Learned models behind this iteration (`predictor`, `costModel`, `controller` → `kind@version` | `heuristic`). */
  models?: Record<string, string>;
  /** Spatial decomposition of this iteration (L₄/L₅ subdomains: the decomposition heatmap, thesis fig. Д2). */
  decomposition?: RowDecomposition;
}

/** Compact view of a {@link Decomposition} stored on an iteration row. */
export interface RowDecomposition {
  level: DecompositionLevel;
  /** Subdomain counts per axis. */
  split: number[];
  subdomains: Array<{
    id: string;
    /** Position in the subdomain grid, one index per axis. */
    index: number[];
    bounds: [number, number][];
    /** ℓᵢ: local complexity indicator. */
    local: number;
    h: number;
    method: MethodId;
    nodes: number;
    /** Estimated relative cost (ms on one edge-cpu unit, per window). */
    cost: number;
  }>;
}

/** Real timings of one iteration's subtask execution (`timeMs` of the row is the planned makespan). */
export interface ExecutionStats {
  /** Wall-clock time from the first dispatch to the last result. */
  wallMs: number;
  /** Σ of the subtasks' own durations. */
  subtaskMs: number;
  /** subtaskMs / wallMs — how many subtasks were effectively running at once. */
  parallelism: number;
  /** Subtask counts by execution backend (`inline`, `fanout`, `browser`, `edge-fallback` …). */
  executedOn: Record<string, number>;
  /** Per-subtask `[id, resource, ms]`. */
  timings: Array<[string, string, number]>;
  /** Where the durations above come from: one {@link TimingSource}, or `mixed` (absent: unlabelled). */
  timing?: AggregateTiming;
}

export interface RunEvent {
  iteration: number;
  kind:
    | "solver-error"
    | "retry"
    | "method-blocked"
    | "scheduler-correction"
    | "no-strategy"
    | "work-budget";
  message: string;
}

export interface AdaptiveRun {
  problem: ProblemSpec["problem"];
  status: "converged" | "max-iterations" | "failed" | "cancelled";
  iterations: number;
  maxIterations: number;
  epsilon: number;
  trace: IterationRow[];
  events: RunEvent[];
  /** Number of iterations whose strategy differs from the previous one. */
  strategySwitches: number;
  summary: {
    task: Record<string, unknown>;
    strategy: Record<string, unknown> | null;
    results: Record<string, unknown> | null;
  };
  kb: { neighbours: number; stored: string | null };
  /** True when a result or a resource of the run is simulated (synthetic solver, virtual cluster). */
  simulated: boolean;
  solver: "synthetic" | "registered";
}

/** Result Aggregator: area-weighted L2 of the subdomain errors, summed work. */
export class SimpleResultAggregator implements ResultAggregator {
  aggregate(spec: ProblemSpec, partials: readonly ModelResult[]): ModelResult {
    if (partials.length === 0) throw new Error("no partial results to aggregate");
    const areas = partials.map((p) => p.scalars.area ?? 1);
    const total = sum(areas) || 1;
    const errors = partials.map((p) => p.scalars.error ?? 0);
    if (!errors.every((e) => Number.isFinite(e) && e >= 0)) {
      throw new Error("a subtask error is not a finite, non-negative number");
    }
    // Area-weighted L2, scaled by the largest error so Σ area·e² cannot overflow for huge (finite)
    // errors: the aggregate is always a finite number, never ∞ / NaN.
    const maxErr = Math.max(...errors);
    const ratio2 =
      maxErr > 0 ? sum(areas.map((a, i) => a * ((errors[i] as number) / maxErr) ** 2)) / total : 0;
    const err2Root = maxErr * Math.sqrt(ratio2);
    const counts = new Map<MethodId, number>();
    for (const p of partials) counts.set(p.method, (counts.get(p.method) ?? 0) + 1);
    const method =
      [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? at(partials, 0).method;
    return {
      problem: spec.problem,
      method,
      scalars: {
        error: err2Root,
        maxSubdomainError: maxErr,
        nodes: sum(partials.map((p) => p.scalars.nodes ?? 0)),
        memoryMB: sum(partials.map((p) => p.scalars.memoryMB ?? 0)),
      },
      series: [],
      fields: [],
      wallTimeMs: sum(partials.map((p) => p.wallTimeMs)),
      simulated: partials.some((p) => p.simulated),
      meta: { subtasks: partials.length },
    };
  }
}

const TIER_MODE: Record<StrategyTier, SchedMode> = {
  base: "static",
  adaptive: "dynamic",
  intelligent: "dynamic-ml",
};

function resourceUse(strategy: Strategy): ResourceUse[] {
  return strategy.resources
    .filter((r) => r.available)
    .map((r) => ({ id: r.id, units: r.capacity }));
}

function describeChange(prev: IterationRow | undefined, next: IterationRow): string[] {
  if (!prev) return [];
  const out: string[] = [];
  if (prev.method !== next.method) out.push(`method ${prev.method} → ${next.method}`);
  if (Math.abs(prev.h - next.h) > 1e-12 * Math.max(1, prev.h))
    out.push(`h ${round(prev.h, 6)} → ${round(next.h, 6)}`);
  if (prev.level !== next.level) out.push(`level ${prev.level} → ${next.level}`);
  if (prev.tier !== next.tier) out.push(`tier ${prev.tier} → ${next.tier}`);
  const r = (x: IterationRow) => x.resources.map((u) => `${u.id}×${u.units}`).join("+");
  if (r(prev) !== r(next)) out.push(`resources ${r(prev)} → ${r(next)}`);
  if (prev.schedulerMode !== next.schedulerMode)
    out.push(`scheduler ${prev.schedulerMode} → ${next.schedulerMode}`);
  return out;
}

interface Execution {
  ok: boolean;
  results: Map<string, ModelResult>;
  /** Duration of every graph node in ms (compute nodes: measured; setup/aggregate: modelled). */
  actual: Record<string, number>;
  stats: ExecutionStats;
  failedMethod?: MethodId;
  message?: string;
  /** The failure was the work budget (a strategy problem, not a broken method). */
  workBudget?: boolean;
}

/** Names the first scalar of a subtask result that the loop cannot use, else `undefined`. */
function unusableScalar(result: ModelResult): string | undefined {
  const { error, nodes, memoryMB, area } = result.scalars;
  if (typeof error !== "number" || !Number.isFinite(error) || error < 0) {
    return `error (${String(error)})`;
  }
  for (const [name, v] of Object.entries({ nodes, memoryMB, area })) {
    if (v !== undefined && !Number.isFinite(v)) return `${name} (${String(v)})`;
  }
  return undefined;
}

/**
 * The learned models behind one iteration row. The Δx controller (the PPO policy of P3) steers
 * AdaptiveFDM subtasks only; a row whose adaptive subtasks all ran AdaptiveFEM (its own residual
 * indicator) did not use it, so its controller is recorded as `heuristic`, never `rl-policy@…`.
 */
function modelsOfRow(
  models: Record<string, string>,
  mix: Readonly<Record<string, number>>,
): Record<string, string> {
  const controller = models.controller;
  if (controller === undefined || controller === "heuristic") return models;
  if ((mix.AdaptiveFEM ?? 0) > 0 && !((mix.AdaptiveFDM ?? 0) > 0)) {
    return { ...models, controller: "heuristic" };
  }
  return models;
}

/**
 * Work planned by a decomposition (Σ nodes × steps × the method's work factor per subtask, from the
 * strategy's own h and τ — `workFactorOf`: 1 for finite differences, more for FEM, whose node-step
 * is an implicit solve) against the budget; returns the reason when it is over, else `undefined`.
 * The solvers charge the same factors to `maxNodeSteps`, so the plan and the run agree.
 */
export function plannedWorkViolation(
  decomposition: Decomposition,
  budget: AdaptiveDeps["workBudget"],
): string | undefined {
  if (!budget) return undefined;
  let total = 0;
  let max = 0;
  for (const s of decomposition.subdomains) {
    const work =
      s.nodes * s.steps * decomposition.windows * workFactorOf(s.method, s.bounds.length);
    total += work;
    max = Math.max(max, work);
  }
  const fmt = (x: number): string => (Number.isFinite(x) ? x.toExponential(2) : "∞");
  if (budget.subtaskNodeSteps !== undefined && !(max <= budget.subtaskNodeSteps)) {
    return `work budget exceeded: a subtask plans ${fmt(max)} node-steps (nodes × T/τ of the strategy), the limit is ${fmt(budget.subtaskNodeSteps)}`;
  }
  if (budget.iterationNodeSteps !== undefined && !(total <= budget.iterationNodeSteps)) {
    return `work budget exceeded: the iteration plans ${fmt(total)} node-steps, the limit is ${fmt(budget.iterationNodeSteps)}`;
  }
  return undefined;
}

/** Monotonic clock of the platform (frozen between I/O in Workers; dispatchers tick before reading). */
const platformNow: () => number = (() => {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf && typeof perf.now === "function" ? () => perf.now() : Date.now;
})();

/** Default dispatcher: the subtask runs in-process through the solver registry, one at a time. */
function localDispatcher(deps: AdaptiveDeps): SubtaskDispatcher {
  const now = deps.now ?? platformNow;
  return {
    concurrency: 1,
    async dispatch(req, hooks) {
      const solver = deps.solvers.get(req.method, req.spec.problem);
      if (!solver) throw new Error(`no solver registered for ${req.method} on ${req.spec.problem}`);
      hooks.started("local#0");
      const ctx: SubtaskSolveContext = {
        subtask: req.subtask,
        iteration: req.iteration,
        attempt: req.attempt,
        ...(deps.dxController && req.spec.problem === "P3"
          ? { dxController: deps.dxController }
          : {}),
        ...(deps.signal ? { signal: deps.signal } : {}),
        ...(deps.workBudget?.subtaskNodeSteps === undefined
          ? {}
          : { maxNodeSteps: deps.workBudget.subtaskNodeSteps }),
      };
      const t0 = now();
      const result = await solver.solve(req.spec, req.params, ctx);
      const measured = now() - t0;
      return {
        result,
        wallMs: result.wallTimeMs > 0 ? result.wallTimeMs : measured,
        resource: "local#0",
        executedOn: "inline",
        // The process clock (CLI, tests); synthetic solvers model their own durations.
        timing: result.simulated ? "simulated" : "node",
      };
    },
  };
}

async function executeSubtasks(
  spec: ProblemSpec,
  decomposition: Decomposition,
  deps: AdaptiveDeps,
  iteration: number,
  events: RunEvent[],
): Promise<Execution> {
  const results = new Map<string, ModelResult>();
  const actual: Record<string, number> = {};
  const maxRetries = deps.maxRetries ?? 2;
  const dispatcher = deps.dispatcher ?? localDispatcher(deps);
  const now = deps.now ?? platformNow;
  const timings: Array<[string, string, number]> = [];
  const sources: TimingSource[] = [];
  const executedOn: Record<string, number> = {};
  const compute: Subtask[] = [];
  for (const node of decomposition.graph.nodes) {
    if (!node.subdomain) actual[node.id] = node.cost;
    else compute.push(node as Subtask);
  }
  const emptyStats = (): ExecutionStats => ({
    wallMs: 0,
    subtaskMs: 0,
    parallelism: 1,
    executedOn,
    timings,
  });
  for (const node of compute) {
    if (!deps.solvers.get(node.method, spec.problem)) {
      const message = `no solver registered for ${node.method} on ${spec.problem}`;
      events.push({ iteration, kind: "solver-error", message });
      return {
        ok: false,
        results,
        actual,
        stats: emptyStats(),
        failedMethod: node.method,
        message,
      };
    }
  }
  let failure: { method: MethodId; message: string; workBudget?: boolean } | undefined;
  let cursor = 0;
  const t0 = now();

  const runNode = async (node: Subtask): Promise<void> => {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (deps.signal?.aborted) throw new RunCancelledError();
      const params: MethodParams = {
        ...node.params,
        ...(node.params.tau === undefined ? {} : { tau: node.params.tau / 2 ** attempt }),
      };
      let resource = "";
      const emit = (e: Partial<SubtaskEvent> & Pick<SubtaskEvent, "phase">): void =>
        deps.onSubtask?.({
          iteration,
          attempt,
          subtaskId: node.id,
          method: node.method,
          resource,
          executedOn: "",
          ...(node.params.h === undefined ? {} : { h: node.params.h }),
          ...e,
        });
      let startedEmitted = false;
      try {
        const outcome = await dispatcher.dispatch(
          {
            spec,
            subtask: node,
            method: node.method,
            params,
            iteration,
            attempt,
            batchSize: compute.length,
          },
          {
            started(r) {
              resource = r;
              startedEmitted = true;
              emit({ phase: "start" });
            },
          },
        );
        resource = outcome.resource;
        if (!startedEmitted) emit({ phase: "start", executedOn: outcome.executedOn });
        // A result the aggregator, the monitor and the KB can use: finite, non-negative error and
        // finite work counts. Anything else is a failed subtask (retry / block / decide again) —
        // never clamped to a number, never carried into E or K.
        const bad = unusableScalar(outcome.result);
        if (bad) throw new Error(`subtask result has an unusable ${bad}`);
        results.set(node.id, outcome.result);
        const ms = Math.max(outcome.wallMs, 1e-3);
        actual[node.id] = ms;
        timings.push([node.id, outcome.resource, ms]);
        if (outcome.timing) sources.push(outcome.timing);
        executedOn[outcome.executedOn] = (executedOn[outcome.executedOn] ?? 0) + 1;
        emit({
          phase: "end",
          ok: true,
          wallMs: ms,
          executedOn: outcome.executedOn,
          ...(outcome.timing ? { timing: outcome.timing } : {}),
        });
        return;
      } catch (e) {
        if (e instanceof RunCancelledError) throw e;
        const message = `${node.id} (${node.method}) attempt ${attempt}: ${(e as Error).message}`;
        events.push({ iteration, kind: "solver-error", message });
        if (!startedEmitted) emit({ phase: "start" });
        emit({ phase: "end", ok: false, error: (e as Error).message });
        if (isWorkBudgetError(e)) {
          // Halving τ would only add work: the strategy is too expensive, the method is fine.
          failure ??= { method: node.method, message, workBudget: true };
          return;
        }
        if (attempt < maxRetries) {
          events.push({
            iteration,
            kind: "retry",
            message: `retrying ${node.id} with τ/${2 ** (attempt + 1)}`,
          });
        } else {
          failure ??= { method: node.method, message };
          return;
        }
      }
    }
  };

  const lane = async (): Promise<void> => {
    while (!failure) {
      if (deps.signal?.aborted) throw new RunCancelledError();
      const node = compute[cursor++];
      if (!node) return;
      await runNode(node);
    }
  };
  const lanes = Math.max(1, Math.min(dispatcher.concurrency, compute.length));
  await Promise.all(Array.from({ length: compute.length ? lanes : 0 }, lane));

  const subtaskMs = timings.reduce((a, t) => a + t[2], 0);
  // Simulated (synthetic) results carry modelled durations: report them as a serial run so the
  // trace stays deterministic. Real results are timed against the clock.
  const modelled = results.size > 0 && [...results.values()].every((r) => r.simulated);
  const wallMs = modelled ? subtaskMs : Math.max(0, now() - t0);
  const timing = combineTiming(sources);
  const stats: ExecutionStats = {
    wallMs,
    subtaskMs,
    parallelism: wallMs > 0 ? subtaskMs / wallMs : 1,
    executedOn,
    timings: timings.sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    ...(timing ? { timing } : {}),
  };
  if (failure) {
    return {
      ok: false,
      results,
      actual,
      stats,
      failedMethod: failure.method,
      message: failure.message,
      ...(failure.workBudget ? { workBudget: true } : {}),
    };
  }
  return { ok: true, results, actual, stats };
}

/** Peak concurrent memory of a schedule (MB). */
function peakMemory(
  placements: readonly { id: string; start: number; finish: number }[],
  memory: ReadonlyMap<string, number>,
): number {
  const events: [number, number][] = [];
  for (const p of placements) {
    const m = memory.get(p.id) ?? 0;
    events.push([p.start, m], [p.finish, -m]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let peak = 0;
  for (const [, delta] of events) {
    cur += delta;
    peak = Math.max(peak, cur);
  }
  return peak;
}

export async function runAdaptive(spec: ProblemSpec, deps: AdaptiveDeps): Promise<AdaptiveRun> {
  const resources = deps.resources ?? defaultResources();
  const maxIterations = deps.maxIterations ?? 8;
  const engine = new DecisionEngineImpl({
    predictor: deps.ml,
    rl: deps.rl,
    resources,
    solvers: deps.solvers,
    allowSimulated: deps.allowSimulated,
  });
  const monitor = new SystemMonitorImpl(resources);
  const aggregator = new SimpleResultAggregator();
  const model = buildProblemModel(spec, resources);
  const href = hReference(model);
  let pilot = deps.pilot ?? 4;
  while (pilot > 1 && Math.min(...axisNodesFor(model, href * pilot)) < 8) pilot /= 2;
  // The pilot mesh must still resolve the solution (no aliased "convergence" on a too-coarse mesh).
  let meshStep = Math.min(href * pilot, model.hResolve ?? Number.POSITIVE_INFINITY);

  const events: RunEvent[] = [];
  const trace: IterationRow[] = [];
  const blocked = new Set<MethodId>();
  const failed = new Set<string>();
  const neighbours = deps.kb
    ? await deps.kb.query(model.features, 3, { problem: spec.problem })
    : [];
  let prevStrategy: Strategy | undefined;
  let prevEfficiency: EfficiencyVector | undefined;
  let finalE: EfficiencyVector | undefined;
  let finalStrategy: Strategy | undefined;
  let finalSubtasks = 0;
  let finalResult: ModelResult | undefined;
  let converged = false;
  let noStrategy = false;
  let cancelled = false;
  let startIteration = 0;

  const resume = deps.resume;
  if (resume) {
    startIteration = resume.nextIteration;
    meshStep = resume.meshStep;
    prevStrategy = resume.prevStrategy;
    prevEfficiency = resume.prevEfficiency;
    for (const m of resume.blocked) blocked.add(m);
    for (const k of resume.failed) failed.add(k);
    trace.push(...resume.trace);
    events.push(...resume.events);
    for (const [method, c] of Object.entries(resume.calibration)) {
      engine.predictor.calibration.set(method, c);
    }
    if (resume.last) {
      finalE = resume.last.efficiency;
      finalStrategy = resume.last.strategy;
      finalResult = resume.last.result;
      finalSubtasks = resume.last.subtaskCount;
    }
    converged = resume.converged;
    noStrategy = resume.noStrategy;
  }

  const snapshot = (nextIteration: number): AdaptiveCheckpoint => ({
    version: 1,
    nextIteration,
    meshStep,
    ...(prevStrategy ? { prevStrategy } : {}),
    ...(prevEfficiency ? { prevEfficiency } : {}),
    blocked: [...blocked],
    failed: [...failed],
    trace: [...trace],
    events: [...events],
    calibration: Object.fromEntries(engine.predictor.calibration),
    ...(finalE && finalStrategy && finalResult
      ? {
          last: {
            efficiency: finalE,
            strategy: finalStrategy,
            result: finalResult,
            subtaskCount: finalSubtasks,
          },
        }
      : {}),
    converged,
    noStrategy,
  });

  try {
    for (let t = startIteration; t < maxIterations && !converged && !noStrategy; t++) {
      if (deps.signal?.aborted) throw new RunCancelledError();
      const probing = t === 0 && (deps.probe ?? true);
      const report: DecisionReport = probing
        ? engine.baselineReport(spec, { t, meshStep, blockedMethods: [...blocked] })
        : engine.decideWithReport(spec, {
            t,
            meshStep,
            strategy: prevStrategy,
            efficiency: prevEfficiency,
            previousEfficiency: prevEfficiency,
            neighbours: t <= 1 ? neighbours : [],
            blockedMethods: [...blocked],
            failedStrategies: failed,
            weights: deps.weights,
            schedulerMode: deps.schedulerMode,
            correction: t > 0,
          });
      if (!report.decision || !report.decomposition) {
        events.push({
          iteration: t,
          kind: "no-strategy",
          message: "no executable strategy left (all methods blocked or unavailable)",
        });
        noStrategy = true;
        break;
      }
      const strategy = report.decision.strategy;
      const decomposition = report.decomposition;
      const chosen = report.candidates.find((c) => c.selected);
      const mode = probing ? "static" : (deps.schedulerMode ?? TIER_MODE[report.tier]);
      const meshOfStrategy = strategy.params.h ?? href;

      await deps.onIterationStart?.({
        iteration: t,
        tier: report.tier,
        method: strategy.method,
        level: strategy.level,
        h: meshOfStrategy,
        subtasks: decomposition.subtaskCount,
        resources: resourceUse(strategy),
      });
      // Bound the work the strategy's own (h, τ) would dispatch — before anything runs.
      const overBudget = plannedWorkViolation(decomposition, deps.workBudget);
      let exec: Execution;
      if (overBudget) {
        events.push({ iteration: t, kind: "work-budget", message: overBudget });
        exec = {
          ok: false,
          results: new Map(),
          actual: {},
          stats: { wallMs: 0, subtaskMs: 0, parallelism: 1, executedOn: {}, timings: [] },
          message: overBudget,
          workBudget: true,
        };
      } else {
        exec = await executeSubtasks(spec, decomposition, deps, t, events);
      }
      if (!exec.ok) {
        if (exec.failedMethod && !exec.workBudget) {
          blocked.add(exec.failedMethod);
          events.push({
            iteration: t,
            kind: "method-blocked",
            message: `${exec.failedMethod} blocked after repeated failure; deciding again`,
          });
        }
        const row = failureRow(
          t,
          report,
          strategy,
          decomposition,
          mode,
          trace.at(-1),
          exec.message ?? "solver error",
          deps.models,
        );
        row.execution = exec.stats;
        trace.push(row);
        deps.onIteration?.(row);
        meshStep = meshOfStrategy;
        prevStrategy = strategy;
        if (chosen) {
          failed.add(chosen.id);
          if (exec.workBudget) {
            // The work of a strategy (method, mesh, level) does not depend on which resources run
            // it: its siblings over other resource sets would be refused or stopped the same way.
            const stem = chosen.id.slice(0, chosen.id.lastIndexOf("/") + 1);
            if (stem.length > 0) {
              for (const c of report.candidates) if (c.id.startsWith(stem)) failed.add(c.id);
            }
          }
        }
        await deps.onCheckpoint?.(snapshot(t + 1));
        continue;
      }

      // Execute on the assigned resources (durations are the solvers' own times).
      const scheduler = new HeuristicScheduler({
        mode,
        ...(deps.costModel ? { costModel: deps.costModel } : {}),
      });
      const units = expandUnits(
        strategy.resources.filter((r) => r.available),
        { includeSimulated: true },
      );
      const sched = scheduler.run(decomposition.graph, units, exec.actual);
      let plan = planFromResult(sched, mode);
      const partials = [...exec.results.values()];
      const aggregated = aggregator.aggregate(spec, partials);
      const memory = new Map<string, number>();
      for (const [id, r] of exec.results) memory.set(id, r.scalars.memoryMB ?? 0);
      const result: ModelResult = {
        ...aggregated,
        scalars: { ...aggregated.scalars, memoryMB: peakMemory(sched.placements, memory) },
        // `wallTimeMs` (Σ of the subtasks' times) and E.timeMs are only as good as their source.
        meta: {
          ...aggregated.meta,
          ...(exec.stats.timing ? { timing: exec.stats.timing } : {}),
        },
      };
      let efficiency = monitor.observe(result, plan, spec, sched.makespan);
      let correction: IterationRow["correction"] = t === 0 ? "initial" : "S'";
      let rowMode = mode;

      // E → U′: error is fine but time/balance is not → fix the plan locally, no strategy change.
      if (
        !efficiency.admissible &&
        efficiency.criteria.error &&
        !efficiency.criteria.time &&
        mode !== "dynamic-ml"
      ) {
        const better = new HeuristicScheduler({
          mode: "dynamic-ml",
          ...(deps.costModel ? { costModel: deps.costModel } : {}),
        });
        const s2 = better.run(decomposition.graph, units, exec.actual);
        const rebalanced = better.rebalance(
          planFromResult(s2, "dynamic-ml"),
          decomposition.graph,
          {},
          units,
        );
        const e2 = monitor.observe(result, rebalanced, spec, rebalanced.makespan ?? s2.makespan);
        events.push({
          iteration: t,
          kind: "scheduler-correction",
          message: `U′: ${mode} → dynamic-ml, makespan ${round(efficiency.timeMs, 1)} → ${round(e2.timeMs, 1)} ms`,
        });
        if (e2.timeMs < efficiency.timeMs) {
          plan = rebalanced;
          efficiency = e2;
          correction = "U'";
          rowMode = "dynamic-ml";
        }
      }
      if (exec.stats.timing) efficiency = { ...efficiency, timing: exec.stats.timing };

      const forecast = chosen?.forecast ?? { error: efficiency.error, timeMs: efficiency.timeMs };
      const fb = chosen
        ? engine.feedback.process(strategy, chosen.forecast, efficiency)
        : { errorRatio: 1, timeRatio: 1 };
      const stats = summarizeSchedule(sched, decomposition.graph, exec.actual);
      const mix: Record<string, number> = {};
      for (const s of decomposition.subdomains) mix[s.method] = (mix[s.method] ?? 0) + 1;
      const row: IterationRow = {
        iteration: t,
        status: "ok",
        complexity: report.complexity,
        tier: report.tier,
        method: strategy.method,
        source: strategy.source,
        ...(deps.models ? { models: modelsOfRow(deps.models, mix) } : {}),
        methodMix: mix,
        h: meshOfStrategy,
        ...(strategy.params.tau === undefined ? {} : { tau: strategy.params.tau }),
        level: strategy.level,
        subtasks: decomposition.subtaskCount,
        meshNodes: decomposition.meshNodes,
        resources: resourceUse(strategy),
        threads: sum(resourceUse(strategy).map((u) => u.units)),
        schedulerMode: rowMode,
        error: efficiency.error,
        timeMs: efficiency.timeMs,
        utilization: efficiency.utilization,
        utilizationMean: stats.perUnit.length
          ? sum(stats.perUnit.map((u) => u.utilization)) / stats.perUnit.length
          : 0,
        memoryMB: efficiency.memoryMB,
        criteria: efficiency.criteria,
        criteriaMet: efficiency.admissible,
        correction,
        changes: [],
        forecast: {
          error: forecast.error,
          timeMs: forecast.timeMs,
          ...("source" in forecast ? { source: forecast.source } : {}),
        },
        ratio: { error: fb.errorRatio, time: fb.timeRatio },
        candidates: { admissible: report.counts.admissible, total: report.counts.total },
        ...(report.relaxed ? { message: "no candidate met every goal (relaxed choice)" } : {}),
        execution: exec.stats,
        decomposition: {
          level: decomposition.level,
          split: decomposition.split,
          subdomains: decomposition.subdomains.map((d) => ({
            id: d.id,
            index: d.index,
            bounds: d.bounds,
            local: round(d.local, 4),
            h: d.h,
            method: d.method,
            nodes: d.nodes,
            cost: round(d.cost, 3),
          })),
        },
      };
      const lastOk = [...trace].reverse().find((r) => r.status === "ok");
      row.changes = describeChange(lastOk ?? trace.at(-1), row);
      trace.push(row);
      deps.onIteration?.(row);

      finalE = efficiency;
      finalStrategy = strategy;
      finalSubtasks = decomposition.subtaskCount;
      finalResult = result;
      prevStrategy = strategy;
      prevEfficiency = efficiency;
      if (efficiency.admissible) {
        converged = true;
      } else {
        if (chosen) failed.add(chosen.id);
        meshStep = meshOfStrategy;
      }
      await deps.onCheckpoint?.(snapshot(t + 1));
    }
  } catch (e) {
    if (!(e instanceof RunCancelledError)) throw e;
    cancelled = true;
  }

  // Knowledge base: store the outcome (X, S, Z, E).
  let stored: string | null = null;
  if (deps.kb && finalStrategy && finalE && finalResult) {
    const id = deps.newKbId?.() ?? `kb-${spec.problem}-${(await deps.kb.size()) + 1}`;
    const record: KnowledgeRecord = {
      id,
      problem: spec.problem,
      createdAt: Math.max(0, Math.floor(deps.now?.() ?? 0)),
      features: model.features,
      complexity: engine.estimator.estimate(model.features),
      strategy: finalStrategy,
      result: {
        scalars: finalResult.scalars,
        ...(deps.models
          ? {
              models:
                [...trace].reverse().find((r) => r.status === "ok")?.models ?? deps.models,
            }
          : {}),
        // Self-describing: demo / virtual-resource records are modelled numbers, not measurements.
        simulated:
          finalResult.simulated || finalStrategy.resources.some((r) => r.available && r.simulated),
      },
      efficiency: finalE,
    };
    await deps.kb.add(record);
    stored = id;
  }

  const nominalComplexity = engine.estimator.estimate(model.features);
  const strategySwitches = trace.filter((r, i) => i > 0 && r.changes.length > 0).length;
  const status: AdaptiveRun["status"] = cancelled
    ? "cancelled"
    : converged
      ? "converged"
      : // No strategy left, or not a single iteration produced a result (e.g. every strategy was
        // over the work budget): nothing to report as an outcome.
        noStrategy || !finalResult
        ? "failed"
        : "max-iterations";
  const last = [...trace].reverse().find((r) => r.status === "ok");
  const cpuUtil = last
    ? Object.entries(last.utilization)
        .filter(([id]) => id.endsWith("cpu"))
        .map(([, v]) => v)
    : [];
  const gpuUtil = last ? last.utilization["browser-gpu"] : undefined;
  const memoryLimit =
    finalStrategy && finalE
      ? new SystemMonitorImpl(resources).memoryLimitMB({
          assignments: finalStrategy.resources.map((r) => ({
            subtaskId: r.id,
            resourceId: r.id,
            order: 0,
          })),
          mode: "dynamic",
        })
      : Number.POSITIVE_INFINITY;
  return {
    problem: spec.problem,
    status,
    iterations: trace.length,
    maxIterations,
    epsilon: spec.tolerance,
    trace,
    events,
    strategySwitches,
    summary: {
      task: {
        problem: spec.problem,
        dimension: model.features.dimension ?? model.domain.dimension,
        meshNodes: nodesFor(model, href),
        nonlinearity: model.features.nu,
        coupling: model.features.coupling ?? 0,
        heterogeneity: model.features.H,
        complexity: nominalComplexity,
        tier: engine.estimator.tier(nominalComplexity),
      },
      strategy:
        finalStrategy && finalSubtasks > 0 && last
          ? {
              method: finalStrategy.method,
              h: last.h,
              tau: finalStrategy.params.tau ?? null,
              epsilon: spec.tolerance,
              level: finalStrategy.level,
              subtasks: finalSubtasks,
              resources: last.resources,
              threads: last.threads,
              schedulerMode: last.schedulerMode,
            }
          : null,
      results: last
        ? {
            error: last.error,
            timeMs: last.timeMs,
            timing: last.execution?.timing ?? null,
            converged: last.criteria.error,
            cpuPercent: cpuUtil.length ? round((100 * sum(cpuUtil)) / cpuUtil.length, 1) : null,
            gpuPercent: gpuUtil === undefined ? null : round(100 * gpuUtil, 1),
            memoryPercent: Number.isFinite(memoryLimit)
              ? round((100 * last.memoryMB) / memoryLimit, 3)
              : null,
            status,
          }
        : null,
    },
    kb: { neighbours: neighbours.length, stored },
    simulated:
      (finalResult?.simulated ?? true) ||
      (finalStrategy?.resources.some((r) => r.available && r.simulated) ?? false),
    solver: deps.solvers.list().every((s) => (s as { synthetic?: boolean }).synthetic)
      ? "synthetic"
      : "registered",
  };
}

function failureRow(
  t: number,
  report: DecisionReport,
  strategy: Strategy,
  decomposition: Decomposition,
  mode: SchedMode,
  prev: IterationRow | undefined,
  message: string,
  models?: Record<string, string>,
): IterationRow {
  const row: IterationRow = {
    iteration: t,
    status: "solver-error",
    complexity: report.complexity,
    tier: report.tier,
    method: strategy.method,
    source: strategy.source,
    ...(models ? { models } : {}),
    methodMix: {},
    h: strategy.params.h ?? 0,
    level: strategy.level,
    subtasks: decomposition.subtaskCount,
    meshNodes: decomposition.meshNodes,
    resources: resourceUse(strategy),
    threads: sum(resourceUse(strategy).map((u) => u.units)),
    schedulerMode: mode,
    error: null,
    timeMs: null,
    utilization: {},
    utilizationMean: 0,
    memoryMB: 0,
    criteria: { error: false, time: false, memory: false },
    criteriaMet: false,
    correction: t === 0 ? "initial" : "S'",
    changes: [],
    forecast: { error: 0, timeMs: 0 },
    ratio: { error: 1, time: 1 },
    candidates: { admissible: report.counts.admissible, total: report.counts.total },
    message,
  };
  row.changes = describeChange(prev, row);
  return row;
}

export { strategyKey };
