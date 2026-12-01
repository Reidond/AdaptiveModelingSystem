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
import type { EfficiencyVector, KnowledgeRecord, ModelResult } from "../control.ts";
import type { MethodId } from "../domain.ts";
import type { InMemoryKnowledgeBase } from "../kb/memory.ts";
import type { MLPredictor, ResultAggregator, RLController } from "../modules.ts";
import type { ObjectiveWeights, ProblemSpec } from "../problems.ts";
import { expandUnits, type SchedMode } from "../scheduler/listsched.ts";
import { HeuristicScheduler, planFromResult, summarizeSchedule } from "../scheduler/scheduler.ts";
import type { DecompositionLevel, Resource, Strategy, StrategyTier, Subtask } from "../strategy.ts";
import { axisNodesFor, buildProblemModel, hReference, nodesFor } from "./analyzer.ts";
import { defaultResources } from "./config.ts";
import { DecisionEngineImpl, type DecisionReport, strategyKey } from "./decision.ts";
import type { Decomposition } from "./decomposition.ts";
import { SystemMonitorImpl } from "./monitor.ts";
import { at, round, sum } from "./prng.ts";
import type { SolverRegistry, SubtaskSolveContext } from "./solver-registry.ts";

export interface AdaptiveDeps {
  solvers: SolverRegistry;
  resources?: readonly Resource[];
  kb?: InMemoryKnowledgeBase;
  ml?: MLPredictor;
  rl?: RLController;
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
  forecast: { error: number; timeMs: number };
  /** observed / forecast (what the FeedbackProcessor calibrates). */
  ratio: { error: number; time: number };
  /** Admissible / total candidates of the decision. */
  candidates: { admissible: number; total: number };
  message?: string;
}

export interface RunEvent {
  iteration: number;
  kind: "solver-error" | "retry" | "method-blocked" | "scheduler-correction" | "no-strategy";
  message: string;
}

export interface AdaptiveRun {
  problem: ProblemSpec["problem"];
  status: "converged" | "max-iterations" | "failed";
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
  /** True: solvers are synthetic and the time is simulated. */
  simulated: true;
  solver: "synthetic" | "registered";
}

/** Result Aggregator: area-weighted L2 of the subdomain errors, summed work. */
export class SimpleResultAggregator implements ResultAggregator {
  aggregate(spec: ProblemSpec, partials: readonly ModelResult[]): ModelResult {
    if (partials.length === 0) throw new Error("no partial results to aggregate");
    const areas = partials.map((p) => p.scalars.area ?? 1);
    const total = sum(areas) || 1;
    const err2 = sum(partials.map((p, i) => (areas[i] ?? 1) * (p.scalars.error ?? 0) ** 2)) / total;
    const counts = new Map<MethodId, number>();
    for (const p of partials) counts.set(p.method, (counts.get(p.method) ?? 0) + 1);
    const method =
      [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? at(partials, 0).method;
    return {
      problem: spec.problem,
      method,
      scalars: {
        error: Math.sqrt(err2),
        maxSubdomainError: Math.max(...partials.map((p) => p.scalars.error ?? 0)),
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
  actual: Record<string, number>;
  failedMethod?: MethodId;
  message?: string;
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
  for (const node of decomposition.graph.nodes) {
    if (!node.subdomain) {
      actual[node.id] = node.cost;
      continue;
    }
    const solver = deps.solvers.get(node.method, spec.problem);
    if (!solver) {
      const message = `no solver registered for ${node.method} on ${spec.problem}`;
      events.push({ iteration, kind: "solver-error", message });
      return { ok: false, results, actual, failedMethod: node.method, message };
    }
    let done = false;
    for (let attempt = 0; attempt <= maxRetries && !done; attempt++) {
      const params = {
        ...node.params,
        ...(node.params.tau === undefined ? {} : { tau: node.params.tau / 2 ** attempt }),
      };
      const ctx: SubtaskSolveContext = { subtask: node as Subtask, iteration, attempt };
      try {
        const result = await solver.solve(spec, params, ctx);
        results.set(node.id, result);
        actual[node.id] = result.wallTimeMs;
        done = true;
      } catch (e) {
        const message = `${node.id} (${node.method}) attempt ${attempt}: ${(e as Error).message}`;
        events.push({ iteration, kind: "solver-error", message });
        if (attempt < maxRetries)
          events.push({
            iteration,
            kind: "retry",
            message: `retrying ${node.id} with τ/${2 ** (attempt + 1)}`,
          });
        else return { ok: false, results, actual, failedMethod: node.method, message };
      }
    }
  }
  return { ok: true, results, actual };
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
  let meshStep = href * pilot;

  const events: RunEvent[] = [];
  const trace: IterationRow[] = [];
  const blocked = new Set<MethodId>();
  const failed = new Set<string>();
  const neighbours = deps.kb ? deps.kb.query(model.features, 3, { problem: spec.problem }) : [];
  let prevStrategy: Strategy | undefined;
  let prevEfficiency: EfficiencyVector | undefined;
  let finalE: EfficiencyVector | undefined;
  let finalStrategy: Strategy | undefined;
  let finalDecomp: Decomposition | undefined;
  let finalResult: ModelResult | undefined;
  let converged = false;
  let noStrategy = false;

  for (let t = 0; t < maxIterations; t++) {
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

    const exec = await executeSubtasks(spec, decomposition, deps, t, events);
    if (!exec.ok) {
      if (exec.failedMethod) {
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
      );
      trace.push(row);
      deps.onIteration?.(row);
      meshStep = meshOfStrategy;
      prevStrategy = strategy;
      if (chosen) failed.add(chosen.id);
      continue;
    }

    // Execute on the assigned resources (durations are the solvers' own times).
    const scheduler = new HeuristicScheduler({ mode });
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
      const better = new HeuristicScheduler({ mode: "dynamic-ml" });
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
      forecast: { error: forecast.error, timeMs: forecast.timeMs },
      ratio: { error: fb.errorRatio, time: fb.timeRatio },
      candidates: { admissible: report.counts.admissible, total: report.counts.total },
      ...(report.relaxed ? { message: "no candidate met every goal (relaxed choice)" } : {}),
    };
    const lastOk = [...trace].reverse().find((r) => r.status === "ok");
    row.changes = describeChange(lastOk ?? trace.at(-1), row);
    trace.push(row);
    deps.onIteration?.(row);

    finalE = efficiency;
    finalStrategy = strategy;
    finalDecomp = decomposition;
    finalResult = result;
    prevStrategy = strategy;
    prevEfficiency = efficiency;
    if (efficiency.admissible) {
      converged = true;
      break;
    }
    if (chosen) failed.add(chosen.id);
    meshStep = meshOfStrategy;
  }

  // Knowledge base: store the outcome (X, S, Z, E).
  let stored: string | null = null;
  if (deps.kb && finalStrategy && finalE && finalResult) {
    const id = `kb-${spec.problem}-${deps.kb.size() + 1}`;
    const record: KnowledgeRecord = {
      id,
      problem: spec.problem,
      createdAt: Math.max(0, Math.floor(deps.now?.() ?? 0)),
      features: model.features,
      complexity: engine.estimator.estimate(model.features),
      strategy: finalStrategy,
      result: { scalars: finalResult.scalars },
      efficiency: finalE,
    };
    await deps.kb.add(record);
    stored = id;
  }

  const nominalComplexity = engine.estimator.estimate(model.features);
  const strategySwitches = trace.filter((r, i) => i > 0 && r.changes.length > 0).length;
  const status: AdaptiveRun["status"] = converged
    ? "converged"
    : noStrategy && trace.length === 0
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
        finalStrategy && finalDecomp && last
          ? {
              method: finalStrategy.method,
              h: last.h,
              tau: finalStrategy.params.tau ?? null,
              epsilon: spec.tolerance,
              level: finalStrategy.level,
              subtasks: finalDecomp.subtaskCount,
              resources: last.resources,
              threads: last.threads,
              schedulerMode: last.schedulerMode,
            }
          : null,
      results: last
        ? {
            error: last.error,
            timeMs: last.timeMs,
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
    simulated: true,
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
): IterationRow {
  const row: IterationRow = {
    iteration: t,
    status: "solver-error",
    complexity: report.complexity,
    tier: report.tier,
    method: strategy.method,
    source: strategy.source,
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
