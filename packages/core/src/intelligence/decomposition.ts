/**
 * Multi-level decomposition L₁–L₅ (SPEC §3.2, thesis 2.11–2.19): from a problem and a strategy to
 * subtasks and the DAG G = (V, E).
 *
 *  L₁ physical      → task characteristics X (process type, time dependence, ν, multiphysics, ε)
 *  L₂ math model    → alternatives Pᵢ scored Q(Pᵢ) = α·E + β·T + γ·R, argmin
 *  L₃ method        → F(m) (see methods.ts); at L₅ smooth subdomains may use a cheaper method
 *  L₄ spatial       → Ω split into subdomains by local complexity (1D: equidistribution of the
 *                     indicator; 2D: k×k grid) with own hᵢ, τᵢ: refine where ℓ is high, coarsen
 *                     where the medium is homogeneous
 *  L₅ resources     → per-subtask memory, communication intensity and admissible resource kinds
 *
 * DAG: `setup` → compute subtasks → `aggregate`. Inside a time window subdomains are 2-coloured
 * (red/black); red → black edges carry the halo exchange (multiplicative Schwarz ordering), so the
 * graph is acyclic by construction. With `windows` > 1 each subdomain also depends on itself in
 * the previous window (time edges).
 */

import type { MethodId, TaskFeatures } from "../domain.ts";
import type { ObjectiveWeights, ProblemId, ProblemSpec } from "../problems.ts";
import {
  type ComplexityMatrix,
  DECOMPOSITION_LEVELS,
  type DecompositionLevel,
  type Resource,
  type ResourceKind,
  type StrategyTier,
  type Subtask,
  type TaskEdge,
  type TaskGraph,
} from "../strategy.ts";
import { axisNodesFor, featuresAtStep, type ProblemModel } from "./analyzer.ts";
import type { ComplexityEstimatorImpl } from "./complexity.ts";
import {
  METHOD_PROFILES,
  type MethodScore,
  methodWeightsFromObjectives,
  nodeStepCost,
  scoreMethods,
  selectMethod,
} from "./methods.ts";
import { at, clamp, mean, round, sum } from "./prng.ts";

export interface Subdomain {
  id: string;
  index: number[];
  bounds: [number, number][];
  /** ℓᵢ: mean local complexity indicator over the subdomain. */
  local: number;
  /** Local heterogeneity / nonlinearity (global value scaled by 0.5 + ℓᵢ). */
  H: number;
  nu: number;
  h: number;
  tau?: number;
  nodes: number;
  steps: number;
  method: MethodId;
  /** Relative cost estimate in ms on one edge-cpu unit (per window). */
  cost: number;
  memoryMB: number;
  communication: number;
  /** Red/black colour of the Schwarz ordering. */
  color: 0 | 1;
}

export interface LevelRecord {
  level: DecompositionLevel;
  name: { uk: string; en: string };
  applied: boolean;
  summary: string;
  detail: Record<string, unknown>;
}

export interface ModelAlternative {
  id: string;
  name: string;
  /** Modelling error, time and resource cost of the alternative (relative). */
  E: number;
  T: number;
  R: number;
  Q: number;
  chosen: boolean;
}

export interface Decomposition {
  tier: StrategyTier;
  level: DecompositionLevel;
  complexity: number;
  levels: LevelRecord[];
  /** Subdomain counts per axis. */
  split: number[];
  subdomains: Subdomain[];
  graph: TaskGraph;
  matrix: ComplexityMatrix;
  /** Number of compute subtasks (excludes setup/aggregate). */
  subtaskCount: number;
  meshNodes: number;
  windows: number;
}

export interface DecomposeInput {
  spec: ProblemSpec;
  model: ProblemModel;
  estimator: ComplexityEstimatorImpl;
  /** Strategy being decomposed. */
  method: MethodId;
  /** Base space step h (the mesh the strategy refines/coarsens around). */
  h: number;
  level: DecompositionLevel;
  resources: readonly Resource[];
  /** C(X) at the mesh of this strategy (drives the number of subdomains). */
  complexity: number;
  windows?: number;
  maxSubtasks?: number;
  allowSimulated?: boolean;
  blocked?: readonly MethodId[];
  isExecutable?: (method: MethodId, problem: ProblemId) => boolean;
}

// ───────────────────────────── L₂ model alternatives ─────────────────────────────

const MODEL_ALTERNATIVES: Record<
  ProblemId,
  { id: string; name: string; E: number; T: number; R: number }[]
> = {
  P1: [
    { id: "diffusion-1d", name: "1D diffusion u_t = D·u_xx", E: 0, T: 0.5, R: 0.3 },
    {
      id: "gaussian-surrogate",
      name: "Self-similar Gaussian surrogate",
      E: 0.02,
      T: 0.05,
      R: 0.02,
    },
  ],
  P2: [
    { id: "diffusion-1d-adaptive", name: "1D diffusion, adaptive cells", E: 0, T: 0.5, R: 0.3 },
    { id: "diffusion-1d-lumped", name: "Lumped single-mode model", E: 0.1, T: 0.05, R: 0.02 },
  ],
  P3: [
    { id: "heat-heterogeneous", name: "u_t = (k(x)·u_x)_x", E: 0, T: 0.6, R: 0.4 },
    {
      id: "heat-effective-medium",
      name: "Homogenized effective-medium model",
      E: 0.2,
      T: 0.1,
      R: 0.05,
    },
  ],
  P4: [
    { id: "wave-damped-2d", name: "u_tt + γ·u_t = c²·Δu", E: 0, T: 0.6, R: 0.4 },
    { id: "wave-modal", name: "Single-mode amplitude envelope", E: 0.15, T: 0.02, R: 0.01 },
  ],
  P5: [
    { id: "te-multilayer", name: "TE multilayer, full Maxwell stack", E: 0, T: 0.3, R: 0.2 },
    {
      id: "single-interface",
      name: "Effective single-interface Fresnel model",
      E: 0.3,
      T: 0.01,
      R: 0.01,
    },
  ],
  P6: [
    { id: "coupled-fields", name: "Coupled field equations", E: 0, T: 0.7, R: 0.5 },
    { id: "decoupled-fields", name: "Decoupled (one-way) fields", E: 0.12, T: 0.3, R: 0.25 },
  ],
};

/** Q(Pᵢ) = α·E + β·T + γ·R with E normalized by the tolerance; chooses argmin. */
export function chooseMathModel(
  problem: ProblemId,
  objectives: ObjectiveWeights,
  tolerance: number,
): ModelAlternative[] {
  const alts = MODEL_ALTERNATIVES[problem].map((a) => {
    const En = clamp(a.E / (10 * tolerance));
    return {
      ...a,
      Q: objectives.alpha * En + objectives.beta * a.T + objectives.gamma * a.R,
      chosen: false,
    };
  });
  let best = 0;
  alts.forEach((a, i) => {
    if (a.Q < at(alts, best).Q - 1e-12) best = i;
  });
  at(alts, best).chosen = true;
  return alts.map((a) => ({ ...a, Q: round(a.Q, 4) }));
}

// ───────────────────────────── L₄ helpers ─────────────────────────────

/** Number of subdomains per axis for a level and complexity. */
export function subdomainsPerAxis(level: DecompositionLevel, complexity: number): number {
  if (level === "L5") return Math.round(clamp(3 + 9 * complexity, 3, 12));
  if (level === "L4") return Math.round(clamp(2 + 4 * complexity, 2, 4));
  return 1;
}

/** Subdomain counts per axis for a level, complexity and base step (≥ 4 nodes per subdomain axis). */
export function plannedSplit(
  model: ProblemModel,
  level: DecompositionLevel,
  complexity: number,
  h: number,
  maxSubtasks?: number,
): number[] {
  const spatial = level === "L4" || level === "L5";
  const perAxis = spatial ? subdomainsPerAxis(level, complexity) : 1;
  const split = axisNodesFor(model, h).map((n) =>
    Math.max(1, Math.min(perAxis, Math.floor(n / 4))),
  );
  if (maxSubtasks !== undefined) {
    while (split.reduce((a, b) => a * b, 1) > maxSubtasks && Math.max(...split) > 1) {
      const i = split.indexOf(Math.max(...split));
      split[i] = at(split, i) - 1;
    }
  }
  return split;
}

function refinementLimits(level: DecompositionLevel): { coarsen: number; refine: number } {
  if (level === "L5") return { coarsen: 1.15, refine: 3 };
  if (level === "L4") return { coarsen: 1.1, refine: 2 };
  return { coarsen: 1, refine: 1 };
}

function meanField(model: ProblemModel, bounds: [number, number][]): number {
  const d = bounds.length;
  const samples = 3;
  let total = 0;
  let count = 0;
  const idx = new Array<number>(d).fill(0);
  const visit = (axis: number): void => {
    if (axis === d) {
      const u = bounds.map(([lo, hi], a) => {
        const [dlo, dhi] = at(model.domain.bounds, a);
        const x = lo + ((at(idx, a) + 0.5) / samples) * (hi - lo);
        return (x - dlo) / (dhi - dlo);
      });
      total += model.field(u);
      count++;
      return;
    }
    for (let i = 0; i < samples; i++) {
      idx[axis] = i;
      visit(axis + 1);
    }
  };
  visit(0);
  return total / count;
}

/** Cut points of [lo, hi] into k intervals of equal ∫(0.25 + ℓ) (1D equidistribution). */
function equidistribute(model: ProblemModel, k: number): number[] {
  const [lo, hi] = at(model.domain.bounds, 0);
  const m = 512;
  const cum = [0];
  for (let i = 0; i < m; i++) {
    cum.push(at(cum, i) + 0.25 + model.field([(i + 0.5) / m]));
  }
  const total = at(cum, m);
  const cuts = [lo];
  let j = 0;
  for (let c = 1; c < k; c++) {
    const target = (c / k) * total;
    while (j < m && at(cum, j + 1) < target) j++;
    const frac = (target - at(cum, j)) / (at(cum, j + 1) - at(cum, j) || 1);
    cuts.push(lo + ((j + frac) / m) * (hi - lo));
  }
  cuts.push(hi);
  return cuts;
}

function axisCuts(model: ProblemModel, axis: number, k: number): number[] {
  if (model.domain.dimension === 1 && k > 1) return equidistribute(model, k);
  const [lo, hi] = at(model.domain.bounds, axis);
  return Array.from({ length: k + 1 }, (_, i) => lo + ((hi - lo) * i) / k);
}

function nodesIn(bounds: [number, number][], h: number): number {
  return bounds.reduce((n, [lo, hi]) => n * (Math.floor((hi - lo) / h + 1e-9) + 1), 1);
}

const LAMBDA_SMOOTH = 0.2;

/** Decompose a problem for a strategy (levels L₁–L₅). */
export function decompose(input: DecomposeInput): Decomposition {
  const { spec, model, estimator, level, resources } = input;
  const windows = Math.max(1, Math.floor(input.windows ?? 1));
  const tier = estimator.tier(input.complexity);
  const d = model.domain.dimension;
  const baseFeatures: TaskFeatures = featuresAtStep(model, input.h);
  const objectives = spec.objectives;

  // L₄ — spatial split
  const spatial = level === "L4" || level === "L5";
  const split = plannedSplit(model, level, input.complexity, input.h, input.maxSubtasks);

  const cutsPerAxis = split.map((k, a) => axisCuts(model, a, k));
  const limits = refinementLimits(spatial ? level : "L3");
  const hMinBound = model.hBounds.min;
  const hMaxBound = model.hBounds.max;
  const lnCoarsen = Math.log(
    Math.max(
      1,
      hMaxBound !== undefined ? Math.min(limits.coarsen, hMaxBound / input.h) : limits.coarsen,
    ),
  );
  const lnRefine = Math.log(
    Math.max(
      1,
      hMinBound !== undefined ? Math.min(limits.refine, input.h / hMinBound) : limits.refine,
    ),
  );

  // Iterate subdomains in row-major order.
  const total = split.reduce((a, b) => a * b, 1);
  const weights = methodWeightsFromObjectives(objectives);
  const subdomains: Subdomain[] = [];
  for (let flat = 0; flat < total; flat++) {
    const index: number[] = [];
    let rest = flat;
    for (let a = d - 1; a >= 0; a--) {
      index[a] = rest % at(split, a);
      rest = Math.floor(rest / at(split, a));
    }
    const bounds = index.map(
      (i, a) => [at(at(cutsPerAxis, a), i), at(at(cutsPerAxis, a), i + 1)] as [number, number],
    );
    const local = meanField(model, bounds);
    const extent = Math.min(...bounds.map(([lo, hi]) => hi - lo));
    let h = input.h * Math.exp((1 - local) * lnCoarsen - local * lnRefine);
    h = Math.min(h, extent / 3);
    // a subdomain coarsened beyond what resolves the solution would solve aliased values
    if (model.hResolve !== undefined) h = Math.min(h, model.hResolve);
    if (hMinBound !== undefined) h = Math.max(h, hMinBound);
    const H = clamp(model.features.H * (0.5 + local));
    const nu = clamp(model.features.nu * (0.5 + local));
    // L₃ — method (L₅: smooth subdomains may take the cheapest non-adaptive eligible method)
    let method = input.method;
    if (level === "L5" && local < LAMBDA_SMOOTH) {
      const scores = scoreMethods(
        {
          problem: spec.problem,
          kernel: model.kernel,
          features: { ...baseFeatures, H, nu },
          local,
          weights,
          blocked: input.blocked,
          isExecutable: input.isExecutable,
        },
        estimator,
      ).filter((s) => s.eligible && METHOD_PROFILES[s.method].adaptivity === 0);
      const best = selectMethod(scores);
      if (best && METHOD_PROFILES[input.method].adaptivity > 0) method = best.method;
    }
    const profile = METHOD_PROFILES[method];
    const nodes = nodesIn(bounds, h) * model.nodeFactor;
    const tau = model.tau(h);
    const steps = model.timeDependent && tau !== undefined ? Math.max(1, model.horizon / tau) : 1;
    const cost = (nodes * steps * nodeStepCost(profile, d) * (1 + 0.5 * nu + 0.3 * H)) / windows;
    const face = nodes ** ((d - 1) / d);
    const communication = clamp((2 * d * face) / Math.max(nodes, 1));
    subdomains.push({
      id: spatial ? `S-${index.join("-")}` : "S-0",
      index,
      bounds,
      local,
      H,
      nu,
      h,
      tau,
      nodes,
      steps,
      method,
      cost,
      memoryMB: (nodes * profile.bytesPerNode) / 1e6,
      communication,
      color: (sum(index) % 2) as 0 | 1,
    });
  }

  // L₅ — resource annotations
  const kinds = new Set<ResourceKind>();
  for (const r of resources) {
    if (!r.available) continue;
    if (r.simulated && !input.allowSimulated) continue;
    kinds.add(r.kind);
  }
  const admissibleKinds = level === "L5" ? ([...kinds] as ResourceKind[]) : undefined;

  const subtasks: Subtask[] = [];
  const edges: TaskEdge[] = [];
  const totalNodes = sum(subdomains.map((s) => s.nodes));
  const lastWindow = windows - 1;
  const nodeId = (s: Subdomain, w: number): string => (windows > 1 ? `${s.id}@${w}` : s.id);
  const simple = !spatial;
  if (!simple) {
    subtasks.push({
      id: "setup",
      label: "Partition / mesh generation",
      method: input.method,
      params: { epsilon: spec.tolerance, r: 1 },
      cost: 1e-5 * totalNodes,
      parallelizable: false,
      admissibleKinds: ["edge-cpu", "browser-cpu"],
    });
  }
  for (let w = 0; w < windows; w++) {
    for (const s of subdomains) {
      subtasks.push({
        id: nodeId(s, w),
        label: `Ω${s.index.join(",")} h=${round(s.h, 5)}`,
        subdomain: s.bounds,
        method: s.method,
        params: {
          h: s.h,
          ...(s.tau === undefined ? {} : { tau: s.tau }),
          epsilon: spec.tolerance,
          r: 1,
          ...(hMinBound === undefined ? {} : { hMin: hMinBound }),
          ...(hMaxBound === undefined ? {} : { hMax: hMaxBound }),
        },
        cost: s.cost,
        memoryMB: s.memoryMB,
        parallelizable: true,
        communication: s.communication,
        ...(admissibleKinds ? { admissibleKinds } : {}),
      });
    }
  }
  if (!simple) {
    subtasks.push({
      id: "aggregate",
      label: "Result Aggregator",
      method: input.method,
      params: { epsilon: spec.tolerance, r: 1 },
      cost: 1e-5 * totalNodes,
      parallelizable: false,
      admissibleKinds: ["edge-cpu", "browser-cpu"],
    });
    const byIndex = new Map(subdomains.map((s) => [s.index.join(","), s]));
    for (let w = 0; w < windows; w++) {
      for (const s of subdomains) {
        if (w === 0) edges.push({ from: "setup", to: nodeId(s, w), kind: "data", weight: 0 });
        else edges.push({ from: nodeId(s, w - 1), to: nodeId(s, w), kind: "time", weight: 0 });
        if (w === lastWindow)
          edges.push({ from: nodeId(s, w), to: "aggregate", kind: "data", weight: s.nodes / 10 });
        if (s.color !== 0) continue;
        for (let a = 0; a < d; a++) {
          for (const delta of [-1, 1]) {
            const nIdx = s.index.map((v, i) => (i === a ? v + delta : v));
            const nb = byIndex.get(nIdx.join(","));
            if (!nb) continue;
            const face = Math.min(s.nodes, nb.nodes) ** ((d - 1) / d);
            edges.push({ from: nodeId(s, w), to: nodeId(nb, w), kind: "data", weight: face });
          }
        }
      }
    }
  }
  const graph: TaskGraph = { nodes: subtasks, edges };
  const matrix = estimator.matrix(graph, baseFeatures);

  // Level records
  const alternatives = chooseMathModel(spec.problem, objectives, spec.tolerance);
  const chosenModel = alternatives.find((a) => a.chosen);
  const methodScores: MethodScore[] = scoreMethods(
    {
      problem: spec.problem,
      kernel: model.kernel,
      features: baseFeatures,
      local: mean(subdomains.map((s) => s.local)),
      weights,
      blocked: input.blocked,
      isExecutable: input.isExecutable,
    },
    estimator,
  );
  const mix: Record<string, number> = {};
  for (const s of subdomains) mix[s.method] = (mix[s.method] ?? 0) + 1;
  const hs = subdomains.map((s) => s.h);
  const levelIndex: Record<DecompositionLevel, number> = { L1: 1, L2: 2, L3: 3, L4: 4, L5: 5 };
  const records: LevelRecord[] = DECOMPOSITION_LEVELS.map((l) => {
    const applied =
      levelIndex[l.id] <= levelIndex[level] || l.id === "L1" || l.id === "L2" || l.id === "L3";
    const detail: Record<string, unknown> = {};
    let summary = "";
    switch (l.id) {
      case "L1":
        summary = `${model.kernel} process, ${model.timeDependent ? "time-dependent" : "stationary"}, ν=${round(model.features.nu, 3)}, ε=${spec.tolerance}`;
        Object.assign(detail, {
          kernel: model.kernel,
          timeDependent: model.timeDependent,
          nonlinearity: model.features.nu,
          multiphysics: model.features.multiphysics ?? false,
          accuracyTarget: spec.tolerance,
        });
        break;
      case "L2":
        summary = `model ${chosenModel?.id ?? "?"}`;
        Object.assign(detail, { alternatives, chosen: chosenModel?.id });
        break;
      case "L3":
        summary = `method ${input.method}${Object.keys(mix).length > 1 ? ` (mixed: ${JSON.stringify(mix)})` : ""}`;
        Object.assign(detail, {
          chosen: input.method,
          mix,
          scores: methodScores.map((s) => ({
            method: s.method,
            A: round(s.A, 3),
            T: round(s.T, 3),
            R: round(s.R, 3),
            S: round(s.S, 3),
            F: round(s.F, 4),
            eligible: s.eligible,
            reasons: s.reasons,
          })),
        });
        break;
      case "L4":
        summary = spatial
          ? `${split.join("×")} = ${total} subdomains, h ∈ [${round(Math.min(...hs), 5)}, ${round(Math.max(...hs), 5)}]`
          : "not applied (single domain)";
        Object.assign(detail, {
          split,
          subdomains: total,
          hMin: Math.min(...hs),
          hMax: Math.max(...hs),
        });
        break;
      default:
        summary = level === "L5" ? `kinds ${[...kinds].join(", ")}` : "not applied";
        Object.assign(detail, {
          totalMemoryMB: round(sum(subdomains.map((s) => s.memoryMB)), 4),
          meanCommunication: round(mean(subdomains.map((s) => s.communication)), 4),
          admissibleKinds: admissibleKinds ?? [],
        });
    }
    return { level: l.id, name: l.name, applied: l.id <= "L3" ? true : applied, summary, detail };
  });
  return {
    tier,
    level,
    complexity: input.complexity,
    levels: records,
    split,
    subdomains,
    graph,
    matrix,
    subtaskCount: total * windows,
    meshNodes: Math.round(totalNodes),
    windows,
  };
}
