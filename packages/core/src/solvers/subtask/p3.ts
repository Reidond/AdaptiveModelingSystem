/**
 * P3 subtask: u_t = (k(x) u_x)_x on the subdomain [a, b], Dirichlet data from the fine-grid
 * reference run (`runP3(…, "reference")`, `referenceNodes` cells), initial data = the three-pulse
 * profile, θ-scheme (Crank–Nicolson + Rannacher start) on a uniform or dyadic-adaptive mesh.
 *
 * Interface data. The reference run records, at every time step, its solution at the nodes of the
 * *coarse* grid (multiples of L/coarseNodes): a table of (coarseNodes + 1) × (steps + 1) numbers
 * (≤ 2 M entries, thinned in time beyond that). Subdomain boundaries are snapped to this grid —
 * identically on both sides of a shared boundary, so neighbouring subtasks see the same trace —
 * and the boundary value at an arbitrary time is the linear interpolation in time of the trace.
 * The reference is computed once per spec and cached (module-level LRU, ≤ 4 entries).
 *
 * Error: RMS_[a,b](u_num − u_ref) / RMS_Ω(u_ref) at t = T, both interpolated linearly onto midpoint
 * quadrature points, with [a, b] the snapped interval.
 */
import type { ModelResult } from "../../control.ts";
import type { ProblemSpecOf } from "../../problems.ts";
import type { DiffusionEngine, Scheme } from "../diffusion.ts";
import { interpOnto } from "../math.ts";
import { P3_FINAL_SERIES, p3Pulse, runP3 } from "../p3.ts";
import { makeProfile } from "../profiles.ts";
import { checkpoint, clockOf, SolverInputError } from "../runtime.ts";
import {
  intervalOf,
  isAdaptiveMethod,
  LruCache,
  meanSquare,
  meanSquareDiff,
  memoryMB,
  midpoints,
  quadratureCount,
  REFERENCE_CACHE_SIZE,
  type SubtaskRequest,
  stableStringify,
  stepOf,
  subtaskResult,
  tauOf,
} from "./common.ts";
import { equalSteps, runDiffusion1D } from "./diffusion1d.ts";

type P3Spec = ProblemSpecOf<"P3">;
type P3Params = P3Spec["params"];

/** Upper bound of the trace table (entries of 8 bytes → 16 MB). */
const MAX_TRACE_ENTRIES = 2_000_000;

export interface P3Reference {
  /** Final profile u(x, T) on the reference nodes. */
  x: Float64Array;
  u: Float64Array;
  /** RMS of the final reference profile over [0, L]. */
  rms: number;
  /** Quadrature density of the error integrals (points over [0, L]). */
  quadraturePoints: number;
  /** Coarse-grid spacing L/coarseNodes and the number of coarse nodes (columns of the trace). */
  coarseStep: number;
  columns: number;
  /** Recorded times (rows) and values, row-major `rows × columns`. */
  times: Float64Array;
  values: Float64Array;
  rows: number;
  /** Wall time of the reference run (ms) and its node-steps. */
  wallMs: number;
  nodeSteps: number;
  steps: number;
}

const referenceCache = new LruCache<P3Reference>(REFERENCE_CACHE_SIZE);

/** The (cached) reference run with boundary traces at the coarse-grid nodes. */
export function referenceP3(spec: P3Spec, ctx: SubtaskRequest["ctx"]): P3Reference {
  const key = stableStringify(spec.params);
  return referenceCache.getOrCreate(key, () => buildReference(spec, ctx));
}

function buildReference(spec: P3Spec, ctx: SubtaskRequest["ctx"]): P3Reference {
  const p: P3Params = spec.params;
  const L = p.length;
  const columns = p.coarseNodes + 1;
  const coarseStep = L / p.coarseNodes;
  const totalRows = p.steps + 1; // the reference is Crank–Nicolson: exactly p.steps steps
  // At least 2 rows (first and last time): a larger floor would let a huge `coarseNodes`
  // allocate rows × columns far beyond MAX_TRACE_ENTRIES (the platform also caps coarseNodes).
  const rowsMax = Math.max(2, Math.floor(MAX_TRACE_ENTRIES / columns));
  const stride = Math.max(1, Math.ceil(totalRows / rowsMax));
  const refCells = p.referenceNodes;
  // Position of each coarse node in reference-cell units (the reference mesh is uniform).
  const i0 = new Int32Array(columns);
  const frac = new Float64Array(columns);
  for (let j = 0; j < columns; j++) {
    const pos = (j * refCells) / p.coarseNodes;
    const i = Math.min(refCells - 1, Math.floor(pos + 1e-9));
    i0[j] = i;
    frac[j] = pos - i;
  }
  // Row 0 is the initial condition; then every `stride`-th step and always the last one.
  const capacity = Math.ceil(totalRows / stride) + 2;
  const values = new Float64Array(capacity * columns);
  const times = new Float64Array(capacity);
  let rows = 1;
  for (let j = 1; j < columns - 1; j++) values[j] = p3Pulse(p, j * coarseStep);
  let stepIndex = 0;
  const record = (t: number, engine: DiffusionEngine): void => {
    stepIndex++;
    const last = t >= p.T - 1e-12 * Math.max(1, p.T);
    if (!last && stepIndex % stride !== 0) return;
    const u = engine.u;
    const row = Math.min(rows, capacity - 1); // (never exceeded: the last row stays the latest)
    const base = row * columns;
    for (let j = 0; j < columns; j++) {
      const i = i0[j] as number;
      const w = frac[j] as number;
      values[base + j] = (1 - w) * (u[i] as number) + w * (u[i + 1] as number);
    }
    times[row] = t;
    rows = row + 1;
  };
  const now = clockOf(ctx);
  const t0 = now();
  const run = runP3(spec, "reference", ctx, { onStep: record });
  const wallMs = Math.max(0, now() - t0);
  const series = run.series.find((s) => s.name === P3_FINAL_SERIES);
  if (!series) throw new Error("P3 reference run produced no final profile");
  const x = Float64Array.from(series.x);
  const u = Float64Array.from(series.y);
  const quadraturePoints = Math.min(16384, Math.max(2000, 2 * p.referenceNodes));
  const rms = Math.sqrt(meanSquare(interpOnto(x, u, midpoints(0, L, quadraturePoints))));
  return {
    x,
    u,
    rms,
    quadraturePoints,
    coarseStep,
    columns,
    times: times.subarray(0, rows),
    values: values.subarray(0, rows * columns),
    rows,
    wallMs,
    nodeSteps: run.scalars.nodeSteps ?? 0,
    steps: run.scalars.Nt ?? 0,
  };
}

/**
 * P3 error of a numeric profile at t = T on the subinterval [a, b] of [0, L]:
 * RMS_[a,b](u_num − u_ref) / RMS_Ω(u_ref), both interpolated linearly onto midpoint quadrature points.
 */
export function relativeErrorP3(
  ref: P3Reference,
  length: number,
  a: number,
  b: number,
  x: Float64Array,
  u: Float64Array,
): { error: number; rms: number } {
  const points = midpoints(a, b, quadratureCount(ref.quadraturePoints, b - a, length));
  const rms = Math.sqrt(meanSquareDiff(interpOnto(x, u, points), interpOnto(ref.x, ref.u, points)));
  // zero reference → absolute RMS; NaN reference/solution → NaN (rejected by the solver wrapper)
  return { error: ref.rms > 0 ? rms / ref.rms : ref.rms === 0 ? rms : Number.NaN, rms };
}

/** Dirichlet datum at coarse node `column`: the reference trace, linear in time. */
export function traceBoundary(ref: P3Reference, column: number): (t: number) => number {
  const { times, values, rows, columns } = ref;
  const at = (r: number): number => values[r * columns + column] as number;
  let k = 0;
  return (t) => {
    if (t <= (times[0] as number)) return at(0);
    if (t >= (times[rows - 1] as number)) return at(rows - 1);
    while (k < rows - 2 && (times[k + 1] as number) < t) k++;
    while (k > 0 && (times[k] as number) > t) k--;
    const t0 = times[k] as number;
    const w = (t - t0) / ((times[k + 1] as number) - t0);
    return (1 - w) * at(k) + w * at(k + 1);
  };
}

function schemeOf(requested: string | undefined, fallback: Scheme): Scheme {
  if (requested === undefined) return fallback;
  if (requested === "leapfrog") {
    throw new SolverInputError("scheme 'leapfrog' is not defined for P3");
  }
  return requested as Scheme;
}

export function solveP3Subtask(spec: P3Spec, req: SubtaskRequest): ModelResult {
  const { ctx, method, subtask } = req;
  const p = spec.params;
  const L = p.length;
  const [loRaw, hiRaw] = intervalOf(subtask, 0, L);

  checkpoint(ctx, 0, "setup");
  const clock = clockOf(ctx);
  const tRef = clock();
  const ref = referenceP3(spec, ctx);
  const referenceMs = Math.max(0, clock() - tRef);

  // Snap the subdomain to the coarse grid (identical on both sides of a shared boundary).
  const jLo = Math.round(loRaw / ref.coarseStep);
  const jHi = Math.round(hiRaw / ref.coarseStep);
  const a = jLo * ref.coarseStep;
  const b = jHi * ref.coarseStep;
  if (jHi <= jLo) {
    // The subdomain is thinner than one coarse cell: after snapping it is empty, its neighbours
    // cover its share of Ω.
    return subtaskResult({
      problem: "P3",
      method,
      subtask,
      reference: "fine-grid",
      wallMs: 0,
      scalars: {
        error: 0,
        area: 0,
        nodes: 0,
        steps: 0,
        nodeSteps: 0,
        memoryMB: 0,
        meshHMin: 0,
        meshHMax: 0,
      },
      meta: { subdomain: [a, a], snapped: true, empty: true, referenceMs },
    });
  }

  const profile = makeProfile({
    profile: p.profile,
    length: L,
    kScale: p.kScale,
    contrast: p.contrast,
    amplitude: p.amplitude,
    seed: p.seed,
    noise: p.noise,
  });
  const adaptive = isAdaptiveMethod(method);
  const hRefCell = L / p.referenceNodes;
  const h = stepOf(req, L / p.coarseNodes);
  const scheme = schemeOf(req.params.scheme, p.scheme);
  const tau = tauOf(req, p.T / p.steps);
  const dt = scheme === "explicit" ? p.T : equalSteps(p.T, tau);

  const run = runDiffusion1D({
    a,
    b,
    conductivity: (x0, x1) => profile.harmonic(x0, x1),
    initial: (x) => {
      const u = new Float64Array(x.length);
      for (let i = 1; i < x.length - 1; i++) u[i] = p3Pulse(p, x[i] as number);
      return u;
    },
    bcLeft: traceBoundary(ref, jLo),
    bcRight: traceBoundary(ref, jHi),
    h,
    ...(adaptive
      ? {
          adaptive: {
            levels: p.adaptive.levels,
            // Resolving finer than the reference mesh would only fit the reference's own error.
            finestFloor: req.params.hMin ?? subtask.params.hMin ?? hRefCell,
            remeshEvery: p.adaptive.remeshEvery,
            splitThreshold: p.adaptive.splitThreshold,
            mergeThreshold: p.adaptive.mergeThreshold,
            kinds: ["gradient", "jump", "flux"] as const,
            ...(ctx.dxController ? { controller: ctx.dxController } : {}),
          },
        }
      : {}),
    t0: 0,
    T: p.T,
    scheme,
    dt,
    cflLimit: p.cflLimit,
    rannacher: scheme === "crank-nicolson",
    ctx,
  });

  checkpoint(ctx, 0.9, "postprocess");
  const { error, rms } = relativeErrorP3(ref, L, a, b, run.engine.x, run.engine.u);

  const { engine, stats } = run;
  checkpoint(ctx, 1, "done");
  return subtaskResult({
    problem: "P3",
    method,
    subtask,
    reference: "fine-grid",
    wallMs: run.wallMs,
    scalars: {
      error,
      area: (b - a) / L,
      nodes: engine.nodes,
      steps: stats.steps,
      nodeSteps: stats.nodeSteps,
      memoryMB: memoryMB(method, stats.nodesMax),
      meshHMin: stats.dxMin,
      meshHMax: stats.dxMax,
      rmsError: rms,
      referenceRms: ref.rms,
      dtMax: stats.dtMax,
      cflMax: stats.cflMax,
      remeshes: stats.remeshes,
    },
    series: [{ name: P3_FINAL_SERIES, x: Array.from(engine.x), y: Array.from(engine.u) }],
    meta: {
      subdomain: [a, b],
      requestedSubdomain: [loRaw, hiRaw],
      snapped: loRaw !== a || hiRaw !== b,
      scheme,
      referenceNodes: p.referenceNodes,
      coarseNodes: p.coarseNodes,
      referenceSteps: ref.steps,
      traceRows: ref.rows,
      // Wall time of looking up / building the reference (0 when cached in this isolate); it is not
      // part of `wallTimeMs`, which times the subdomain solve only.
      referenceMs,
      errorDefinition:
        "RMS_[a,b](u_num − u_ref) / RMS_Ω(u_ref) at t = T, [a, b] snapped to the coarse grid, both interpolated linearly onto midpoint quadrature points",
      grid: run.grid,
    },
  });
}
