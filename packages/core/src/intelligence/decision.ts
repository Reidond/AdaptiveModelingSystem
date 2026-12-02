/**
 * Decision Engine (SPEC §3.5, thesis 3.12–3.20). Stages, each a named component:
 *
 *   StateProcessor      spec → state z = (X, C(X), …)
 *   StrategyGenerator   candidates S = {m, Θ, L, R} (+ KB neighbours, + RL proposal)
 *   ConstraintChecker   admissibility χ(S, z): hard limits (executable, tier policy, resources,
 *                       memory, availability) and soft goals (accuracy ε, time budget)
 *   StrategyEvaluator   Q(S, z) = Σⱼ wⱼ(z)·qⱼ(S, z) with state-dependent weights
 *   DecisionSelector    S* = argmax Q over admissible (RL proposal first if it passes χ)
 *   CommandGenerator    U = Γ(S*, R): decomposition + execution plan
 *   FeedbackProcessor   observed E → calibration of the predictor (E → S′ / U′)
 *
 * The report returned by `decideWithReport` contains *every* candidate with its criteria, score
 * and rejection reasons (explainability). Tier policy (table 2.1): base → L₃, one unit, classic
 * method; adaptive → L₄ on the edge CPU; intelligent → L₅ on ≥ 2 resources.
 */
import { executableMethods, getMethod, methodCatalog } from "../catalog.ts";
import type {
  ControlDecision,
  ControlState,
  EfficiencyVector,
  ExecutionForecast,
} from "../control.ts";
import type { MethodId, TaskFeatures } from "../domain.ts";
import type { Neighbour } from "../kb/memory.ts";
import type { DecisionEngine, MLPredictor, RLController } from "../modules.ts";
import type { ObjectiveWeights, ProblemId, ProblemSpec } from "../problems.ts";
import type { SchedMode } from "../scheduler/listsched.ts";
import { HeuristicScheduler, type SchedulerOptions } from "../scheduler/scheduler.ts";
import type {
  DecompositionLevel,
  Resource,
  Strategy,
  StrategyTier,
  TaskGraph,
} from "../strategy.ts";
import {
  type AnalysisResult,
  axisNodesFor,
  featuresAtStep,
  hReference,
  nodesFor,
  ProblemAnalyzerImpl,
  type ProblemModel,
} from "./analyzer.ts";
import { ComplexityEstimatorImpl } from "./complexity.ts";
import { defaultResources } from "./config.ts";
import { type Decomposition, decompose, plannedSplit } from "./decomposition.ts";
import {
  isFiniteElementMethod,
  METHOD_PROFILES,
  type MethodScore,
  methodWeightsFromObjectives,
  scoreMethods,
} from "./methods.ts";
import {
  CalibratedPredictor,
  HeuristicMLPredictor,
  ScaleAnchoredPredictor,
  strategyUnits,
} from "./predictor.ts";
import { clamp, round } from "./prng.ts";
import type { SolverRegistry } from "./solver-registry.ts";

// ───────────────────────────── types ─────────────────────────────

export type RejectionCode =
  | "not-executable"
  | "not-applicable"
  | "blocked"
  | "already-failed"
  | "tier-policy"
  | "unavailable"
  | "simulated"
  | "resources"
  | "memory"
  | "no-improvement"
  | "accuracy"
  | "time";

export interface Rejection {
  code: RejectionCode;
  message: string;
  /** Hard rejections can never be relaxed; soft ones (accuracy, time) can when nothing passes. */
  hard: boolean;
}

export interface Criteria {
  accuracy: number;
  time: number;
  resources: number;
  method: number;
  prior: number;
}

export interface CandidateEvaluation {
  id: string;
  source: Strategy["source"];
  strategy: Strategy;
  forecast: ExecutionForecast;
  /** Parallel units needed to meet the time budget even with perfect scaling (Θ.r). */
  requiredUnits: number;
  /** Parallel units the strategy can actually use: min(units, concurrent subtasks). */
  effectiveUnits: number;
  subtasks: number;
  meshNodes: number;
  criteria: Criteria;
  /** Q(S, z). */
  Q: number;
  /** χ = 1: no rejection at all. */
  admissible: boolean;
  /** No hard rejection (relaxable pool). */
  hardAdmissible: boolean;
  rejections: Rejection[];
  selected: boolean;
}

export interface CriteriaWeights {
  accuracy: number;
  time: number;
  resources: number;
  method: number;
  prior: number;
}

export interface DecisionReport {
  tier: StrategyTier;
  complexity: number;
  state: ControlState;
  objectives: ObjectiveWeights;
  weights: CriteriaWeights;
  candidates: CandidateEvaluation[];
  counts: { total: number; admissible: number; hardAdmissible: number; rejected: number };
  selectedId: string | null;
  /** True when no candidate satisfied the soft goals and the least-violating one was chosen. */
  relaxed: boolean;
  methodScores: MethodScore[];
  rl: { available: boolean; proposed: boolean; accepted: boolean };
  neighbours: {
    id: string;
    distance: number;
    method: MethodId;
    level: DecompositionLevel;
    admissible: boolean;
  }[];
  /** `null` when no executable strategy exists at all. */
  decision: ControlDecision | null;
  decomposition?: Decomposition;
}

export interface DecisionContext {
  neighbours?: readonly Neighbour[];
  blockedMethods?: readonly MethodId[];
  /** Candidate ids that already failed in this run (never proposed again). */
  failedStrategies?: ReadonlySet<string>;
  weights?: Partial<ObjectiveWeights>;
  /** Scheduler mode override (default by tier). */
  schedulerMode?: SchedMode;
  /** True for U_{t+1} = U_t + ΔU. */
  correction?: boolean;
  /**
   * Efficiency of the previous iteration: a correction must promise an improvement in the
   * criterion that failed (error first, then time), otherwise χ rejects it ("no-improvement").
   */
  previousEfficiency?: EfficiencyVector;
}

export class NoStrategyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoStrategyError";
  }
}

export interface DecisionEngineDeps {
  estimator?: ComplexityEstimatorImpl;
  /** Pluggable ML predictor; the heuristic fallback is used when absent (SPEC §5.4). */
  predictor?: MLPredictor;
  /** Pluggable RL controller; absent → candidates come from the heuristic generator only. */
  rl?: RLController;
  resources?: readonly Resource[];
  solvers?: SolverRegistry;
  /** Allow simulated resources (virtual cluster) in real strategies. */
  allowSimulated?: boolean;
  scheduler?: SchedulerOptions;
}

/** Strategy identity used for "already failed" bookkeeping. */
export function strategyKey(s: Strategy, meshStep: number): string {
  const res = s.resources.map((r) => `${r.id}:${r.capacity}`).join("+");
  return `${s.method}|h=${meshStep.toPrecision(5)}|${s.level}|${res}`;
}

// ───────────────────────────── StateProcessor ─────────────────────────────

export interface ProcessedState {
  state: ControlState;
  analysis: AnalysisResult;
  tier: StrategyTier;
  /** Mean local complexity indicator ℓ̄ of the whole domain. */
  localMean: number;
}

const TIER_LEVEL: Record<StrategyTier, DecompositionLevel> = {
  base: "L3",
  adaptive: "L4",
  intelligent: "L5",
};

/** Mean local complexity indicator ℓ̄ of the domain (sampled). */
export function meanLocal(model: ProblemModel): number {
  const d = model.domain.dimension;
  const m = d === 1 ? 64 : 12;
  let total = 0;
  let n = 0;
  const idx = new Array<number>(d).fill(0);
  const visit = (axis: number): void => {
    if (axis === d) {
      total += model.field(idx.map((i) => (i + 0.5) / m));
      n++;
      return;
    }
    for (let i = 0; i < m; i++) {
      idx[axis] = i;
      visit(axis + 1);
    }
  };
  visit(0);
  return total / n;
}

export class StateProcessor {
  constructor(
    private readonly analyzer: ProblemAnalyzerImpl,
    private readonly estimator: ComplexityEstimatorImpl,
    private readonly resources: readonly Resource[],
  ) {}

  /** z_t = (X, C(X), Y, E, L, **C**, R). `meshStep` is the base step whose N enters X. */
  process(
    spec: ProblemSpec,
    opts: {
      t?: number;
      meshStep?: number;
      strategy?: Strategy;
      efficiency?: EfficiencyVector;
      forecast?: ExecutionForecast;
    } = {},
  ): ProcessedState {
    const analysis = this.analyzer.analyze(spec);
    const model = analysis.model;
    const features: TaskFeatures = opts.meshStep
      ? featuresAtStep(model, opts.meshStep)
      : { ...model.features };
    const complexity = this.estimator.estimate(features);
    const tier = this.estimator.tier(complexity);
    const state: ControlState = {
      t: opts.t ?? 0,
      features,
      complexity,
      level: opts.strategy?.level ?? TIER_LEVEL[tier],
      resources: this.resources.map((r) => ({ ...r })),
      ...(opts.strategy ? { strategy: opts.strategy } : {}),
      ...(opts.efficiency ? { efficiency: opts.efficiency } : {}),
      ...(opts.forecast ? { forecast: opts.forecast } : {}),
    };
    return { state, analysis, tier, localMean: meanLocal(model) };
  }
}

// ───────────────────────────── StrategyGenerator ─────────────────────────────

const H_MULTIPLIERS = [0.25, 0.5, 1, 2, 4, 8] as const;
const LEVELS: readonly DecompositionLevel[] = ["L3", "L4", "L5"];

interface ResourceSet {
  key: string;
  /** (kind-based) selection of inventory entries with an optional capacity cap. */
  parts: { id: string; cap?: number }[];
}

const RESOURCE_SETS: readonly ResourceSet[] = [
  { key: "edge-1", parts: [{ id: "edge-cpu", cap: 1 }] },
  { key: "edge", parts: [{ id: "edge-cpu" }] },
  { key: "edge+browser", parts: [{ id: "edge-cpu" }, { id: "browser-cpu" }] },
  {
    key: "edge+browser+gpu",
    parts: [{ id: "edge-cpu" }, { id: "browser-cpu" }, { id: "browser-gpu" }],
  },
  {
    key: "edge+browser+cluster",
    parts: [{ id: "edge-cpu" }, { id: "browser-cpu" }, { id: "virtual-cluster" }],
  },
];

export interface Candidate {
  id: string;
  strategy: Strategy;
  meshStep: number;
  setKey: string;
}

/**
 * The inventory's primary CPU: the edge CPU, or — when an execution platform offers only the
 * browser pool (`edge-cpu` unavailable) — the browser CPU. The tier policy ("classic / local
 * decomposition on the edge CPU") then applies to it.
 */
export function primaryCpuId(inventory: readonly Resource[]): string {
  const edge = inventory.find((r) => r.id === "edge-cpu" && r.available);
  if (edge) return edge.id;
  return inventory.find((r) => r.id === "browser-cpu" && r.available)?.id ?? "edge-cpu";
}

/** True when at most one kind of real (non-simulated) resource is available. */
export function singleKindInventory(inventory: readonly Resource[]): boolean {
  return inventory.filter((r) => r.available && !r.simulated).length <= 1;
}

export class StrategyGenerator {
  private readonly primary: string;
  constructor(private readonly inventory: readonly Resource[]) {
    this.primary = primaryCpuId(inventory);
  }

  private resourcesFor(set: ResourceSet): Resource[] | null {
    const out: Resource[] = [];
    for (const part of set.parts) {
      const id = part.id === "edge-cpu" ? this.primary : part.id;
      if (out.some((o) => o.id === id)) continue;
      const r = this.inventory.find((x) => x.id === id);
      if (!r) return null;
      out.push({ ...r, capacity: part.cap ? Math.min(part.cap, r.capacity) : r.capacity });
    }
    return out;
  }

  generate(
    model: ProblemModel,
    spec: ProblemSpec,
    ctx: { isExecutable: (m: MethodId, p: ProblemId) => boolean },
  ): Candidate[] {
    const out: Candidate[] = [];
    const href = hReference(model);
    const make = (
      method: MethodId,
      mult: number,
      level: DecompositionLevel,
      set: ResourceSet,
      source: Strategy["source"] = "heuristic",
    ): void => {
      const resources = this.resourcesFor(set);
      if (!resources) return;
      const h = href * mult;
      const tau = model.tau(h);
      const strategy: Strategy = {
        method,
        params: {
          h,
          ...(tau === undefined ? {} : { tau }),
          epsilon: spec.tolerance,
          r: 1,
          ...(model.hBounds.min === undefined ? {} : { hMin: model.hBounds.min }),
          ...(model.hBounds.max === undefined ? {} : { hMax: model.hBounds.max }),
        },
        level,
        resources,
        source,
      };
      out.push({
        id: `${method}/h×${mult}/${level}/${set.key}`,
        strategy,
        meshStep: h,
        setKey: set.key,
      });
    };
    const edge = RESOURCE_SETS[1];
    for (const entry of methodCatalog) {
      const runnable =
        entry.executable &&
        ctx.isExecutable(entry.id, spec.problem) &&
        entry.problems.includes(spec.problem);
      if (!runnable) {
        // One reference candidate so the report explains why the method is not available.
        if (edge) make(entry.id, 1, "L3", edge);
        continue;
      }
      for (const mult of H_MULTIPLIERS) {
        const perAxis = axisNodesFor(model, href * mult);
        if (Math.min(...perAxis) < 8) continue;
        if (nodesFor(model, href * mult) > 5_000_000) continue;
        // never propose a mesh that cannot resolve the solution (it would "converge" on aliasing)
        if (model.hResolve !== undefined && href * mult > model.hResolve * (1 + 1e-9)) continue;
        for (const level of LEVELS)
          for (const set of RESOURCE_SETS) make(entry.id, mult, level, set);
      }
    }
    return out;
  }
}

// ───────────────────────────── ConstraintChecker ─────────────────────────────

interface CheckInput {
  candidate: Candidate;
  forecast: ExecutionForecast;
  requiredUnits: number;
  effectiveUnits: number;
  tier: StrategyTier;
  spec: ProblemSpec;
  isExecutable: (m: MethodId, p: ProblemId) => boolean;
  blocked: readonly MethodId[];
  failed: ReadonlySet<string>;
  allowSimulated: boolean;
  previous?: EfficiencyVector;
  /** The inventory's primary CPU id and whether it offers a single kind of real resource. */
  primary?: string;
  singleKind?: boolean;
}

export class ConstraintChecker {
  /** χ(S, z) with reasons. An empty list means admissible. */
  check(input: CheckInput): Rejection[] {
    const { candidate, forecast, tier, spec } = input;
    const s = candidate.strategy;
    const out: Rejection[] = [];
    const entry = getMethod(s.method);
    if (!entry.executable) {
      out.push({
        code: "not-executable",
        message: `${s.method} is a catalog reference method without a solver in this system`,
        hard: true,
      });
    } else if (!input.isExecutable(s.method, spec.problem)) {
      out.push({
        code: "not-executable",
        message: `no solver registered for ${s.method} on ${spec.problem}`,
        hard: true,
      });
    } else if (!entry.problems.includes(spec.problem)) {
      out.push({
        code: "not-applicable",
        message: `${s.method} is not applicable to ${spec.problem}`,
        hard: true,
      });
    }
    if (input.blocked.includes(s.method)) {
      out.push({
        code: "blocked",
        message: `${s.method} failed earlier in this run and is blocked`,
        hard: true,
      });
    }
    if (input.failed.has(candidate.id)) {
      out.push({
        code: "already-failed",
        message: "this exact strategy already failed E ∈ E_dop",
        hard: true,
      });
    }
    // Tier policy (table 2.1)
    const units = s.resources.filter((r) => r.available).reduce((n, r) => n + r.capacity, 0);
    const kinds = new Set(s.resources.map((r) => r.id));
    if (tier === "base") {
      if (METHOD_PROFILES[s.method].adaptivity > 0)
        out.push({
          code: "tier-policy",
          message: "base tier (C < C₁): no adaptive methods / local adaptation",
          hard: true,
        });
      if (s.level !== "L3")
        out.push({
          code: "tier-policy",
          message: `base tier uses level L3, not ${s.level}`,
          hard: true,
        });
      if (units > 1)
        out.push({
          code: "tier-policy",
          message: "base tier executes sequentially (one unit)",
          hard: true,
        });
    } else if (tier === "adaptive") {
      if (s.level !== "L4")
        out.push({
          code: "tier-policy",
          message: `adaptive tier (C₁ ≤ C < C₂) uses level L4, not ${s.level}`,
          hard: true,
        });
      if (kinds.size > 1 || !kinds.has(input.primary ?? "edge-cpu"))
        out.push({
          code: "tier-policy",
          message: "adaptive tier runs local decomposition on the edge CPU",
          hard: true,
        });
    } else {
      if (s.level !== "L5")
        out.push({
          code: "tier-policy",
          message: `intelligent tier (C ≥ C₂) uses full decomposition L5, not ${s.level}`,
          hard: true,
        });
      // On a platform with a single resource kind (edge fan-out, browser pool) its parallel units
      // are the resources subtasks are distributed over.
      if (kinds.size < 2 && !(input.singleKind && units >= 2))
        out.push({
          code: "tier-policy",
          message: "intelligent tier distributes subtasks over ≥ 2 resources",
          hard: true,
        });
    }
    // Resources
    for (const r of s.resources) {
      if (!r.available) {
        out.push({
          code: "unavailable",
          message: `resource ${r.id} is not available in this environment (never faked)`,
          hard: true,
        });
      } else if (r.simulated && !input.allowSimulated) {
        out.push({
          code: "simulated",
          message: `${r.id} is simulated; not allowed for a real run`,
          hard: true,
        });
      }
    }
    if (input.requiredUnits > input.effectiveUnits) {
      out.push({
        code: "resources",
        message: `needs ≥ ${input.requiredUnits} parallel units to fit the time budget even with perfect scaling; strategy provides ${round(input.effectiveUnits, 2)}`,
        hard: true,
      });
    }
    const memLimit =
      s.level === "L3"
        ? Math.min(
            ...s.resources
              .filter((r) => r.available)
              .map((r) => r.memoryMB ?? Number.POSITIVE_INFINITY),
          )
        : s.resources
            .filter((r) => r.available)
            .reduce((n, r) => n + (r.memoryMB ?? Number.POSITIVE_INFINITY) * r.capacity, 0);
    if (forecast.memoryMB > memLimit) {
      out.push({
        code: "memory",
        message: `forecast memory ${round(forecast.memoryMB, 2)} MB exceeds the available ${round(memLimit, 2)} MB`,
        hard: true,
      });
    }
    // A correction must move in the right direction.
    const prev = input.previous;
    if (prev && !prev.admissible) {
      if (!prev.criteria.error && forecast.error >= 0.9 * prev.error) {
        out.push({
          code: "no-improvement",
          message: `forecast error ${forecast.error.toExponential(2)} does not improve on the observed ${prev.error.toExponential(2)}`,
          hard: false,
        });
      } else if (
        prev.criteria.error &&
        !prev.criteria.time &&
        forecast.timeMs >= 0.9 * prev.timeMs
      ) {
        out.push({
          code: "no-improvement",
          message: `forecast time ${round(forecast.timeMs, 1)} ms does not improve on the observed ${round(prev.timeMs, 1)} ms`,
          hard: false,
        });
      }
    }
    // Soft goals
    if (forecast.error > spec.tolerance) {
      out.push({
        code: "accuracy",
        message: `forecast error ${forecast.error.toExponential(2)} exceeds ε = ${spec.tolerance}`,
        hard: false,
      });
    }
    if (forecast.timeMs > spec.timeBudgetMs) {
      out.push({
        code: "time",
        message: `forecast time ${round(forecast.timeMs, 1)} ms exceeds the budget ${spec.timeBudgetMs} ms`,
        hard: false,
      });
    }
    return out;
  }
}

// ───────────────────────────── StrategyEvaluator ─────────────────────────────

export class StrategyEvaluator {
  /** State-dependent criteria weights wⱼ(z), normalized to Σ = 1. */
  weights(spec: ProblemSpec, objectives: ObjectiveWeights, hasPrior: boolean): CriteriaWeights {
    const accBoost = clamp(1 + 0.5 * Math.log10(1e-3 / spec.tolerance), 0.5, 3);
    const timeBoost = clamp(1 + 0.5 * Math.log10(60_000 / spec.timeBudgetMs), 0.5, 3);
    const raw = {
      accuracy: objectives.alpha * accBoost,
      time: objectives.beta * timeBoost,
      resources: objectives.gamma,
      method: 0.15,
      prior: hasPrior ? 0.1 : 0,
    };
    const total = raw.accuracy + raw.time + raw.resources + raw.method + raw.prior || 1;
    return {
      accuracy: raw.accuracy / total,
      time: raw.time / total,
      resources: raw.resources / total,
      method: raw.method / total,
      prior: raw.prior / total,
    };
  }

  criteria(input: {
    forecast: ExecutionForecast;
    spec: ProblemSpec;
    units: number;
    inventoryUnits: number;
    methodFit: number;
    prior: number;
  }): Criteria {
    const { forecast, spec } = input;
    return {
      accuracy: 1 / (1 + (forecast.error / (0.5 * spec.tolerance)) ** 2),
      time: clamp(1 - forecast.timeMs / (0.2 * spec.timeBudgetMs)),
      resources: clamp(1 - input.units / Math.max(1, input.inventoryUnits)),
      method: input.methodFit,
      prior: input.prior,
    };
  }

  Q(c: Criteria, w: CriteriaWeights): number {
    return (
      w.accuracy * c.accuracy +
      w.time * c.time +
      w.resources * c.resources +
      w.method * c.method +
      w.prior * c.prior
    );
  }
}

// ───────────────────────────── FeedbackProcessor ─────────────────────────────

export interface FeedbackResult {
  errorRatio: number;
  timeRatio: number;
}

export class FeedbackProcessor {
  constructor(private readonly predictor: CalibratedPredictor) {}

  /** Compare observed E with the forecast Y and calibrate the predictor for the method. */
  process(
    strategy: Strategy,
    forecast: ExecutionForecast,
    observed: EfficiencyVector,
  ): FeedbackResult {
    const errorRatio = forecast.error > 0 ? observed.error / forecast.error : 1;
    const timeRatio =
      forecast.timeMs > 0 && observed.timeMs > 0 ? observed.timeMs / forecast.timeMs : 1;
    this.predictor.update(strategy.method, { error: errorRatio, time: timeRatio });
    return { errorRatio, timeRatio };
  }
}

// ───────────────────────────── DecisionEngine ─────────────────────────────

function at0<T>(xs: readonly T[]): T {
  const x = xs[0];
  if (x === undefined) throw new Error("empty resource inventory");
  return x;
}

const TIER_SCHEDULER_MODE: Record<StrategyTier, SchedMode> = {
  base: "static",
  adaptive: "dynamic",
  intelligent: "dynamic-ml",
};

/** DecisionEngine implementation with all named components. */
export class DecisionEngineImpl implements DecisionEngine {
  readonly estimator: ComplexityEstimatorImpl;
  readonly predictor: CalibratedPredictor;
  readonly resources: readonly Resource[];
  readonly stateProcessor: StateProcessor;
  readonly generator: StrategyGenerator;
  readonly checker = new ConstraintChecker();
  readonly evaluator = new StrategyEvaluator();
  readonly feedback: FeedbackProcessor;
  private readonly analyzer: ProblemAnalyzerImpl;
  private readonly rl?: RLController;
  private lastSpec?: ProblemSpec;
  /** Candidates chosen by `decide` that `correct` must not propose again. */
  private readonly failedKeys = new Set<string>();
  private readonly solvers?: SolverRegistry;
  private readonly allowSimulated: boolean;
  private readonly schedulerOptions: SchedulerOptions;

  constructor(deps: DecisionEngineDeps = {}) {
    this.estimator = deps.estimator ?? new ComplexityEstimatorImpl();
    this.predictor = new CalibratedPredictor(
      new ScaleAnchoredPredictor(deps.predictor ?? new HeuristicMLPredictor()),
    );
    this.resources = deps.resources ?? defaultResources();
    this.analyzer = new ProblemAnalyzerImpl(this.resources);
    this.stateProcessor = new StateProcessor(this.analyzer, this.estimator, this.resources);
    this.generator = new StrategyGenerator(this.resources);
    this.feedback = new FeedbackProcessor(this.predictor);
    this.rl = deps.rl;
    this.solvers = deps.solvers;
    this.allowSimulated = deps.allowSimulated ?? false;
    this.schedulerOptions = deps.scheduler ?? {};
  }

  private isExecutable(): (m: MethodId, p: ProblemId) => boolean {
    return this.solvers
      ? this.solvers.executable()
      : (m, p) => executableMethods().some((e) => e.id === m && e.problems.includes(p));
  }

  /** DecisionEngine interface: D(z, spec) → U. */
  decide(state: ControlState, spec: ProblemSpec): ControlDecision {
    this.lastSpec = spec; // `correct()` targets the spec of the latest decision
    const report = this.decideFromState(state, spec, {});
    if (!report.decision)
      throw new NoStrategyError("no executable strategy exists for this problem");
    return report.decision;
  }

  /**
   * DecisionEngine interface: U_{t+1} = U_t + ΔU. The correction is made for the spec of the
   * latest `decide` / `decideWithReport` call; it must promise an improvement over `state.efficiency`.
   */
  correct(previous: ControlDecision, state: ControlState): ControlDecision {
    if (!this.lastSpec)
      throw new NoStrategyError("correct() needs a prior decide() call to know the spec");
    const report = this.decideFromState({ ...state, strategy: previous.strategy }, this.lastSpec, {
      correction: true,
      previousEfficiency: state.efficiency,
      failedStrategies: new Set(this.failedKeys),
    });
    if (!report.decision)
      throw new NoStrategyError("no executable strategy exists for this problem");
    return report.decision;
  }

  /**
   * Resolve a recorded strategy's resources against the current inventory: unknown or unavailable
   * entries are dropped, the rest take the current resource's properties with capacity clamped to
   * what exists now.
   */
  private reconcileResources(recorded: readonly Resource[]): Resource[] {
    const out: Resource[] = [];
    for (const r of recorded) {
      const current = this.resources.find((x) => x.id === r.id);
      if (!current?.available) continue;
      out.push({ ...current, capacity: Math.min(r.capacity, current.capacity) });
    }
    return out;
  }

  /** Full pipeline from a spec: state → candidates → χ → Q → S* → U. */
  decideWithReport(
    spec: ProblemSpec,
    ctx: DecisionContext & {
      meshStep?: number;
      t?: number;
      strategy?: Strategy;
      efficiency?: EfficiencyVector;
    } = {},
  ): DecisionReport {
    this.lastSpec = spec;
    const processed = this.stateProcessor.process(spec, {
      t: ctx.t,
      meshStep: ctx.meshStep,
      strategy: ctx.strategy,
      efficiency: ctx.efficiency,
    });
    return this.run(processed, spec, ctx);
  }

  private decideFromState(
    state: ControlState,
    spec: ProblemSpec,
    ctx: DecisionContext,
  ): DecisionReport {
    const analysis = this.analyzer.analyze(spec);
    const tier = this.estimator.tier(state.complexity);
    return this.run({ state, analysis, tier, localMean: meanLocal(analysis.model) }, spec, ctx);
  }

  private run(processed: ProcessedState, spec: ProblemSpec, ctx: DecisionContext): DecisionReport {
    const { state, analysis, tier } = processed;
    const model = analysis.model;
    const isExec = this.isExecutable();
    const objectives: ObjectiveWeights = {
      alpha: ctx.weights?.alpha ?? spec.objectives.alpha,
      beta: ctx.weights?.beta ?? spec.objectives.beta,
      gamma: ctx.weights?.gamma ?? spec.objectives.gamma,
    };
    const neighbours = ctx.neighbours ?? [];
    const weights = this.evaluator.weights(spec, objectives, neighbours.length > 0);
    const methodScores = scoreMethods(
      {
        problem: spec.problem,
        kernel: model.kernel,
        features: state.features,
        local: processed.localMean,
        weights: methodWeightsFromObjectives(objectives),
        blocked: ctx.blockedMethods,
        isExecutable: isExec,
      },
      this.estimator,
    );
    // methodFit = (F(m) − F_floor) / (F_range of the non-FEM methods). The scale is that of the
    // FDM / AdaptiveFDM / FDTD / TMM methods alone, so the finite-element methods (M2c) never
    // compress or stretch the differences between them: the floor only moves down when FEM is the
    // worst by F (a constant added to every method's fit, which cannot reorder the other methods'
    // Q) and FEM may score above 1 when it is the best. Without FEM nothing changes.
    const eligibleScores = methodScores.filter((s) => s.eligible);
    const legacyScores = eligibleScores.filter((s) => !isFiniteElementMethod(s.method));
    const legacyF = (legacyScores.length > 0 ? legacyScores : eligibleScores).map((s) => s.F);
    const legacyRange = Math.max(...legacyF) - Math.min(...legacyF);
    const fFloor = Math.min(...eligibleScores.map((s) => s.F));
    const fRange =
      legacyRange > 0 ? legacyRange : Math.max(...eligibleScores.map((s) => s.F)) - fFloor;
    const methodFit = (m: MethodId): number => {
      const s = methodScores.find((x) => x.method === m);
      if (!s?.eligible) return 0;
      return fRange > 0 ? (s.F - fFloor) / fRange : 1;
    };

    const inventoryUnits = this.resources
      .filter((r) => r.available && !r.simulated)
      .reduce((n, r) => n + r.capacity * r.relativeSpeed, 0);

    // Candidates: generated grid + KB neighbours + RL proposal
    const generated = this.generator.generate(model, spec, { isExecutable: isExec });
    const href = hReference(model);
    const extra: Candidate[] = [];
    for (const n of neighbours.slice(0, 3)) {
      const s = n.record.strategy;
      const mult = (s.params.h ?? href) / href;
      // The record's resources are historical: resolve them against the *current* inventory so a
      // KB candidate never uses hardware that is gone / unavailable or more units than exist.
      const resources = this.reconcileResources(s.resources);
      if (resources.length === 0) continue;
      const adopted: Strategy = {
        ...s,
        resources,
        source: "kb",
        params: { ...s.params, epsilon: spec.tolerance },
      };
      extra.push({
        id: `kb:${n.record.id}`,
        strategy: adopted,
        meshStep: s.params.h ?? href,
        setKey: `kb(${round(mult, 3)}×)`,
      });
    }
    let rlProposal: Strategy | null = null;
    if (this.rl) {
      rlProposal = this.rl.selectStrategy(state);
      if (rlProposal) {
        extra.push({
          id: "rl:proposal",
          strategy: { ...rlProposal, source: "rl" },
          meshStep: rlProposal.params.h ?? href,
          setKey: "rl",
        });
      }
    }

    const failed = ctx.failedStrategies ?? new Set<string>();
    const blocked = ctx.blockedMethods ?? [];
    const evaluations: CandidateEvaluation[] = [...generated, ...extra].map((candidate) => {
      const s = candidate.strategy;
      const x = featuresAtStep(model, candidate.meshStep);
      const units = strategyUnits({ ...s, resources: s.resources.filter((r) => r.available) });
      const oneUnit =
        this.resources.find((r) => r.id === primaryCpuId(this.resources)) ?? at0(this.resources);
      const seqStrategy: Strategy = { ...s, level: "L3", resources: [{ ...oneUnit, capacity: 1 }] };
      const forecast = this.predictor.predict({ ...x, R: units }, s);
      const sequential = this.predictor.predict(x, seqStrategy).timeMs;
      const split = plannedSplit(model, s.level, state.complexity, candidate.meshStep);
      const subtasks = split.reduce((a, b) => a * b, 1);
      const effectiveUnits = Math.min(units, subtasks);
      const requiredUnits = Math.max(1, Math.ceil(sequential / spec.timeBudgetMs));
      const prior = this.priorScore(s, candidate.meshStep, neighbours, href);
      const criteria = this.evaluator.criteria({
        forecast,
        spec,
        units,
        inventoryUnits,
        methodFit: methodFit(s.method),
        prior,
      });
      const rejections = this.checker.check({
        candidate,
        forecast,
        requiredUnits,
        effectiveUnits,
        tier,
        spec,
        isExecutable: isExec,
        blocked,
        failed,
        allowSimulated: this.allowSimulated,
        previous: ctx.previousEfficiency,
        primary: primaryCpuId(this.resources),
        singleKind: singleKindInventory(this.resources),
      });
      return {
        id: candidate.id,
        source: s.source,
        strategy: { ...s, params: { ...s.params, r: requiredUnits }, tier },
        forecast,
        requiredUnits,
        effectiveUnits,
        subtasks,
        meshNodes: Math.round(forecast.nodes ?? nodesFor(model, candidate.meshStep)),
        criteria,
        Q: this.evaluator.Q(criteria, weights),
        admissible: rejections.length === 0,
        hardAdmissible: rejections.every((r) => !r.hard),
        rejections,
        selected: false,
      };
    });

    // DecisionSelector
    const order = (a: CandidateEvaluation, b: CandidateEvaluation): number =>
      b.Q - a.Q ||
      a.effectiveUnits - b.effectiveUnits ||
      a.meshNodes - b.meshNodes ||
      a.id.localeCompare(b.id);
    const admissible = evaluations.filter((e) => e.admissible).sort(order);
    let chosen: CandidateEvaluation | undefined;
    let relaxed = false;
    let rlAccepted = false;
    const rl = evaluations.find((e) => e.id === "rl:proposal");
    if (rl?.admissible) {
      chosen = rl;
      rlAccepted = true;
    } else {
      chosen = admissible[0];
    }
    if (!chosen) {
      // Relaxation: no candidate meets every goal. Rank the hard-admissible ones by how little
      // they violate the criterion that failed last time (error first), then the other one.
      const errV = (e: CandidateEvaluation): number =>
        Math.max(0, Math.log10(Math.max(e.forecast.error, 1e-300) / spec.tolerance));
      const timeV = (e: CandidateEvaluation): number =>
        Math.max(0, e.forecast.timeMs / spec.timeBudgetMs - 1);
      const timeFirst =
        ctx.previousEfficiency?.criteria.error === true &&
        ctx.previousEfficiency.criteria.time === false;
      const stalled = (e: CandidateEvaluation): number =>
        e.rejections.some((r) => r.code === "no-improvement") ? 1 : 0;
      const pool = evaluations.filter((e) => e.hardAdmissible);
      pool.sort((a, b) => {
        const [pa, sa] = timeFirst ? [timeV(a), errV(a)] : [errV(a), timeV(a)];
        const [pb, sb] = timeFirst ? [timeV(b), errV(b)] : [errV(b), timeV(b)];
        return stalled(a) - stalled(b) || pa - pb || sa - sb || order(a, b);
      });
      chosen = pool[0];
      relaxed = chosen !== undefined;
    }
    if (chosen) chosen.selected = true;

    const counts = {
      total: evaluations.length,
      admissible: admissible.length,
      hardAdmissible: evaluations.filter((e) => e.hardAdmissible).length,
      rejected: evaluations.filter((e) => !e.admissible).length,
    };
    const report: DecisionReport = {
      tier,
      complexity: state.complexity,
      state,
      objectives,
      weights,
      candidates: [...evaluations].sort(
        (a, b) =>
          Number(b.selected) - Number(a.selected) ||
          Number(b.admissible) - Number(a.admissible) ||
          order(a, b),
      ),
      counts,
      selectedId: chosen?.id ?? null,
      relaxed,
      methodScores,
      rl: { available: this.rl !== undefined, proposed: rlProposal !== null, accepted: rlAccepted },
      neighbours: neighbours.map((n) => ({
        id: n.record.id,
        distance: n.distance,
        method: n.record.strategy.method,
        level: n.record.strategy.level,
        admissible: n.record.efficiency.admissible,
      })),
      decision: null,
    };
    if (chosen) {
      const command = this.commandGenerator(spec, processed, chosen, ctx, report);
      report.decision = command.decision;
      report.decomposition = command.decomposition;
    }
    return report;
  }

  /**
   * Baseline probe (table 2.1 "Base" strategy): the classic non-adaptive method with the best
   * F(m), uniform mesh at `meshStep`, sequential on one edge unit. Used as iteration 0 of the
   * adaptive loop so the first real observation calibrates the predictor before the engine
   * has to trust it.
   */
  baselineReport(
    spec: ProblemSpec,
    ctx: DecisionContext & { meshStep: number; t?: number } = { meshStep: 0 },
  ): DecisionReport {
    const processed = this.stateProcessor.process(spec, { t: ctx.t ?? 0, meshStep: ctx.meshStep });
    const { state, analysis, tier } = processed;
    const model = analysis.model;
    const isExec = this.isExecutable();
    const objectives = spec.objectives;
    const weights = this.evaluator.weights(spec, objectives, false);
    const methodScores = scoreMethods(
      {
        problem: spec.problem,
        kernel: model.kernel,
        features: state.features,
        local: processed.localMean,
        weights: methodWeightsFromObjectives(objectives),
        blocked: ctx.blockedMethods,
        isExecutable: isExec,
      },
      this.estimator,
    );
    const classic = methodScores
      .filter((m) => m.eligible && METHOD_PROFILES[m.method].adaptivity === 0)
      .sort((a, b) => b.F - a.F)[0];
    const pick = classic ?? methodScores.filter((m) => m.eligible).sort((a, b) => b.F - a.F)[0];
    const oneUnit =
      this.resources.find((r) => r.id === primaryCpuId(this.resources)) ?? at0(this.resources);
    const tau = model.tau(ctx.meshStep);
    const strategy: Strategy | undefined = pick
      ? {
          method: pick.method,
          params: {
            h: ctx.meshStep,
            ...(tau === undefined ? {} : { tau }),
            epsilon: spec.tolerance,
            r: 1,
          },
          level: "L3",
          resources: [{ ...oneUnit, capacity: 1 }],
          tier: "base",
          source: "heuristic",
        }
      : undefined;
    const report: DecisionReport = {
      tier,
      complexity: state.complexity,
      state,
      objectives,
      weights,
      candidates: [],
      counts: {
        total: strategy ? 1 : 0,
        admissible: strategy ? 1 : 0,
        hardAdmissible: strategy ? 1 : 0,
        rejected: 0,
      },
      selectedId: strategy ? "baseline" : null,
      relaxed: false,
      methodScores,
      rl: { available: this.rl !== undefined, proposed: false, accepted: false },
      neighbours: [],
      decision: null,
    };
    if (!strategy) return report;
    const x = featuresAtStep(model, ctx.meshStep);
    const forecast = this.predictor.predict(x, strategy);
    const evaluation: CandidateEvaluation = {
      id: "baseline",
      source: "heuristic",
      strategy,
      forecast,
      requiredUnits: 1,
      effectiveUnits: 1,
      subtasks: 1,
      meshNodes: Math.round(forecast.nodes ?? x.N),
      criteria: { accuracy: 0, time: 0, resources: 0, method: 0, prior: 0 },
      Q: 0,
      admissible: true,
      hardAdmissible: true,
      rejections: [],
      selected: true,
    };
    report.candidates = [evaluation];
    const decomposition = decompose({
      spec,
      model,
      estimator: this.estimator,
      method: strategy.method,
      h: ctx.meshStep,
      level: "L3",
      resources: strategy.resources,
      complexity: state.complexity,
      blocked: ctx.blockedMethods,
      isExecutable: isExec,
    });
    const scheduler = new HeuristicScheduler({ ...this.schedulerOptions, mode: "static" });
    const plan = scheduler.schedule(decomposition.graph, strategy, strategy.resources);
    report.decomposition = decomposition;
    report.decision = {
      strategy,
      plan,
      score: 0,
      rationale: [
        `baseline probe: classic method ${strategy.method} on the coarse pilot mesh (h = ${round(ctx.meshStep, 6)}), sequential`,
        `its observed error/time calibrate the predictor before the Decision Engine acts`,
      ],
      correction: false,
    };
    return report;
  }

  /** Weighted agreement of a candidate with the KB neighbours' (successful) strategies. */
  private priorScore(
    s: Strategy,
    meshStep: number,
    neighbours: readonly Neighbour[],
    href: number,
  ): number {
    if (neighbours.length === 0) return 0;
    let num = 0;
    let den = 0;
    for (const n of neighbours) {
      const sim = (1 / (1 + 5 * n.distance)) * (n.record.efficiency.admissible ? 1 : 0.3);
      const rs = n.record.strategy;
      const sameMethod = rs.method === s.method;
      const match = sameMethod ? (rs.level === s.level ? 1 : 0.6) : 0;
      const hRatio = (rs.params.h ?? href) / meshStep;
      num += sim * match * (hRatio > 0.5 && hRatio < 2 ? 1 : 0.7);
      den += sim;
    }
    return den > 0 ? num / den : 0;
  }

  /** CommandGenerator: U = Γ(S*, R) — decomposition of S* and its execution plan. */
  private commandGenerator(
    spec: ProblemSpec,
    processed: ProcessedState,
    chosen: CandidateEvaluation,
    ctx: DecisionContext,
    report: DecisionReport,
  ): { decision: ControlDecision; decomposition: Decomposition; graph: TaskGraph } {
    const s = chosen.strategy;
    const model = processed.analysis.model;
    const decomposition = decompose({
      spec,
      model,
      estimator: this.estimator,
      method: s.method,
      h: s.params.h ?? hReference(model),
      level: s.level,
      resources: s.resources,
      complexity: processed.state.complexity,
      allowSimulated: this.allowSimulated,
      blocked: ctx.blockedMethods,
      isExecutable: this.isExecutable(),
    });
    const mode = ctx.schedulerMode ?? TIER_SCHEDULER_MODE[processed.tier];
    const scheduler = new HeuristicScheduler({ ...this.schedulerOptions, mode });
    const plan = scheduler.schedule(decomposition.graph, s, s.resources);
    const rationale = [
      `tier ${processed.tier} (C = ${round(processed.state.complexity, 3)})`,
      `${s.method} on ${s.resources.map((r) => r.id).join("+")} at ${s.level}, h = ${round(s.params.h ?? 0, 6)}`,
      `Q = ${round(chosen.Q, 4)}; ${report.counts.admissible} admissible of ${report.counts.total} candidates`,
      `forecast: error ${chosen.forecast.error.toExponential(2)} (ε = ${spec.tolerance}), time ${round(chosen.forecast.timeMs, 1)} ms`,
      `scheduler mode ${mode}`,
    ];
    if (report.relaxed)
      rationale.push("no candidate met every goal: least-violating strategy chosen (relaxed)");
    if (report.rl.accepted) rationale.push("RL proposal passed χ and was chosen as primary");
    if (report.neighbours.length)
      rationale.push(`KB priors from ${report.neighbours.length} neighbour(s)`);
    return {
      decision: {
        strategy: s,
        plan,
        score: chosen.Q,
        rationale,
        correction: ctx.correction ?? false,
      },
      decomposition,
      graph: decomposition.graph,
    };
  }
}
