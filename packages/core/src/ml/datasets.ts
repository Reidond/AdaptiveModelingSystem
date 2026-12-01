/**
 * Training datasets built from **real solver runs** (M2a solvers P1–P4) and from knowledge-base
 * records (SPEC §5.1, §5.3).
 *
 * Predictor samples: randomised tasks × candidate strategies mirroring the Decision Engine's
 * StrategyGenerator (mesh step h = h_ref·2^j for FDM, hMin/hMax for AdaptiveFDM) → the task
 * features X' (see `predictorInputs`) and the measured outcome:
 *   error  — relative L2 error against the analytic / spectral / reference solution (fraction);
 *   nodes  — final-time node count of the run;
 *   timeMs — work-based time `nodeSteps · c + c₀` (see {@link WORK_MS}): the Workers clock does not
 *            advance during CPU work, so wall time cannot be measured in the training Workflow; the
 *            constants were calibrated against measured Node wall times (DEVIATIONS.md).
 *
 * Scheduler samples: subtasks (sub-domain runs of the same solvers) with the *heuristic* cost
 * estimate of the decomposition module and the measured work; the target is the correction ratio
 * `log₁₀(work / estimate)`, so the learned cost model stays unit-free (used as `estimate·ratio`).
 */
import type { KnowledgeRecord } from "../control.ts";
import type { TaskFeatures } from "../domain.ts";
import {
  buildProblemModel,
  featuresAtStep,
  hReference,
  type ProblemModel,
} from "../intelligence/analyzer.ts";
import { METHOD_PROFILES } from "../intelligence/methods.ts";
import { levelParallelism, parallelSpeedup, strategyUnits } from "../intelligence/predictor.ts";
import { type ProblemSpec, type ProblemSpecInput, ProblemSpecSchema } from "../problems.ts";
import { solveProblem } from "../solvers/index.ts";
import { compareP3, runP3 } from "../solvers/p3.ts";
import type { RunOverrides, Variant } from "../solvers/types.ts";
import type { Strategy, Subtask } from "../strategy.ts";
import { type Dataset, DatasetBuilder } from "./dataset.ts";
import {
  PREDICTOR_INPUT_NAMES,
  PREDICTOR_METHODS,
  PREDICTOR_OUTPUT_NAMES,
  predictorInputs,
} from "./predictor.ts";
import { Rng } from "./rng.ts";

/** ms per node-step (and fixed overhead) of the work-based time model, per kernel and variant. */
export const WORK_MS = {
  diffusion: { uniform: 1.6e-5, adaptive: 2.5e-5, overhead: 0.05 },
  wave: { uniform: 6e-6, adaptive: 3.7e-5, overhead: 0.05 },
} as const;

export function workMs(
  problem: ProblemSpec["problem"],
  adaptive: boolean,
  nodeSteps: number,
): number {
  const k = problem === "P4" ? WORK_MS.wave : WORK_MS.diffusion;
  return nodeSteps * (adaptive ? k.adaptive : k.uniform) + k.overhead;
}

const EDGE_CPU = [
  {
    id: "edge-cpu",
    kind: "edge-cpu" as const,
    capacity: 1,
    relativeSpeed: 1,
    available: true,
    simulated: false,
  },
];

const clampPos = (x: number): number => Math.max(x, 1e-9);

// ───────────────────────────── task sampling ─────────────────────────────

type GenProblem = "P1" | "P2" | "P3" | "P4";
const PROBLEM_WEIGHTS: ReadonlyArray<[GenProblem, number]> = [
  ["P1", 0.2],
  ["P2", 0.2],
  ["P3", 0.45],
  ["P4", 0.15],
];

function pickProblem(rng: Rng): GenProblem {
  const u = rng.next();
  let acc = 0;
  for (const [p, w] of PROBLEM_WEIGHTS) {
    acc += w;
    if (u < acc) return p;
  }
  return "P3";
}

function sampleSpecInput(rng: Rng, problem: GenProblem): ProblemSpecInput {
  const tolerance = rng.logUniform(1e-4, 3e-2);
  switch (problem) {
    case "P1":
      return { problem, tolerance, params: { D: rng.logUniform(0.003, 0.03) } };
    case "P2":
      return {
        problem,
        tolerance,
        params: {
          D: rng.logUniform(0.005, 0.03),
          T: rng.uniform(0.05, 0.2),
          bump: { center: rng.uniform(0.35, 0.65), width: rng.uniform(0.04, 0.15) },
        },
      };
    case "P3": {
      const profile = rng.pick(["A", "B", "C", "D"] as const);
      return {
        problem,
        tolerance,
        params: {
          profile,
          contrast: rng.logUniform(3, 100),
          amplitude: rng.uniform(0.2, 0.95),
          seed: 1 + rng.int(10000),
          kScale: rng.logUniform(2e-6, 2e-5),
          noise: { sigma: rng.uniform(0.3, 1.2) },
          pulse: { width: rng.uniform(0.003, 0.012) },
          steps: 100 * (1 + rng.int(10)),
        },
      };
    }
    default:
      return {
        problem,
        tolerance,
        params: {
          c: rng.uniform(0.3, 1.2),
          gamma: rng.uniform(0.2, 1.5),
          Ly: rng.uniform(0.7, 1.4),
          mode: { m: 1 + rng.int(2), n: 1 + rng.int(2) },
        },
      };
  }
}

// ───────────────────────────── one candidate run ─────────────────────────────

interface Outcome {
  strategy: Strategy;
  features: TaskFeatures;
  error: number;
  nodes: number;
  nodeSteps: number;
}

function strategyOf(
  method: "FDM" | "AdaptiveFDM",
  spec: ProblemSpec,
  params: { h: number; tau?: number; hMin?: number; hMax?: number; epsilon?: number },
): Strategy {
  return {
    method,
    params: {
      h: params.h,
      ...(params.tau === undefined ? {} : { tau: params.tau }),
      ...(params.hMin === undefined ? {} : { hMin: params.hMin }),
      ...(params.hMax === undefined ? {} : { hMax: params.hMax }),
      epsilon: params.epsilon ?? spec.tolerance,
      r: 1,
    },
    level: "L3",
    resources: EDGE_CPU,
    source: "heuristic",
  };
}

/** Number of candidates run per task is small and fixed per problem (see below). */
async function candidatesFor(spec: ProblemSpec, model: ProblemModel, rng: Rng): Promise<Outcome[]> {
  const out: Outcome[] = [];
  const href = hReference(model);
  const ctx = {};
  const record = (
    strategy: Strategy,
    h: number,
    error: number,
    scalars: Record<string, number>,
  ): void => {
    const features = {
      ...featuresAtStep(model, h),
      accuracyTarget: spec.tolerance,
    };
    out.push({
      strategy,
      features,
      error: clampPos(error),
      nodes: Math.max(1, (scalars.nodes as number) ?? 1),
      nodeSteps: Math.max(1, (scalars.nodeSteps as number) ?? 1),
    });
  };

  if (spec.problem === "P1") {
    for (const mult of [1, 2, 4, 8]) {
      const h = href * mult;
      const tau = model.tau(h);
      const o: RunOverrides = { h, ...(tau === undefined ? {} : { tau }) };
      const { result } = await solveProblem(spec, { variant: "uniform", overrides: o }, ctx);
      record(
        strategyOf("FDM", spec, { h, tau }),
        h,
        (result.scalars.relativeL2Percent as number) / 100,
        result.scalars,
      );
    }
    for (const [hMax, levels] of [
      [0.04, 2],
      [0.08, 3],
      [0.16, 3],
    ] as const) {
      const hMin = hMax / 2 ** levels;
      const { result } = await solveProblem(
        spec,
        { variant: "adaptive", overrides: { hMin, hMax } },
        ctx,
      );
      record(
        strategyOf("AdaptiveFDM", spec, { h: hMax, hMin, hMax }),
        hMax,
        (result.scalars.relativeL2Percent as number) / 100,
        result.scalars,
      );
    }
  } else if (spec.problem === "P2") {
    for (const h of [0.0125, 0.025, 0.05, 0.1]) {
      const tau = model.tau(h);
      const { result } = await solveProblem(
        spec,
        { variant: "uniform", overrides: { h, ...(tau ? { tau } : {}) } },
        ctx,
      );
      record(
        strategyOf("FDM", spec, { h, tau }),
        h,
        (result.scalars.relativeL2Percent as number) / 100,
        result.scalars,
      );
    }
    for (const [hMin, hMax] of [
      [0.005, 0.05],
      [0.01, 0.1],
      [0.0125, 0.1],
    ] as const) {
      const { result } = await solveProblem(
        spec,
        { variant: "adaptive", overrides: { hMin, hMax } },
        ctx,
      );
      record(
        strategyOf("AdaptiveFDM", spec, { h: hMax, hMin, hMax }),
        hMax,
        (result.scalars.relativeL2Percent as number) / 100,
        result.scalars,
      );
    }
  } else if (spec.problem === "P3") {
    const L = spec.params.length;
    const reference = runP3(spec, "reference", ctx);
    const run = (variant: Variant, o: RunOverrides) => {
      const r = runP3(spec, variant, ctx, o);
      return { r, e: compareP3(reference, r).l2Percent / 100 };
    };
    const mults = [4, 8, 16, 32].filter(() => rng.next() < 0.85);
    for (const mult of mults.length ? mults : [8]) {
      const h = href * mult;
      const { r, e } = run("uniform", { h });
      record(
        strategyOf("FDM", spec, { h, tau: spec.params.T / spec.params.steps }),
        h,
        e,
        r.scalars,
      );
    }
    for (const [cells, levels] of [
      [64, 3],
      [128, 3],
      [256, 2],
      [256, 3],
    ] as const) {
      if (rng.next() > 0.8) continue;
      const hMax = L / cells;
      const hMin = hMax / 2 ** levels;
      const { r, e } = run("adaptive", { hMin, hMax });
      record(
        strategyOf("AdaptiveFDM", spec, {
          h: hMax,
          tau: spec.params.T / spec.params.steps,
          hMin,
          hMax,
        }),
        hMax,
        e,
        r.scalars,
      );
    }
  } else if (spec.problem === "P4") {
    for (const grid of [16, 24, 32, 48, 64]) {
      const s2 = ProblemSpecSchema.parse({
        ...spec,
        params: { ...spec.params, grid },
      }) as ProblemSpec;
      const m2 = buildProblemModel(s2);
      const h = hReference(m2);
      const tau = m2.tau(h);
      const { result } = await solveProblem(s2, { variant: "uniform" }, ctx);
      const features = { ...featuresAtStep(m2, h), accuracyTarget: spec.tolerance };
      out.push({
        strategy: strategyOf("FDM", spec, { h, tau }),
        features,
        error: clampPos((result.scalars.maxRelativeErrorPercent as number) / 100),
        nodes: Math.max(1, result.scalars.nodes as number),
        nodeSteps: Math.max(1, result.scalars.nodeSteps as number),
      });
    }
    for (const eps of [1e-2, 1e-3, 1e-4]) {
      const { result } = await solveProblem(
        spec,
        { variant: "adaptive", overrides: { epsilon: eps } },
        ctx,
      );
      const h = href;
      out.push({
        strategy: strategyOf("AdaptiveFDM", spec, { h, tau: model.tau(h), epsilon: eps }),
        features: { ...featuresAtStep(model, h), accuracyTarget: eps },
        error: clampPos((result.scalars.maxRelativeErrorPercent as number) / 100),
        nodes: Math.max(1, result.scalars.nodes as number),
        nodeSteps: Math.max(1, result.scalars.nodeSteps as number),
      });
    }
  }
  return out;
}

// ───────────────────────────── predictor dataset ─────────────────────────────

export const PREDICTOR_TRANSFORM: Array<"log10" | "none"> = ["log10", "log10", "log10"];

export function newPredictorBuilder(meta: Record<string, unknown> = {}): DatasetBuilder {
  return new DatasetBuilder(
    [...PREDICTOR_INPUT_NAMES],
    [...PREDICTOR_OUTPUT_NAMES],
    PREDICTOR_TRANSFORM,
    {
      generator: "solver-runs",
      timeModel: WORK_MS,
      ...meta,
    },
  );
}

/**
 * One batch of predictor samples: `tasks` randomised tasks (P1–P4) × candidate strategies, each run
 * on the real solvers. Deterministic for (seed, batch); batches are independent, so a Workflow can
 * fan them out.
 */
export async function generatePredictorBatch(
  seed: number,
  batch: number,
  tasks: number,
): Promise<Dataset> {
  const rng = new Rng((seed * 7919 + batch * 104729 + 13) >>> 0);
  const builder = newPredictorBuilder({ seed, batch, tasks });
  for (let t = 0; t < tasks; t++) {
    const problem = pickProblem(rng);
    const spec = ProblemSpecSchema.parse(sampleSpecInput(rng, problem)) as ProblemSpec;
    const model = buildProblemModel(spec);
    const outcomes = await candidatesFor(spec, model, rng);
    for (const o of outcomes) {
      const adaptive = o.strategy.method === "AdaptiveFDM";
      const timeMs = workMs(spec.problem, adaptive, o.nodeSteps);
      builder.add(predictorInputs(o.features, o.strategy), [
        Math.log10(timeMs),
        Math.log10(o.error),
        Math.log10(o.nodes),
      ]);
    }
  }
  return builder.build();
}

// ───────────────────────────── knowledge base → samples ─────────────────────────────

/**
 * Turns knowledge-base records K = (X, S, Z, E) into predictor samples (retraining, SPEC §3.8/§5.1).
 *
 * The predictor's time target is the *sequential single-unit* time (inference divides it by the
 * parallel speed-up of the strategy), but `E.timeMs` of a KB record is the parallel makespan. So the
 * makespan is converted back with the same speed-up model the predictor applies —
 * `sequential = makespan · parallelSpeedup(units, levelParallelism)` — which makes the round trip
 * consistent (exact for one unit; model-based otherwise, since K stores no schedule). N is recomputed
 * for the strategy's mesh step ({@link recordFeaturesAtStep}). Error comes
 * from E, the node count from Z (`nodes` / `nodesMean`, else N). Only the finite-difference family the
 * predictor covers is used; records with non-finite or non-positive numbers are skipped.
 */
/**
 * Domain extent of the standard specs, per problem (P1 [−1, 1], P2/P3 [0, 1], P4/P6 unit square):
 * what K needs to turn its strategy step h into the node count of that mesh.
 */
const STANDARD_EXTENT: Readonly<Record<string, number>> = { P1: 2, P2: 1, P3: 1, P4: 1, P6: 1 };

/**
 * K stores `features = model.features` (N of the *reference* mesh), whereas synthetic samples and the
 * Decision Engine use `featuresAtStep(model, h)` (N of the mesh of the strategy's step h). Recomputes
 * that N from the record's strategy step: `N(h) = (⌊L/h⌋ + 1)^d`, L the standard domain extent of the
 * problem (K has no domain; records of non-default domains are only approximately normalised).
 */
export function recordFeaturesAtStep(r: KnowledgeRecord): TaskFeatures {
  const h = r.strategy.params.h;
  const extent = STANDARD_EXTENT[r.problem];
  if (h === undefined || !(h > 0) || extent === undefined) return r.features;
  const d = r.features.dimension ?? 1;
  const perAxis = Math.floor(extent / h + 1e-9) + 1;
  return { ...r.features, N: Math.max(1, Math.round(perAxis ** d)) };
}

export function knowledgeRecordsToDataset(records: readonly KnowledgeRecord[]): Dataset {
  const builder = newPredictorBuilder({
    generator: "knowledge-base",
    records: records.length,
    timeTarget: "makespan × parallel speed-up (sequential convention)",
  });
  for (const r of records) {
    if (!(PREDICTOR_METHODS as readonly string[]).includes(r.strategy.method)) continue;
    const speedup = parallelSpeedup(strategyUnits(r.strategy), levelParallelism(r.strategy.level));
    const time = r.efficiency.timeMs * speedup;
    const error = r.efficiency.error;
    const scalars = r.result.scalars;
    const nodes = scalars.nodes ?? scalars.nodesMean ?? r.features.N;
    if (!(time > 0) || !(error > 0) || !(nodes > 0)) continue;
    builder.add(predictorInputs(recordFeaturesAtStep(r), r.strategy), [
      Math.log10(time),
      Math.log10(error),
      Math.log10(nodes),
    ]);
  }
  return builder.build();
}

// ───────────────────────────── scheduler cost dataset ─────────────────────────────

export const COST_INPUT_NAMES = [
  "isAdaptive",
  "log10MemoryPerCost",
  "hasMemory",
  "communication",
  "parallelizable",
  "log10h",
  "log10tau",
  "hasTau",
  "log10Extent",
  "dimension",
  "log10Epsilon",
  "log2AdaptiveRange",
] as const;

const log10 = (x: number): number => Math.log10(Math.max(x, 1e-300));

/** Scale-free features of a subtask (the CostModel interface only sees the `Subtask`). */
export function costInputs(s: Subtask): number[] {
  const adaptive = s.method === "AdaptiveFDM" || s.method === "AdaptiveFEM";
  const extent = s.subdomain?.length
    ? s.subdomain.reduce((a, [lo, hi]) => a * Math.max(hi - lo, 1e-9), 1)
    : 1;
  const hasRange = s.params.hMin !== undefined && s.params.hMax !== undefined;
  return [
    adaptive ? 1 : 0,
    s.memoryMB !== undefined && s.cost > 0 ? log10(s.memoryMB / s.cost) : 0,
    s.memoryMB !== undefined ? 1 : 0,
    s.communication ?? 0,
    s.parallelizable ? 1 : 0,
    s.params.h !== undefined ? log10(s.params.h) : 0,
    s.params.tau !== undefined ? log10(s.params.tau) : 0,
    s.params.tau !== undefined ? 1 : 0,
    log10(extent),
    (s.subdomain?.length ?? 1) / 3,
    log10(s.params.epsilon),
    hasRange ? Math.log2((s.params.hMax as number) / (s.params.hMin as number)) : 0,
  ];
}

export function newCostBuilder(meta: Record<string, unknown> = {}): DatasetBuilder {
  return new DatasetBuilder([...COST_INPUT_NAMES], ["workOverEstimate"], ["log10"], {
    generator: "subdomain-solver-runs",
    timeModel: WORK_MS,
    ...meta,
  });
}

/**
 * Scheduler samples: sub-domain runs of P2/P3 (the domain split into k pieces, each solved by the
 * real solver with its own mesh); features of the resulting `Subtask` (heuristic cost estimate of
 * the decomposition module, memory, communication, Θ) against the measured work.
 */
export async function generateCostBatch(
  seed: number,
  batch: number,
  count: number,
): Promise<Dataset> {
  const rng = new Rng((seed * 6151 + batch * 92821 + 29) >>> 0);
  const builder = newCostBuilder({ seed, batch, count });
  /** Per row: time steps the solver ran vs. the steps the heuristic estimate assumes (provenance). */
  const runSteps: number[] = [];
  const estimateSteps: number[] = [];
  for (let i = 0; i < count; i++) {
    const adaptive = rng.next() < 0.5;
    const isP3 = rng.next() < 0.7;
    // P2 always runs on [0, 1] (its mesh builder is fixed to the unit interval); P3 on k sub-intervals.
    const k = isP3 ? rng.pick([1, 2, 4, 8, 16]) : 1;
    const piece = 1 / k;
    const contrast = rng.logUniform(3, 100);
    let params: Record<string, unknown>;
    let h: number;
    let hMin: number | undefined;
    let hMax: number | undefined;
    if (isP3) {
      params = {
        profile: rng.pick(["A", "B", "C", "D"]),
        contrast,
        length: piece,
        kScale: rng.logUniform(2e-6, 2e-5) * piece * piece,
        seed: 1 + rng.int(1000),
        pulse: { width: rng.uniform(0.003, 0.012) * piece },
      };
      h = piece / rng.pick([32, 64, 128, 256, 512]);
      if (adaptive) {
        hMax = piece / rng.pick([16, 32, 64]);
        hMin = hMax / 2 ** rng.pick([2, 3]);
      }
    } else {
      params = { D: rng.logUniform(0.005, 0.03), T: rng.uniform(0.05, 0.2) };
      h = rng.pick([0.0125, 0.025, 0.05, 0.1]);
      if (adaptive) {
        hMin = rng.pick([0.005, 0.01]);
        hMax = rng.pick([0.05, 0.1]);
      }
    }
    const problem = isP3 ? "P3" : "P2";
    const nominalH = adaptive ? (hMax as number) : h;
    // One τ for estimate *and* run: the Decision Engine's τ(h) of the nominal step.
    const model0 = buildProblemModel(ProblemSpecSchema.parse({ problem, params }) as ProblemSpec);
    const tau = model0.tau(nominalH);
    const nominalSteps =
      model0.timeDependent && tau !== undefined ? Math.max(1, model0.horizon / tau) : 1;
    // P3 (implicit, shared grid) takes its step from `steps`; P2 takes `tau` as an override.
    const spec = ProblemSpecSchema.parse({
      problem,
      params: isP3 ? { ...params, steps: Math.max(1, Math.round(nominalSteps)) } : params,
    }) as ProblemSpec;
    const runOverrides: RunOverrides = adaptive ? { hMin, hMax } : { h };
    if (!isP3 && tau !== undefined) runOverrides.tau = tau;
    const variant: Variant = adaptive ? "adaptive" : "uniform";
    const { result } = await solveProblem(
      spec,
      { variant, compare: false, overrides: runOverrides },
      {},
    );
    const nodeSteps = Math.max(1, result.scalars.nodeSteps as number);
    const actual = workMs(spec.problem, adaptive, nodeSteps);
    const method = adaptive ? "AdaptiveFDM" : "FDM";
    const profile = METHOD_PROFILES[method];
    const model = buildProblemModel(spec);
    // The decomposition module's estimate, over the extent of *this* subdomain (decomposition.ts: nodesIn(bounds, h)).
    const nodes = Math.max(2, Math.floor(piece / nominalH + 1e-9) + 1);
    const cost =
      nodes *
      nominalSteps *
      profile.nodeStepMs *
      (1 + 0.5 * model.features.nu + 0.3 * model.features.H);
    const subtask: Subtask = {
      id: `S-${batch}-${i}`,
      subdomain: [[0, piece]],
      method,
      params: {
        h: nominalH,
        epsilon: spec.tolerance,
        r: 1,
        ...(tau === undefined ? {} : { tau }),
        ...(hMin === undefined || hMax === undefined ? {} : { hMin, hMax }),
      },
      cost,
      memoryMB: (nodes * profile.bytesPerNode) / 1e6,
      parallelizable: true,
      communication: Math.min(1, Math.max(0, 2 / nodes)),
    };
    const before = builder.size;
    builder.add(costInputs(subtask), [Math.log10(actual / cost)]);
    if (builder.size > before) {
      runSteps.push((result.scalars.Nt ?? result.scalars.steps) as number);
      estimateSteps.push(nominalSteps);
    }
  }
  const data = builder.build();
  data.meta = { ...data.meta, diagnostics: { runSteps, estimateSteps } };
  return data;
}
