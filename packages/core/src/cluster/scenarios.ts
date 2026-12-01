/**
 * Synthetic scenario generators for SPEC P6 (thesis 4.4). Each produces a staged task graph
 * (time windows × subdomains, halo edges to the previous stage) with
 *  - `actual`  the true duration of every task (what the virtual cluster executes),
 *  - `cost`    the cost-model prediction (true duration × small lognormal error),
 *  - `memoryMB` a nominal size proxy (correlated with, but not equal to, the true cost).
 * All results derived from these graphs are *simulated* and labelled as such.
 *
 *  (a) hotspots     complex domain, mesh density h₀ → 0.01·h₀ in drifting hot spots: cost
 *                   multiplier 1 + (ratio^(−1/2) − 1)·hot(x, t)
 *  (b) multilayer   10–300 layers in blocks of correlated material contrast up to 10⁶:
 *                   cost ∝ 1 + 0.45·log₁₀(contrast) (iteration count grows with conditioning)
 *  (c) multiphysics thermal → mechanical → electromagnetic chain per cell and stage; heavy
 *                   "GPU-like" nonlinear kernels in the EM phase with a heavy-tailed cost
 */
import { clamp, gaussian, mulberry32, sum } from "../intelligence/prng.ts";
import type { CommModel } from "../scheduler/listsched.ts";
import type { Subtask, TaskEdge, TaskGraph } from "../strategy.ts";

export type ScenarioKind = "hotspots" | "multilayer" | "multiphysics";
export const SCENARIO_KINDS: readonly ScenarioKind[] = ["hotspots", "multilayer", "multiphysics"];

export interface ScenarioParams {
  seed?: number;
  /** Subdomains per stage for hotspots (g×g, g = round(√subtasks)) and multiphysics cells. */
  subtasks?: number;
  /** Layers for multilayer (10–300). */
  layers?: number;
  /** Parameter contrast (≤ 10⁶) for multilayer. */
  contrast?: number;
  /** Mesh refinement ratio h₀ → ratio·h₀ in the hot spots. */
  hotspotRefinement?: number;
  /** Time windows. */
  stages?: number;
}

export interface Scenario {
  kind: ScenarioKind;
  label: string;
  graph: TaskGraph;
  /** True duration of each node. */
  actual: Record<string, number>;
  comm: CommModel;
  /** Σ actual: T(1) of the sequential execution. */
  sequentialTime: number;
  params: Required<ScenarioParams>;
  meta: Record<string, unknown>;
  /** Always true: numbers derived from a scenario come from the virtual cluster. */
  simulated: true;
}

interface TaskSpec {
  key: string;
  neighbours: string[];
  /** Predecessor keys in the *same* stage (physics chain). */
  within?: string[];
  /** True duration at stage s. */
  trueCost: (stage: number) => number;
  halo: number;
}

const gauss2 = (x: number, y: number, cx: number, cy: number, w: number): number =>
  Math.exp(-(((x - cx) ** 2 + (y - cy) ** 2) / (2 * w * w)));

function buildStaged(
  kind: ScenarioKind,
  tasks: TaskSpec[],
  stages: number,
  seed: number,
): { graph: TaskGraph; actual: Record<string, number> } {
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const nodes: Subtask[] = [];
  const edges: TaskEdge[] = [];
  const actual: Record<string, number> = {};
  const id = (key: string, s: number): string => `${key}@${s}`;
  nodes.push({
    id: "init",
    label: "Initialisation",
    method: "FDM",
    params: { epsilon: 1e-3, r: 1 },
    cost: 0.01,
    parallelizable: false,
  });
  actual.init = 0.01;
  for (let s = 0; s < stages; s++) {
    if (s > 0) {
      // Global synchronisation between time windows (adaptive time step / error reduction).
      nodes.push({
        id: `sync@${s}`,
        label: `Global reduction before window ${s}`,
        method: "FDM",
        params: { epsilon: 1e-3, r: 1 },
        cost: 0.04,
        parallelizable: false,
      });
      actual[`sync@${s}`] = 0.04;
      for (const t of tasks)
        edges.push({ from: id(t.key, s - 1), to: `sync@${s}`, kind: "data", weight: 1 });
    }
    for (const t of tasks) {
      const truth = t.trueCost(s);
      const predicted = truth * Math.exp(0.06 * gaussian(rand));
      // Nominal size proxy: cells ∝ cost^(2/3) (time-step growth is invisible to it), noisy.
      const nominalSize = truth ** (2 / 3) * Math.exp(0.25 * gaussian(rand));
      nodes.push({
        id: id(t.key, s),
        label: `${t.key} stage ${s}`,
        subdomain: [[0, 1]],
        method: kind === "hotspots" ? "AdaptiveFDM" : "FDM",
        params: { epsilon: 1e-3, r: 1 },
        cost: predicted,
        memoryMB: nominalSize * 64,
        parallelizable: true,
        communication: clamp(t.halo / 2000),
      });
      actual[id(t.key, s)] = truth;
      if (s === 0) edges.push({ from: "init", to: id(t.key, s), kind: "data", weight: 0 });
      else {
        edges.push({ from: `sync@${s}`, to: id(t.key, s), kind: "data", weight: 1 });
        edges.push({
          from: id(t.key, s - 1),
          to: id(t.key, s),
          kind: "time",
          weight: 0.5 * t.halo,
        });
        for (const nb of t.neighbours) {
          edges.push({ from: id(nb, s - 1), to: id(t.key, s), kind: "data", weight: t.halo });
        }
      }
      for (const w of t.within ?? []) {
        edges.push({ from: id(w, s), to: id(t.key, s), kind: "data", weight: t.halo });
      }
    }
  }
  nodes.push({
    id: "final",
    label: "Result Aggregator",
    method: "FDM",
    params: { epsilon: 1e-3, r: 1 },
    cost: 0.05,
    parallelizable: false,
  });
  actual.final = 0.05;
  for (const t of tasks)
    edges.push({ from: id(t.key, stages - 1), to: "final", kind: "data", weight: t.halo });
  return { graph: { nodes, edges }, actual };
}

function hotspots(p: Required<ScenarioParams>): Scenario {
  const g = Math.max(3, Math.round(Math.sqrt(p.subtasks)));
  const rand = mulberry32(p.seed);
  const spots = Array.from({ length: 3 }, () => ({
    cx: 0.2 + 0.6 * rand(),
    cy: 0.2 + 0.6 * rand(),
    vx: (rand() - 0.5) * 0.04,
    vy: (rand() - 0.5) * 0.04,
    w: 0.1 + 0.05 * rand(),
  }));
  const gain = p.hotspotRefinement ** -0.5 - 1; // ratio 0.01 → 9
  const base = 0.09;
  const tasks: TaskSpec[] = [];
  for (let i = 0; i < g; i++) {
    for (let j = 0; j < g; j++) {
      const nbs: string[] = [];
      for (const [di, dj] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ] as const) {
        const a = i + di;
        const b = j + dj;
        if (a >= 0 && a < g && b >= 0 && b < g) nbs.push(`H-${a}-${b}`);
      }
      const x = (i + 0.5) / g;
      const y = (j + 0.5) / g;
      const jitter = 1 + 0.05 * gaussian(rand);
      tasks.push({
        key: `H-${i}-${j}`,
        neighbours: nbs,
        halo: 60,
        trueCost: (s) => {
          const hot = Math.max(
            ...spots.map((sp) => gauss2(x, y, sp.cx + sp.vx * s, sp.cy + sp.vy * s, sp.w)),
          );
          return base * (1 + gain * hot) * jitter;
        },
      });
    }
  }
  const comm: CommModel = {
    latency: 0.008,
    perWeight: 8e-5,
    contention: 0.5,
    sameResourceFactor: 0.2,
  };
  const built = buildStaged("hotspots", tasks, p.stages, p.seed);
  return finish("hotspots", "Complex domain with hot spots (h₀ → 0.01·h₀)", built, comm, p, {
    grid: `${g}×${g}`,
    costMultiplierMax: 1 + gain,
  });
}

function multilayer(p: Required<ScenarioParams>): Scenario {
  const n = p.layers;
  const rand = mulberry32(p.seed);
  const maxDecades = Math.log10(p.contrast);
  // Blocks of ~8 layers share a material; contrast log-uniform in [1, contrast].
  const blockLog: number[] = [];
  for (let i = 0; i < Math.ceil(n / 8); i++) blockLog.push(rand() * maxDecades);
  const base = 0.11;
  const tasks: TaskSpec[] = [];
  for (let i = 0; i < n; i++) {
    const nbs = [i - 1, i + 1].filter((k) => k >= 0 && k < n).map((k) => `L-${k}`);
    const decades = (blockLog[Math.floor(i / 8)] ?? 0) * (0.9 + 0.2 * rand());
    const jitter = 1 + 0.04 * gaussian(rand);
    tasks.push({
      key: `L-${i}`,
      neighbours: nbs,
      halo: 40,
      trueCost: () => base * (1 + 0.45 * decades) * jitter,
    });
  }
  const comm: CommModel = {
    latency: 0.008,
    perWeight: 8e-5,
    contention: 0.45,
    sameResourceFactor: 0.2,
  };
  const built = buildStaged("multilayer", tasks, p.stages, p.seed);
  return finish(
    "multilayer",
    `Multilayer system, ${n} layers, contrast up to ${p.contrast.toExponential(0)}`,
    built,
    comm,
    p,
    {
      layers: n,
      maxDecades,
    },
  );
}

function multiphysics(p: Required<ScenarioParams>): Scenario {
  const g = Math.max(3, Math.round(Math.sqrt(p.subtasks / 3)));
  const rand = mulberry32(p.seed);
  const base = 0.25;
  const tasks: TaskSpec[] = [];
  for (let i = 0; i < g; i++) {
    for (let j = 0; j < g; j++) {
      const nbs = (phys: string): string[] => {
        const out: string[] = [];
        for (const [di, dj] of [
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1],
        ] as const) {
          const a = i + di;
          const b = j + dj;
          if (a >= 0 && a < g && b >= 0 && b < g) out.push(`${phys}-${a}-${b}`);
        }
        return out;
      };
      const x = (i + 0.5) / g;
      const y = (j + 0.5) / g;
      const load = 0.7 + 0.6 * gauss2(x, y, 0.5, 0.5, 0.3);
      const heavy = Math.exp(0.5 * gaussian(rand));
      tasks.push({
        key: `T-${i}-${j}`,
        neighbours: nbs("T"),
        halo: 100,
        trueCost: () => base * 1.0 * load,
      });
      tasks.push({
        key: `M-${i}-${j}`,
        neighbours: nbs("M"),
        within: [`T-${i}-${j}`],
        halo: 150,
        trueCost: () => base * 1.5 * load,
      });
      tasks.push({
        key: `E-${i}-${j}`,
        neighbours: nbs("E"),
        within: [`M-${i}-${j}`],
        halo: 150,
        trueCost: (s) => base * 4 * load * heavy * (1 + 0.1 * Math.sin(s)),
      });
    }
  }
  const comm: CommModel = {
    latency: 0.01,
    perWeight: 1e-4,
    contention: 0.55,
    sameResourceFactor: 0.2,
  };
  const built = buildStaged("multiphysics", tasks, p.stages, p.seed);
  return finish(
    "multiphysics",
    "Multiphysics (thermal → mechanical → EM) with heavy kernels",
    built,
    comm,
    p,
    {
      cells: `${g}×${g}`,
      physics: ["thermal", "mechanical", "electromagnetic"],
    },
  );
}

function finish(
  kind: ScenarioKind,
  label: string,
  built: { graph: TaskGraph; actual: Record<string, number> },
  comm: CommModel,
  params: Required<ScenarioParams>,
  meta: Record<string, unknown>,
): Scenario {
  return {
    kind,
    label,
    graph: built.graph,
    actual: built.actual,
    comm,
    sequentialTime: sum(Object.values(built.actual)),
    params,
    meta: { tasks: built.graph.nodes.length, edges: built.graph.edges.length, ...meta },
    simulated: true,
  };
}

/** Generate a P6 scenario graph with its true and predicted costs. */
export function generateScenario(kind: ScenarioKind, input: ScenarioParams = {}): Scenario {
  const p: Required<ScenarioParams> = {
    seed: input.seed ?? 1,
    subtasks: input.subtasks ?? 81,
    layers: Math.min(300, Math.max(10, input.layers ?? 100)),
    contrast: Math.min(1e6, Math.max(1, input.contrast ?? 1e6)),
    hotspotRefinement: input.hotspotRefinement ?? 0.01,
    stages: input.stages ?? (kind === "hotspots" ? 8 : kind === "multilayer" ? 6 : 4),
  };
  switch (kind) {
    case "hotspots":
      return hotspots(p);
    case "multilayer":
      return multilayer(p);
    default:
      return multiphysics(p);
  }
}
