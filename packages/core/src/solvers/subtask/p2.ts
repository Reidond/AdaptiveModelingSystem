/**
 * P2 subtask: 1D diffusion u_t = D u_xx on the subdomain [a, b] ⊂ [0, 1], Dirichlet data u(a,t),
 * u(b,t) from the spectral (Fourier sine-series) solution, initial data = the Gaussian bump.
 * θ-scheme (Crank–Nicolson by default) on a uniform or dyadic-adaptive mesh.
 *
 * Error: RMS_[a,b](u_num − u_spectral) / RMS_Ω(u_spectral) at t = T, numeric interpolated linearly
 * onto midpoint quadrature points (as in `runP2`, which uses a dense grid).
 */
import type { ModelResult } from "../../control.ts";
import type { ProblemSpecOf } from "../../problems.ts";
import { interpOnto } from "../math.ts";
import { spectralP2 } from "../p2.ts";
import { checkpoint, SolverInputError } from "../runtime.ts";
import {
  epsilonOf,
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

const GLOBAL_POINTS = 2000;

type P2Params = ProblemSpecOf<"P2">["params"];

export interface P2Reference {
  at: (x: Float64Array, t: number) => Float64Array;
  modes: number;
  /** RMS of the spectral solution over Ω at t = T. */
  rms: number;
}

const referenceCache = new LruCache<P2Reference>(REFERENCE_CACHE_SIZE);

export function referenceP2(p: P2Params): P2Reference {
  const key = stableStringify({ D: p.D, c: p.bump.center, w: p.bump.width, T: p.T });
  return referenceCache.getOrCreate(key, () => {
    const spectral = spectralP2(p.D, p.bump.center, p.bump.width);
    const values = spectral.at(midpoints(0, 1, GLOBAL_POINTS), p.T);
    return { at: spectral.at, modes: spectral.modes, rms: Math.sqrt(meanSquare(values)) };
  });
}

/**
 * P2 error of a numeric profile at t = T on the subinterval [a, b]: RMS_[a,b](u_num − u_spectral) /
 * RMS_Ω(u_spectral) (midpoint quadrature, linear interpolation of the numeric profile).
 */
export function relativeErrorP2(
  p: P2Params,
  a: number,
  b: number,
  x: Float64Array,
  u: Float64Array,
): { error: number; rms: number } {
  const reference = referenceP2(p);
  const [dlo, dhi] = p.domain;
  const local = midpoints(a, b, quadratureCount(GLOBAL_POINTS, b - a, dhi - dlo));
  const rms = Math.sqrt(meanSquareDiff(interpOnto(x, u, local), reference.at(local, p.T)));
  // zero reference → absolute RMS; NaN reference/solution → NaN (rejected by the solver wrapper)
  return {
    error: reference.rms > 0 ? rms / reference.rms : reference.rms === 0 ? rms : Number.NaN,
    rms,
  };
}

export function solveP2Subtask(spec: ProblemSpecOf<"P2">, req: SubtaskRequest): ModelResult {
  const { ctx, method, subtask } = req;
  const p = spec.params;
  const [dlo, dhi] = p.domain;
  if (dlo !== 0 || dhi !== 1) {
    throw new SolverInputError("P2 supports the domain [0, 1] only (spectral reference)");
  }
  const [a, b] = intervalOf(subtask, dlo, dhi);
  const adaptive = isAdaptiveMethod(method);
  const hMaxParam = req.params.hMax ?? subtask.params.hMax ?? p.hMax;
  const hMinParam = req.params.hMin ?? subtask.params.hMin ?? p.hMin;
  const h = Math.min(
    stepOf(req, p.uniformSteps[0] ?? 0.01),
    adaptive ? hMaxParam : Number.POSITIVE_INFINITY,
  );
  const scheme =
    req.params.scheme === undefined || req.params.scheme === "leapfrog"
      ? p.scheme
      : req.params.scheme;
  const dt0 = tauOf(req, p.dt);
  const dt = scheme === "explicit" ? dt0 : equalSteps(p.T, dt0);

  checkpoint(ctx, 0, "setup");
  const reference = referenceP2(p);
  const run = runDiffusion1D({
    a,
    b,
    conductivity: () => p.D,
    initial: (x) => {
      const u = new Float64Array(x.length);
      for (let i = 1; i < x.length - 1; i++) {
        u[i] = Math.exp(-(((x[i] as number) - p.bump.center) ** 2) / (2 * p.bump.width ** 2));
      }
      return u;
    },
    bcLeft: (t) => reference.at(Float64Array.of(a), t)[0] as number,
    bcRight: (t) => reference.at(Float64Array.of(b), t)[0] as number,
    h,
    ...(adaptive
      ? {
          adaptive: {
            levels: Math.max(1, Math.round(Math.log2(p.hMax / p.hMin))),
            finestFloor: hMinParam,
            remeshEvery: p.remeshEvery,
            splitThreshold: p.splitThreshold,
            mergeThreshold: p.mergeThreshold,
            kinds: ["gradient", "jump"] as const,
          },
        }
      : {}),
    t0: 0,
    T: p.T,
    scheme,
    dt,
    cflLimit: 0.45,
    ctx,
  });

  checkpoint(ctx, 0.9, "postprocess");
  const { error, rms } = relativeErrorP2(p, a, b, run.engine.x, run.engine.u);

  const { engine, stats } = run;
  checkpoint(ctx, 1, "done");
  return subtaskResult({
    problem: "P2",
    method,
    subtask,
    reference: "spectral",
    wallMs: run.wallMs,
    scalars: {
      error,
      area: (b - a) / (dhi - dlo),
      nodes: engine.nodes,
      steps: stats.steps,
      nodeSteps: stats.nodeSteps,
      memoryMB: memoryMB(method, stats.nodesMax),
      meshHMin: stats.dxMin,
      meshHMax: stats.dxMax,
      rmsError: rms,
      referenceRms: reference.rms,
      dtMax: stats.dtMax,
      remeshes: stats.remeshes,
    },
    series: [
      {
        name: `numeric (t=${p.T})`,
        x: Array.from(engine.x),
        y: Array.from(engine.u),
        unit: { x: "x", y: "u" },
      },
    ],
    meta: {
      subdomain: [a, b],
      scheme,
      epsilon: epsilonOf(req, spec),
      spectralModes: reference.modes,
      errorDefinition:
        "RMS_[a,b](u_num − u_spectral) / RMS_Ω(u_spectral) at t = T, numeric interpolated linearly onto midpoint quadrature points",
      grid: run.grid,
    },
  });
}
