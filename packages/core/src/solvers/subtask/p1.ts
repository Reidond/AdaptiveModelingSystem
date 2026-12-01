/**
 * P1 subtask: 1D diffusion u_t = D u_xx on the subdomain [a, b], Dirichlet data u(a,t), u(b,t) from
 * the analytic Gaussian (the reference), initial data = the analytic profile at t₀ (exact dual-cell
 * averages), explicit FDM on a uniform or dyadic-adaptive mesh.
 *
 * Error: for each report time t, error_i(t) = RMS_{[a,b]}(u_num − u_exact) / RMS_Ω(u_exact) with the
 * numeric profile interpolated linearly onto midpoint quadrature points (the "dense grid" idea of
 * `runP1`, with a denser grid); the subtask reports the max over the report times, like `runP1`.
 * The area-weighted L2 aggregation of these maxima is an upper bound of the global max-over-times
 * error (equal when all subdomains peak at the same time); the per-time values are in
 * `meta.errorByTime` for an aggregator that wants the exact figure.
 */
import type { ModelResult } from "../../control.ts";
import type { ProblemSpecOf } from "../../problems.ts";
import { interpOnto } from "../math.ts";
import { analyticP1, checkP1Inputs, initialNodes } from "../p1.ts";
import { checkpoint } from "../runtime.ts";
import {
  epsilonOf,
  intervalOf,
  isAdaptiveMethod,
  meanSquare,
  meanSquareDiff,
  memoryMB,
  midpoints,
  quadratureCount,
  type SubtaskRequest,
  stepOf,
  subtaskResult,
  tauOf,
} from "./common.ts";
import { runDiffusion1D } from "./diffusion1d.ts";

/** Quadrature points over the whole domain (global density of the error integrals). */
const GLOBAL_POINTS = 2000;

export interface Snapshot {
  t: number;
  x: Float64Array;
  u: Float64Array;
}

export interface P1Errors {
  /** max over the report times of RMS_[a,b](u_num − u_exact) / RMS_Ω(u_exact). */
  error: number;
  /** RMS_[a,b] of the error and RMS_Ω of the exact solution at the time of that maximum. */
  rmsError: number;
  referenceRms: number;
  byTime: Record<string, number>;
}

/**
 * P1 error of numeric snapshots on the subinterval [a, b] of the domain (midpoint quadrature,
 * linear interpolation of the numeric profile). Shared by the subtask solver and the whole-problem
 * path of `RealSolver`, so both report the same definition.
 */
export function relativeErrorsP1(
  p: ProblemSpecOf<"P1">["params"],
  a: number,
  b: number,
  snapshots: readonly Snapshot[],
): P1Errors {
  const [dlo, dhi] = p.domain;
  const local = midpoints(a, b, quadratureCount(GLOBAL_POINTS, b - a, dhi - dlo));
  const global = midpoints(dlo, dhi, GLOBAL_POINTS);
  const out: P1Errors = { error: 0, rmsError: 0, referenceRms: 0, byTime: {} };
  for (const snap of snapshots) {
    const exactLocal = Float64Array.from(local, (x) => analyticP1(p.D, x, snap.t));
    const numeric = interpOnto(snap.x, snap.u, local);
    const rms = Math.sqrt(meanSquareDiff(numeric, exactLocal));
    const reference = Math.sqrt(
      meanSquare(Float64Array.from(global, (x) => analyticP1(p.D, x, snap.t))),
    );
    // A zero reference falls back to the absolute RMS; a NaN reference/solution is not "no error":
    // it propagates (NaN is sticky below) and the solver wrapper rejects the result.
    const e = reference > 0 ? rms / reference : reference === 0 ? rms : Number.NaN;
    out.byTime[String(snap.t)] = e;
    if (!Number.isFinite(e) || e >= out.error) {
      out.error = e;
      out.rmsError = rms;
      out.referenceRms = reference;
    }
  }
  return out;
}

export function solveP1Subtask(spec: ProblemSpecOf<"P1">, req: SubtaskRequest): ModelResult {
  const { ctx, method, subtask } = req;
  const p = spec.params;
  const times = checkP1Inputs(p);
  const [dlo, dhi] = p.domain;
  const [a, b] = intervalOf(subtask, dlo, dhi);
  const { D, t0 } = p;
  const adaptive = isAdaptiveMethod(method);
  const hMaxParam = req.params.hMax ?? subtask.params.hMax ?? p.adaptive.hMax;
  const hMinParam = req.params.hMin ?? subtask.params.hMin ?? p.adaptive.hMin;
  const h = Math.min(stepOf(req, p.uniform.h), adaptive ? hMaxParam : Number.POSITIVE_INFINITY);
  const dt = tauOf(req, p.uniform.dt);
  const tEnd = times[times.length - 1] as number;

  checkpoint(ctx, 0, "setup");
  const snapshots: Snapshot[] = [];
  const run = runDiffusion1D({
    a,
    b,
    conductivity: () => D,
    initial: (x) => initialNodes(D, t0, x),
    bcLeft: (t) => analyticP1(D, a, t),
    bcRight: (t) => analyticP1(D, b, t),
    h,
    ...(adaptive
      ? {
          adaptive: {
            levels: Math.max(1, Math.round(Math.log2(p.adaptive.hMax / p.adaptive.hMin))),
            finestFloor: hMinParam,
            remeshEvery: p.adaptive.remeshEvery,
            splitThreshold: p.adaptive.splitThreshold,
            mergeThreshold: p.adaptive.mergeThreshold,
            kinds: ["gradient", "jump"] as const,
          },
        }
      : {}),
    t0,
    T: tEnd,
    scheme: "explicit",
    dt,
    cflLimit: 0.45,
    snapshots: times,
    onSnapshot: (t, e) =>
      snapshots.push({ t, x: Float64Array.from(e.x), u: Float64Array.from(e.u) }),
    ctx,
  });

  checkpoint(ctx, 0.9, "postprocess");
  const errors = relativeErrorsP1(p, a, b, snapshots);
  const series: ModelResult["series"] = snapshots.map((snap) => ({
    name: `numeric (t=${snap.t})`,
    x: Array.from(snap.x),
    y: Array.from(snap.u),
    unit: { x: "x", y: "u" },
  }));

  const { engine, stats } = run;
  checkpoint(ctx, 1, "done");
  return subtaskResult({
    problem: "P1",
    method,
    subtask,
    reference: "analytic",
    wallMs: run.wallMs,
    scalars: {
      error: errors.error,
      area: (b - a) / (dhi - dlo),
      nodes: engine.nodes,
      steps: stats.steps,
      nodeSteps: stats.nodeSteps,
      memoryMB: memoryMB(method, stats.nodesMax),
      meshHMin: stats.dxMin,
      meshHMax: stats.dxMax,
      rmsError: errors.rmsError,
      referenceRms: errors.referenceRms,
      dtMax: stats.dtMax,
      cflMax: stats.cflMax,
      remeshes: stats.remeshes,
    },
    series,
    meta: {
      subdomain: [a, b],
      scheme: "explicit",
      epsilon: epsilonOf(req, spec),
      errorByTime: errors.byTime,
      times,
      errorDefinition:
        "max over report times of RMS_[a,b](u_num − u_exact) / RMS_Ω(u_exact), numeric interpolated linearly onto midpoint quadrature points",
      grid: run.grid,
    },
  });
}
