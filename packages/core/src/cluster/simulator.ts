/**
 * Virtual cluster (SPEC §4 P6, §7): discrete-event simulation of p virtual processors executing a
 * task graph with per-task costs and a communication model. Everything it returns is *simulated*.
 *
 * Metrics (thesis 4.4): T(p); speedup Sₚ = T(1)/T(p); efficiency Eₚ = Sₚ/p; load balance
 * mean(busy)/max(busy) ∈ (0, 1]; communication imbalance max(vol)/mean(vol) ≥ 1 where vol is the
 * transferred weight touching a processor.
 */

import { sum } from "../intelligence/prng.ts";
import { type CostModel, HeuristicCostModel, NominalCostModel } from "../scheduler/cost-model.ts";
import type { CommModel } from "../scheduler/listsched.ts";
import { listSchedule, type SchedMode, type Unit, virtualUnits } from "../scheduler/listsched.ts";
import { summarizeSchedule } from "../scheduler/scheduler.ts";
import type { Resource, TaskGraph } from "../strategy.ts";
import {
  generateScenario,
  type Scenario,
  type ScenarioKind,
  type ScenarioParams,
} from "./scenarios.ts";

export interface ClusterRun {
  mode: SchedMode;
  p: number;
  /** T(p) in simulated seconds. */
  time: number;
  speedup: number;
  efficiency: number;
  loadBalance: number;
  commImbalance: number;
  /** Total communication delay paid (simulated seconds, summed over transfers). */
  commTime: number;
  /** Mean processor utilization ρ. */
  utilization: number;
  simulated: true;
}

export interface RunOptions {
  costModel?: CostModel;
  comm?: CommModel;
}

/** A virtual-cluster Resource of p simulated processors. */
export function virtualClusterResource(p: number): Resource {
  return {
    id: "virtual-cluster",
    kind: "virtual-cluster",
    label: `Virtual cluster (${p} simulated processors)`,
    capacity: p,
    relativeSpeed: 1,
    available: true,
    simulated: true,
  };
}

export function runVirtualCluster(
  graph: TaskGraph,
  actual: Readonly<Record<string, number>> | undefined,
  p: number,
  mode: SchedMode,
  comm: CommModel,
  opts: RunOptions = {},
): ClusterRun {
  const units: Unit[] = virtualUnits(p);
  const cost = opts.costModel ?? new HeuristicCostModel();
  const nominal = new NominalCostModel();
  const result = listSchedule({
    graph,
    units,
    mode,
    comm: opts.comm ?? comm,
    actual,
    estimate: (n) => cost.estimate(n),
    nominal: (n) => nominal.estimate(n),
  });
  const stats = summarizeSchedule(result, graph, actual);
  const vols = result.units.map((u) => u.commVolume);
  const meanVol = sum(vols) / Math.max(1, vols.length);
  const commImbalance = meanVol > 0 ? Math.max(...vols) / meanVol : 1;
  const sequential = sum(graph.nodes.map((n) => actual?.[n.id] ?? n.cost));
  const speedup = result.makespan > 0 ? sequential / result.makespan : 1;
  return {
    mode,
    p,
    time: result.makespan,
    speedup,
    efficiency: speedup / p,
    loadBalance: stats.loadBalance,
    commImbalance,
    commTime: result.commTime,
    utilization: sum(stats.perUnit.map((u) => u.utilization)) / Math.max(1, p),
    simulated: true,
  };
}

export interface ScalingStudy {
  scenario: ScenarioKind;
  label: string;
  params: Required<ScenarioParams>;
  sequentialTime: number;
  tasks: number;
  edges: number;
  rows: ClusterRun[];
  simulated: true;
}

/** Run a scenario for each p and mode (the thesis table 4.5 / fig 4.11 shape). */
export function scalingStudy(
  scenario: Scenario | ScenarioKind,
  processors: readonly number[],
  modes: readonly SchedMode[] = ["static", "dynamic", "dynamic-ml"],
  params: ScenarioParams = {},
  opts: RunOptions = {},
): ScalingStudy {
  const sc = typeof scenario === "string" ? generateScenario(scenario, params) : scenario;
  const rows: ClusterRun[] = [];
  for (const mode of modes) {
    for (const p of processors)
      rows.push(runVirtualCluster(sc.graph, sc.actual, p, mode, sc.comm, opts));
  }
  return {
    scenario: sc.kind,
    label: sc.label,
    params: sc.params,
    sequentialTime: sc.sequentialTime,
    tasks: sc.graph.nodes.length,
    edges: sc.graph.edges.length,
    rows,
    simulated: true,
  };
}
