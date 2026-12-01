/**
 * Event-driven list scheduler shared by the Scheduler (plans from estimates) and the virtual
 * cluster (execution with actual durations). Policies per mode (SPEC §3.6, chapter 4.4):
 *
 *  - `static`      fixed owner-computes partition: the i-th of n subdomains belongs to unit
 *                  ⌊i·p/n⌋ for *every* stage/window; no cost knowledge, no migration;
 *  - `dynamic`     work-queue: whenever a unit is idle it takes the next ready task, ordered by a
 *                  nominal size proxy (largest first); load-based, data-locality blind;
 *  - `dynamic-ml`  HEFT-like: ready tasks ordered by upward rank computed from *predicted* costs
 *                  (cost-model hook); the idle unit with the earliest estimated finish time wins,
 *                  which favours units that already hold the parents' data.
 *
 * Decisions use estimates; time advances with actual durations. DAG order is enforced by
 * construction: a task starts only after all parents finished plus the transfer delay.
 */
import type { Resource, ResourceKind, Subtask, TaskGraph } from "../strategy.ts";

export type SchedMode = "static" | "dynamic" | "dynamic-ml";

/** One parallel execution unit (a thread / worker / virtual processor). */
export interface Unit {
  id: string;
  resourceId: string;
  kind: ResourceKind;
  speed: number;
}

/** Communication model: delay of an edge between two different units. */
export interface CommModel {
  /** Fixed latency per transfer (time units). */
  latency: number;
  /** Time per unit of edge weight. */
  perWeight: number;
  /** Network congestion: delay × (1 + contention·ln p). */
  contention: number;
  /** Multiplier when both units belong to the same resource (shared memory). */
  sameResourceFactor: number;
}

export const DEFAULT_COMM: CommModel = {
  latency: 0.002,
  perWeight: 1e-5,
  contention: 0.25,
  sameResourceFactor: 0.2,
};

export interface Placement {
  id: string;
  unit: string;
  start: number;
  finish: number;
  /** Launch order (0-based, by start time). */
  order: number;
}

export interface UnitStat {
  unit: string;
  resourceId: string;
  /** Σ actual durations. */
  busy: number;
  /** Σ weights of cross-unit edges touching the unit (sent + received). */
  commVolume: number;
  tasks: number;
}

export interface SchedResult {
  placements: Placement[];
  makespan: number;
  units: UnitStat[];
  /** Total cross-unit communication delay paid. */
  commTime: number;
}

export interface ListSchedInput {
  graph: TaskGraph;
  units: readonly Unit[];
  mode: SchedMode;
  comm: CommModel;
  /** Actual duration of work per node (default: node.cost). */
  actual?: Readonly<Record<string, number>>;
  /** Estimates for `dynamic-ml` ordering/placement (default: node.cost). */
  estimate?: (node: Subtask) => number;
  /** Nominal size proxy for `dynamic` ordering (default: memoryMB or cost). */
  nominal?: (node: Subtask) => number;
  /** Fixed assignment node → unit id (overrides the mode's placement; used by rebalancing). */
  assignment?: Readonly<Record<string, string>>;
}

/** Expand resources into parallel units (`id` or `id#k` when capacity > 1). */
export function expandUnits(
  resources: readonly Resource[],
  opts: { includeSimulated?: boolean } = {},
): Unit[] {
  const units: Unit[] = [];
  for (const r of resources) {
    if (!r.available) continue;
    if (r.simulated && !(opts.includeSimulated ?? true)) continue;
    for (let k = 0; k < r.capacity; k++) {
      units.push({
        id: r.capacity > 1 ? `${r.id}#${k}` : r.id,
        resourceId: r.id,
        kind: r.kind,
        speed: r.relativeSpeed,
      });
    }
  }
  return units;
}

/** `p` identical processors of one virtual-cluster resource. */
export function virtualUnits(p: number, resourceId = "virtual-cluster"): Unit[] {
  return Array.from({ length: p }, (_, k) => ({
    id: `${resourceId}#${k}`,
    resourceId,
    kind: "virtual-cluster" as const,
    speed: 1,
  }));
}

/** Throws when the graph has a cycle or an edge to an unknown node; returns a topological order. */
export function topologicalOrder(graph: TaskGraph): string[] {
  const indeg = new Map<string, number>();
  const succ = new Map<string, string[]>();
  for (const n of graph.nodes) {
    if (indeg.has(n.id)) throw new Error(`duplicate node id: ${n.id}`);
    indeg.set(n.id, 0);
    succ.set(n.id, []);
  }
  for (const e of graph.edges) {
    if (!indeg.has(e.from) || !indeg.has(e.to))
      throw new Error(`edge references unknown node: ${e.from} -> ${e.to}`);
    succ.get(e.from)?.push(e.to);
    indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  }
  const queue = graph.nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  const order: string[] = [];
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    if (id === undefined) break;
    order.push(id);
    for (const s of succ.get(id) ?? []) {
      const d = (indeg.get(s) ?? 0) - 1;
      indeg.set(s, d);
      if (d === 0) queue.push(s);
    }
  }
  if (order.length !== graph.nodes.length) throw new Error("task graph contains a cycle");
  return order;
}

const groupKey = (id: string): string => id.split("@")[0] ?? id;

/** A virtual-cluster processor simulates generic hardware and can run any task. */
function canRun(node: Subtask, unit: Unit): boolean {
  return (
    unit.kind === "virtual-cluster" ||
    !node.admissibleKinds ||
    node.admissibleKinds.includes(unit.kind)
  );
}

/** Run the list scheduler; the result is the schedule *as executed* with actual durations. */
export function listSchedule(input: ListSchedInput): SchedResult {
  const { graph, units, mode, comm } = input;
  if (units.length === 0) throw new Error("no execution units available");
  const order = topologicalOrder(graph);
  for (const n of graph.nodes) {
    if (!units.some((u) => canRun(n, u))) {
      throw new Error(
        `no execution unit can run ${n.id} (admissible kinds: ${n.admissibleKinds?.join(", ") ?? "any"}; units: ${[...new Set(units.map((u) => u.kind))].join(", ")})`,
      );
    }
  }
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const preds = new Map<string, { from: string; weight: number }[]>();
  const succs = new Map<string, { to: string; weight: number }[]>();
  for (const n of graph.nodes) {
    preds.set(n.id, []);
    succs.set(n.id, []);
  }
  for (const e of graph.edges) {
    preds.get(e.to)?.push({ from: e.from, weight: e.weight ?? 0 });
    succs.get(e.from)?.push({ to: e.to, weight: e.weight ?? 0 });
  }
  const p = units.length;
  const congestion = 1 + comm.contention * Math.log(Math.max(1, p));
  const unitById = new Map(units.map((u) => [u.id, u]));
  const delay = (a: Unit, b: Unit, weight: number): number => {
    if (a.id === b.id) return 0;
    const base = comm.latency + comm.perWeight * weight;
    return base * congestion * (a.resourceId === b.resourceId ? comm.sameResourceFactor : 1);
  };
  const work = (id: string): number => {
    const w = input.actual?.[id] ?? nodeById.get(id)?.cost ?? 0;
    return w;
  };
  const estimate = input.estimate ?? ((n: Subtask) => n.cost);
  const nominal =
    input.nominal ?? ((n: Subtask) => (n.memoryMB && n.memoryMB > 0 ? n.memoryMB : n.cost));

  // Priorities
  const priority = new Map<string, number>();
  if (mode === "dynamic-ml") {
    // HEFT upward rank from predicted costs
    const rank = new Map<string, number>();
    for (const id of [...order].reverse()) {
      const node = nodeById.get(id);
      if (!node) continue;
      let best = 0;
      for (const s of succs.get(id) ?? []) {
        best = Math.max(best, comm.latency + comm.perWeight * s.weight + (rank.get(s.to) ?? 0));
      }
      rank.set(id, estimate(node) + best);
    }
    for (const [id, r] of rank) priority.set(id, r);
  } else if (mode === "dynamic") {
    for (const n of graph.nodes) priority.set(n.id, nominal(n));
  }
  const topoIndex = new Map(order.map((id, i) => [id, i]));

  // Static owner-computes assignment
  const owner = new Map<string, string>();
  if (input.assignment) {
    for (const [id, u] of Object.entries(input.assignment)) owner.set(id, u);
  } else if (mode === "static") {
    const keys: string[] = [];
    for (const n of graph.nodes) {
      const k = groupKey(n.id);
      if (!keys.includes(k)) keys.push(k);
    }
    keys.forEach((k, i) => {
      const unit = units[Math.min(p - 1, Math.floor((i * p) / keys.length))];
      if (unit) owner.set(k, unit.id);
    });
    for (const n of graph.nodes) {
      const k = groupKey(n.id);
      let uid = owner.get(k) ?? at0(units).id;
      const u = unitById.get(uid);
      if (u && !canRun(n, u)) {
        uid = (units.find((c) => canRun(n, c)) ?? at0(units)).id;
      }
      owner.set(n.id, uid);
    }
  }
  const fixed = mode === "static" || input.assignment !== undefined;

  // Simulation state
  const remaining = new Map<string, number>();
  for (const n of graph.nodes) remaining.set(n.id, preds.get(n.id)?.length ?? 0);
  const finishOf = new Map<string, number>();
  const unitOf = new Map<string, Unit>();
  const unitFree = new Map(units.map((u) => [u.id, 0]));
  const stats = new Map<string, UnitStat>(
    units.map((u) => [
      u.id,
      { unit: u.id, resourceId: u.resourceId, busy: 0, commVolume: 0, tasks: 0 },
    ]),
  );
  const ready = new Set<string>(
    graph.nodes.filter((n) => remaining.get(n.id) === 0).map((n) => n.id),
  );
  const running: { id: string; finish: number }[] = [];
  const placements: Placement[] = [];
  let now = 0;
  let commTime = 0;

  const dataReady = (id: string, unit: Unit): number => {
    let t = 0;
    for (const pr of preds.get(id) ?? []) {
      const pu = unitOf.get(pr.from);
      if (!pu) continue;
      t = Math.max(t, (finishOf.get(pr.from) ?? 0) + delay(pu, unit, pr.weight));
    }
    return t;
  };

  const startTask = (id: string, unit: Unit): void => {
    const node = nodeById.get(id);
    if (!node) return;
    const start = Math.max(now, unitFree.get(unit.id) ?? 0, dataReady(id, unit));
    const duration = work(id) / unit.speed;
    const finish = start + duration;
    for (const pr of preds.get(id) ?? []) {
      const pu = unitOf.get(pr.from);
      if (pu && pu.id !== unit.id) {
        commTime += delay(pu, unit, pr.weight);
        const sa = stats.get(pu.id);
        const sb = stats.get(unit.id);
        if (sa) sa.commVolume += pr.weight;
        if (sb) sb.commVolume += pr.weight;
      }
    }
    unitFree.set(unit.id, finish);
    unitOf.set(id, unit);
    finishOf.set(id, finish);
    const st = stats.get(unit.id);
    if (st) {
      st.busy += duration;
      st.tasks += 1;
    }
    running.push({ id, finish });
    ready.delete(id);
    placements.push({ id, unit: unit.id, start, finish, order: 0 });
  };

  const byPriority = (a: string, b: string): number =>
    (priority.get(b) ?? 0) - (priority.get(a) ?? 0) ||
    (topoIndex.get(a) ?? 0) - (topoIndex.get(b) ?? 0);

  const completeUpTo = (t: number): void => {
    for (let i = running.length - 1; i >= 0; i--) {
      const r = running[i];
      if (r && r.finish <= t + 1e-12) {
        running.splice(i, 1);
        for (const s of succs.get(r.id) ?? []) {
          const left = (remaining.get(s.to) ?? 1) - 1;
          remaining.set(s.to, left);
          if (left === 0) ready.add(s.to);
        }
      }
    }
  };

  let guard = 0;
  while (placements.length < graph.nodes.length) {
    if (++guard > 10 * graph.nodes.length + 1000) throw new Error("scheduler did not converge");
    completeUpTo(now);
    const idle = units.filter((u) => (unitFree.get(u.id) ?? 0) <= now + 1e-12);
    if (fixed) {
      for (const u of idle) {
        const mine = [...ready]
          .filter((id) => owner.get(id) === u.id)
          .sort((a, b) => (topoIndex.get(a) ?? 0) - (topoIndex.get(b) ?? 0));
        const next = mine[0];
        if (next !== undefined) startTask(next, u);
      }
    } else {
      const queue = [...ready].sort(byPriority);
      if (mode === "dynamic-ml") {
        // HEFT: in rank order, commit each ready task to the unit with the earliest estimated
        // finish time (a busy unit is allowed: the task queues behind its current work).
        for (const id of queue) {
          const node = nodeById.get(id);
          if (!node) continue;
          let chosen: Unit | undefined;
          let bestEft = Number.POSITIVE_INFINITY;
          for (const u of units) {
            if (!canRun(node, u)) continue;
            const est = Math.max(now, unitFree.get(u.id) ?? 0, dataReady(id, u));
            const eft = est + estimate(node) / u.speed;
            if (eft < bestEft - 1e-12) {
              bestEft = eft;
              chosen = u;
            }
          }
          if (chosen) startTask(id, chosen);
        }
      } else {
        const free = new Set(idle.map((u) => u.id));
        for (const id of queue) {
          if (free.size === 0) break;
          const node = nodeById.get(id);
          if (!node) continue;
          const chosen = idle.find((u) => free.has(u.id) && canRun(node, u));
          if (chosen) {
            startTask(id, chosen);
            free.delete(chosen.id);
          }
        }
      }
    }
    if (placements.length === graph.nodes.length) break;
    // Zero-duration tasks finish at `now`: release their successors before looking for the next
    // event (otherwise `setup(cost=0) → compute` looks like a deadlock).
    if (running.some((r) => r.finish <= now + 1e-12)) continue;
    const pending = running.filter((r) => r.finish > now + 1e-12);
    const nextFinish = pending.length
      ? Math.min(...pending.map((r) => r.finish))
      : Number.POSITIVE_INFINITY;
    if (!Number.isFinite(nextFinish)) {
      // Only reachable when a ready task has no runnable owner; reassign it.
      const stuck = [...ready][0];
      if (stuck === undefined) throw new Error("scheduler deadlock");
      const node = nodeById.get(stuck);
      const fallback = units.find((u) => node && canRun(node, u)) ?? at0(units);
      owner.set(stuck, fallback.id);
      continue;
    }
    now = nextFinish;
  }
  placements.sort((a, b) => a.start - b.start || a.finish - b.finish || a.id.localeCompare(b.id));
  placements.forEach((pl, i) => {
    pl.order = i;
  });
  const makespan = placements.reduce((m, pl) => Math.max(m, pl.finish), 0);
  return { placements, makespan, units: [...stats.values()], commTime };
}

function at0<T>(xs: readonly T[]): T {
  const x = xs[0];
  if (x === undefined) throw new Error("empty list");
  return x;
}
