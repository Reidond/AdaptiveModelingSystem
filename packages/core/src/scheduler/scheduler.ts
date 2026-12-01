/**
 * Scheduler (SPEC §3.6, thesis 3.21–3.27): Π = Schedule(G, S*, R) by list scheduling with the
 * modes static / dynamic / dynamic-ml, utilization ρⱼ = t_busy,j / T_avail, and rebalancing that
 * never breaks DAG order (the moved assignment is re-timed by the same precedence-respecting
 * simulation and accepted only if the makespan does not get worse).
 */
import type { ExecutionPlan } from "../control.ts";
import type { Scheduler } from "../modules.ts";
import type { Resource, Strategy, Subtask, TaskGraph } from "../strategy.ts";
import { type CostModel, HeuristicCostModel, NominalCostModel } from "./cost-model.ts";
import {
  type CommModel,
  DEFAULT_COMM,
  expandUnits,
  listSchedule,
  type SchedMode,
  type SchedResult,
  topologicalOrder,
  type Unit,
} from "./listsched.ts";

export interface SchedulerOptions {
  mode?: SchedMode;
  /** Predictor used by `dynamic-ml` (default: the heuristic complexity-based estimate). */
  costModel?: CostModel;
  comm?: CommModel;
  /** ρ spread (max − min) above which `rebalance` acts. */
  rebalanceThreshold?: number;
}

export interface PlanStats {
  makespan: number;
  /** Σ work (single unit of speed 1, no communication). */
  sequentialTime: number;
  speedup: number;
  efficiency: number;
  /** mean(busy)/max(busy) ∈ (0, 1]. */
  loadBalance: number;
  /** max ρ − min ρ. */
  utilizationSpread: number;
  perUnit: {
    unit: string;
    resourceId: string;
    busy: number;
    utilization: number;
    tasks: number;
    commVolume: number;
  }[];
  /** ρⱼ per resource: Σ busy / (units · T_avail). */
  perResource: Record<string, number>;
  commTime: number;
}

/** Utilization and balance statistics of an executed/planned schedule. */
export function summarizeSchedule(
  result: SchedResult,
  graph: TaskGraph,
  actual?: Readonly<Record<string, number>>,
): PlanStats {
  const T = result.makespan || 1;
  const perUnit = result.units.map((u) => ({
    unit: u.unit,
    resourceId: u.resourceId,
    busy: u.busy,
    utilization: Math.min(1, u.busy / T),
    tasks: u.tasks,
    commVolume: u.commVolume,
  }));
  const seq = graph.nodes.reduce((s, n) => s + (actual?.[n.id] ?? n.cost), 0);
  const speedup = result.makespan > 0 ? seq / result.makespan : 1;
  const busy = perUnit.map((u) => u.busy);
  const maxBusy = Math.max(...busy, 1e-12);
  const meanBusy = busy.reduce((a, b) => a + b, 0) / Math.max(1, busy.length);
  const util = perUnit.map((u) => u.utilization);
  const perResource: Record<string, number> = {};
  const counts: Record<string, number> = {};
  for (const u of perUnit) {
    perResource[u.resourceId] = (perResource[u.resourceId] ?? 0) + u.utilization;
    counts[u.resourceId] = (counts[u.resourceId] ?? 0) + 1;
  }
  for (const id of Object.keys(perResource))
    perResource[id] = (perResource[id] ?? 0) / (counts[id] ?? 1);
  return {
    makespan: result.makespan,
    sequentialTime: seq,
    speedup,
    efficiency: perUnit.length ? speedup / perUnit.length : 1,
    loadBalance: meanBusy / maxBusy,
    utilizationSpread: util.length ? Math.max(...util) - Math.min(...util) : 0,
    perUnit,
    perResource,
    commTime: result.commTime,
  };
}

export interface PlanValidation {
  valid: boolean;
  acyclic: boolean;
  violations: string[];
}

/** Check a plan against its graph: each task once, parents finish before children start, no overlap per unit. */
export function validatePlan(plan: ExecutionPlan, graph: TaskGraph): PlanValidation {
  const violations: string[] = [];
  let acyclic = true;
  try {
    topologicalOrder(graph);
  } catch (e) {
    acyclic = false;
    violations.push((e as Error).message);
  }
  const byId = new Map<string, (typeof plan.assignments)[number]>();
  for (const a of plan.assignments) {
    if (byId.has(a.subtaskId)) violations.push(`task ${a.subtaskId} scheduled more than once`);
    byId.set(a.subtaskId, a);
  }
  for (const n of graph.nodes)
    if (!byId.has(n.id)) violations.push(`task ${n.id} is not scheduled`);
  const eps = 1e-9;
  for (const e of graph.edges) {
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (from?.finish === undefined || to?.start === undefined) continue;
    if (to.start + eps < from.finish)
      violations.push(`${e.to} starts before parent ${e.from} finishes`);
  }
  const perUnit = new Map<string, (typeof plan.assignments)[number][]>();
  for (const a of plan.assignments)
    perUnit.set(a.resourceId, [...(perUnit.get(a.resourceId) ?? []), a]);
  for (const [unit, list] of perUnit) {
    const sorted = [...list].sort((x, y) => (x.start ?? 0) - (y.start ?? 0));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      if (prev && cur && (cur.start ?? 0) + eps < (prev.finish ?? 0)) {
        violations.push(`${cur.subtaskId} overlaps ${prev.subtaskId} on ${unit}`);
      }
    }
  }
  return { valid: violations.length === 0, acyclic, violations };
}

export function planFromResult(result: SchedResult, mode: SchedMode): ExecutionPlan {
  return {
    assignments: result.placements.map((p) => ({
      subtaskId: p.id,
      resourceId: p.unit,
      order: p.order,
      start: p.start,
      finish: p.finish,
    })),
    makespan: result.makespan,
    mode,
  };
}

export class HeuristicScheduler implements Scheduler {
  readonly mode: SchedMode;
  readonly costModel: CostModel;
  private readonly comm: CommModel;
  private readonly threshold: number;
  private readonly nominal = new NominalCostModel();
  private lastUnits: Unit[] = [];

  constructor(options: SchedulerOptions = {}) {
    this.mode = options.mode ?? "dynamic";
    this.costModel = options.costModel ?? new HeuristicCostModel();
    this.comm = options.comm ?? DEFAULT_COMM;
    this.threshold = options.rebalanceThreshold ?? 0.15;
  }

  /** Units a strategy may use: its assigned resources (all of `resources` when none are assigned). */
  unitsFor(strategy: Strategy | undefined, resources: readonly Resource[]): Unit[] {
    const assigned = strategy?.resources.length ? strategy.resources : resources;
    return expandUnits(assigned, { includeSimulated: true });
  }

  /** Full schedule result (placements as executed with the cost estimates as durations). */
  run(
    graph: TaskGraph,
    units: readonly Unit[],
    actual?: Readonly<Record<string, number>>,
  ): SchedResult {
    this.lastUnits = [...units];
    return listSchedule({
      graph,
      units,
      mode: this.mode,
      comm: this.comm,
      actual,
      estimate: (n: Subtask) => this.costModel.estimate(n),
      nominal: (n: Subtask) => this.nominal.estimate(n),
    });
  }

  schedule(graph: TaskGraph, strategy: Strategy, resources: readonly Resource[]): ExecutionPlan {
    const units = this.unitsFor(strategy, resources);
    return planFromResult(this.run(graph, units), this.mode);
  }

  rebalance(
    plan: ExecutionPlan,
    graph: TaskGraph,
    utilization: Record<string, number>,
    units: readonly Unit[] = this.lastUnits,
  ): ExecutionPlan {
    if (units.length < 2 || plan.assignments.length === 0) return plan;
    const dur = new Map<string, number>();
    const assign = new Map<string, string>();
    const load = new Map<string, number>(units.map((u) => [u.id, 0]));
    for (const a of plan.assignments) {
      const d = (a.finish ?? 0) - (a.start ?? 0);
      dur.set(a.subtaskId, d);
      assign.set(a.subtaskId, a.resourceId);
      load.set(a.resourceId, (load.get(a.resourceId) ?? 0) + d);
    }
    const T = plan.makespan ?? Math.max(...load.values(), 1e-12);
    const observed = Object.values(utilization);
    const spread = observed.length
      ? Math.max(...observed) - Math.min(...observed)
      : (Math.max(...load.values()) - Math.min(...load.values())) / (T || 1);
    if (spread <= this.threshold) return plan;
    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const unitById = new Map(units.map((u) => [u.id, u]));
    // Work of each task (duration × unit speed) so that re-timing on another unit is exact.
    const work: Record<string, number> = {};
    for (const a of plan.assignments) {
      const speed = unitById.get(a.resourceId)?.speed ?? 1;
      work[a.subtaskId] = ((a.finish ?? 0) - (a.start ?? 0)) * speed;
    }
    const retime = (assignment: Record<string, string>): ExecutionPlan =>
      planFromResult(
        listSchedule({
          graph,
          units,
          mode: plan.mode,
          comm: this.comm,
          assignment,
          actual: work,
          estimate: (n: Subtask) => this.costModel.estimate(n),
        }),
        plan.mode,
      );
    // Greedy local search: move a task off the busiest unit to the least loaded one and keep the
    // move only if the re-timed plan (which always respects DAG order) gets strictly shorter.
    let best = plan;
    let evaluations = 0;
    for (let round = 0; round < 4 * units.length && evaluations < 80; round++) {
      const entries = [...load.entries()];
      const [maxId, maxLoad] = entries.reduce((a, b) => (b[1] > a[1] ? b : a));
      const [minId, minLoad] = entries.reduce((a, b) => (b[1] < a[1] ? b : a));
      const gap = maxLoad - minLoad;
      const target = unitById.get(minId);
      if (gap <= 1e-9 || !target) break;
      const movable = [...assign.entries()]
        .filter(([id, unit]) => {
          const node = nodeById.get(id);
          const d = dur.get(id) ?? 0;
          return (
            unit === maxId &&
            node !== undefined &&
            d > 0 &&
            d < gap &&
            (!node.admissibleKinds ||
              target.kind === "virtual-cluster" ||
              node.admissibleKinds.includes(target.kind))
          );
        })
        .map(([id]) => id)
        .sort(
          (x, y) => Math.abs((dur.get(x) ?? 0) - gap / 2) - Math.abs((dur.get(y) ?? 0) - gap / 2),
        )
        .slice(0, 3);
      let improved = false;
      for (const id of movable) {
        const trial = { ...Object.fromEntries(assign), [id]: minId };
        const candidate = retime(trial);
        evaluations++;
        if (
          (candidate.makespan ?? Number.POSITIVE_INFINITY) <
          (best.makespan ?? Number.POSITIVE_INFINITY) - 1e-9
        ) {
          const d = dur.get(id) ?? 0;
          assign.set(id, minId);
          load.set(maxId, maxLoad - d);
          load.set(minId, minLoad + d);
          best = candidate;
          improved = true;
          break;
        }
      }
      if (!improved) break;
    }
    return best;
  }
}
