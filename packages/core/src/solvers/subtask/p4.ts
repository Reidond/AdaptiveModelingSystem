/**
 * P4 subtask: 2D damped wave  u_tt + γ u_t = c² Δu  on the sub-box [x₀,x₁]×[y₀,y₁], explicit
 * leapfrog with the damping term centred, Dirichlet data on the box boundary taken from the
 * analytic modal solution u = φ(x,y)·T(t) (φ the initial mode, T(t) = `analyticAmplitudeP4`), which
 * also provides the initial data (u⁰ = φ, u_t(0) = 0).
 *
 * Methods: `FDM` / `FDTD` run one grid of spacing h; `AdaptiveFDM` is the grid-selection analogue of
 * `runP4`'s adaptive variant — start at the subtask's grid, double it until the Richardson estimate
 * (u_fine − u_coarse on the common nodes)/3 drops below ε (relative to RMS_Ω(u_ref)); the cost of
 * every trial grid is included.
 *
 * Error: RMS_box(u_num − a(T)·φ) / RMS_Ω(a(T)·φ) for the field at the last report time T (trapezoid
 * rule on the nodes; RMS_Ω(a(T)·φ) = |a(T)|/2 exactly). The denominator is floored at
 * `AMPLITUDE_FLOOR`/2 so a zero crossing of the damped amplitude cannot make the norm blow up.
 */
import type { ModelResult } from "../../control.ts";
import type { ProblemSpecOf } from "../../problems.ts";
import { analyticAmplitudeP4, type P4Params } from "../p4.ts";
import { assertWork, checkpoint, clockOf } from "../runtime.ts";
import {
  boxOf,
  epsilonOf,
  isAdaptiveMethod,
  memoryMB,
  type SubtaskRequest,
  stepOf,
  subtaskResult,
} from "./common.ts";

/** Floor of |a(T)| in the error normalisation. */
export const AMPLITUDE_FLOOR = 1e-3;
/** Upper bound of the grid-selection trials (nodes of the finest grid). */
const MAX_TRIAL_NODES = 1_000_000;

export interface BoxRun {
  nx: number;
  ny: number;
  hx: number;
  hy: number;
  dt: number;
  steps: number;
  nodeSteps: number;
  courantNumber: number;
  /** u at the last report time, `(ny+1) × (nx+1)` row-major. */
  field: Float64Array;
}

export interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Leapfrog on a sub-box with analytic boundary data; `dtMax` caps the step (default: courant·CFL). */
export function leapfrogBox(
  p: P4Params,
  box: Box,
  nx: number,
  ny: number,
  dtMax: number,
  times: readonly number[],
  ctx: SubtaskRequest["ctx"],
): BoxRun {
  const hx = (box.x1 - box.x0) / nx;
  const hy = (box.y1 - box.y0) / ny;
  const dtCfl = 1 / (p.c * Math.sqrt(1 / (hx * hx) + 1 / (hy * hy)));
  // Same rule as the whole-problem run: the largest stable step (≤ dtMax) that divides the last
  // report time into whole steps; the subtask only reports the field at that last time.
  const lastTime = Math.max(...times);
  const dt =
    lastTime / Math.max(1, Math.ceil(lastTime / Math.min(p.courant * dtCfl, dtMax) - 1e-9));
  const stride = nx + 1;
  const size = stride * (ny + 1);
  assertWork(ctx, size * Math.max(1, Math.round(lastTime / dt)), "the sub-box leapfrog march");
  const sx = new Float64Array(nx + 1);
  const sy = new Float64Array(ny + 1);
  for (let i = 0; i <= nx; i++) sx[i] = Math.sin((p.mode.m * Math.PI * (box.x0 + i * hx)) / p.Lx);
  for (let j = 0; j <= ny; j++) sy[j] = Math.sin((p.mode.n * Math.PI * (box.y0 + j * hy)) / p.Ly);
  const phi = new Float64Array(size);
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) phi[j * stride + i] = (sx[i] as number) * (sy[j] as number);
  }
  const boundary: number[] = [];
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      if (i === 0 || i === nx || j === 0 || j === ny) boundary.push(j * stride + i);
    }
  }
  const setBoundary = (u: Float64Array, t: number): void => {
    const amp = analyticAmplitudeP4(p, t);
    for (const idx of boundary) u[idx] = (phi[idx] as number) * amp;
  };

  const rx = (p.c * dt) ** 2 / (hx * hx);
  const ry = (p.c * dt) ** 2 / (hy * hy);
  const lap = (u: Float64Array, idx: number): number =>
    rx * ((u[idx - 1] as number) - 2 * (u[idx] as number) + (u[idx + 1] as number)) +
    ry * ((u[idx - stride] as number) - 2 * (u[idx] as number) + (u[idx + stride] as number));
  let prev = new Float64Array(size);
  let cur = new Float64Array(size);
  let next = new Float64Array(size);
  // u⁰ = φ, u¹ = u⁰ + ½ (cΔt)² Δu⁰ in the interior (u_t(0) = 0), analytic data on the boundary.
  prev.set(phi);
  for (let j = 1; j < ny; j++) {
    for (let i = 1; i < nx; i++) {
      const idx = j * stride + i;
      cur[idx] = (prev[idx] as number) + 0.5 * lap(prev, idx);
    }
  }
  setBoundary(cur, dt);
  const alpha = (p.gamma * dt) / 2;
  const last = Math.max(...times);
  const totalSteps = Math.max(1, Math.round(last / dt));
  const checkpointEvery = Math.max(1, Math.floor(totalSteps / 20));
  for (let step = 1; step < totalSteps; step++) {
    // `cur` holds u^step, `prev` u^{step−1}; compute u^{step+1} into `next`.
    for (let j = 1; j < ny; j++) {
      for (let i = 1; i < nx; i++) {
        const idx = j * stride + i;
        next[idx] =
          (2 * (cur[idx] as number) - (1 - alpha) * (prev[idx] as number) + lap(cur, idx)) /
          (1 + alpha);
      }
    }
    setBoundary(next, (step + 1) * dt);
    const tmp = prev;
    prev = cur;
    cur = next;
    next = tmp;
    if (step % checkpointEvery === 0) checkpoint(ctx, step / totalSteps, "time-step", { step });
  }
  return {
    nx,
    ny,
    hx,
    hy,
    dt,
    steps: totalSteps,
    nodeSteps: size * totalSteps,
    courantNumber: p.c * dt * Math.sqrt(1 / (hx * hx) + 1 / (hy * hy)),
    field: cur,
  };
}

/** Mean-square of a node field on a box with trapezoid weights: Σ w f² / (nx·ny). */
function trapezoidMeanSquare(
  nx: number,
  ny: number,
  value: (i: number, j: number) => number,
): number {
  let s = 0;
  for (let j = 0; j <= ny; j++) {
    const wy = j === 0 || j === ny ? 0.5 : 1;
    for (let i = 0; i <= nx; i++) {
      const w = wy * (i === 0 || i === nx ? 0.5 : 1);
      const v = value(i, j);
      s += w * v * v;
    }
  }
  return s / (nx * ny);
}

/** RMS of (u_num − a·φ) over the box of a node field (`aLast` = a(T)). */
export function boxRmsError(
  p: P4Params,
  box: Box,
  run: Pick<BoxRun, "nx" | "ny" | "hx" | "hy" | "field">,
  aLast: number,
): number {
  const stride = run.nx + 1;
  const sx = Float64Array.from({ length: run.nx + 1 }, (_, i) =>
    Math.sin((p.mode.m * Math.PI * (box.x0 + i * run.hx)) / p.Lx),
  );
  const sy = Float64Array.from({ length: run.ny + 1 }, (_, j) =>
    Math.sin((p.mode.n * Math.PI * (box.y0 + j * run.hy)) / p.Ly),
  );
  return Math.sqrt(
    trapezoidMeanSquare(
      run.nx,
      run.ny,
      (i, j) =>
        (run.field[j * stride + i] as number) - aLast * (sx[i] as number) * (sy[j] as number),
    ),
  );
}

/** RMS_Ω(a(T)·φ) = max(|a(T)|, floor)/2, exact for integer modes. */
export function referenceRmsP4(aLast: number): number {
  return Math.max(Math.abs(aLast), AMPLITUDE_FLOOR) / 2;
}

export function solveP4Subtask(spec: ProblemSpecOf<"P4">, req: SubtaskRequest): ModelResult {
  const { ctx, method, subtask } = req;
  const p = spec.params;
  const times = [...p.times].sort((u, v) => u - v);
  const tLast = times[times.length - 1] as number;
  const [[x0, x1], [y0, y1]] = boxOf(subtask, [
    [0, p.Lx],
    [0, p.Ly],
  ]) as [[number, number], [number, number]];
  const box: Box = { x0, x1, y0, y1 };
  const h = stepOf(req, p.Lx / p.grid);
  const dtMax = req.params.tau ?? subtask.params.tau ?? Number.POSITIVE_INFINITY;
  const adaptive = isAdaptiveMethod(method);
  const epsilon = epsilonOf(req, spec);
  const aLast = analyticAmplitudeP4(p, tLast);
  const refRms = referenceRmsP4(aLast);
  let nx = Math.max(2, Math.round((x1 - x0) / h));
  let ny = Math.max(2, Math.round((y1 - y0) / h));

  checkpoint(ctx, 0, "setup");
  const now = clockOf(ctx);
  const tStart = now();
  let run = leapfrogBox(p, box, nx, ny, dtMax, times, ctx);
  let nodeSteps = run.nodeSteps;
  const trials: Array<{ nx: number; ny: number; estimate: number }> = [];
  let selectionConverged: boolean | null = null;
  if (adaptive) {
    selectionConverged = false;
    for (let d = 0; d < p.adaptive.maxDoublings; d++) {
      if ((2 * nx + 1) * (2 * ny + 1) > MAX_TRIAL_NODES) break;
      checkpoint(ctx, (d + 1) / (p.adaptive.maxDoublings + 1), "refine", { nx });
      const coarse = run;
      const fine = leapfrogBox(p, box, 2 * nx, 2 * ny, dtMax, times, ctx);
      nodeSteps += fine.nodeSteps;
      const diff = Math.sqrt(
        trapezoidMeanSquare(
          nx,
          ny,
          (i, j) =>
            (fine.field[2 * j * (2 * nx + 1) + 2 * i] as number) -
            (coarse.field[j * (nx + 1) + i] as number),
        ),
      );
      const estimate = diff / 3 / refRms; // second-order scheme: e_fine ≈ (u_fine − u_coarse)/3
      trials.push({ nx, ny, estimate });
      run = fine;
      nx *= 2;
      ny *= 2;
      if (estimate <= epsilon) {
        selectionConverged = true;
        break;
      }
    }
  }
  const wallMs = Math.max(0, now() - tStart);

  checkpoint(ctx, 0.95, "postprocess");
  const rms = boxRmsError(p, box, run, aLast);
  const nodes = (run.nx + 1) * (run.ny + 1);
  checkpoint(ctx, 1, "done");
  return subtaskResult({
    problem: "P4",
    method,
    subtask,
    reference: "analytic",
    wallMs,
    scalars: {
      error: rms / refRms,
      area: ((x1 - x0) * (y1 - y0)) / (p.Lx * p.Ly),
      nodes,
      steps: run.steps,
      nodeSteps,
      memoryMB: memoryMB(method, nodes),
      meshHMin: Math.min(run.hx, run.hy),
      meshHMax: Math.max(run.hx, run.hy),
      rmsError: rms,
      referenceRms: refRms,
      dt: run.dt,
      courantNumber: run.courantNumber,
    },
    fields: [{ name: "u(x,y,T)", shape: [run.nx + 1, run.ny + 1], data: Array.from(run.field) }],
    meta: {
      subdomain: [
        [x0, x1],
        [y0, y1],
      ],
      scheme: "leapfrog",
      epsilon,
      time: tLast,
      amplitude: aLast,
      gridSelection: adaptive
        ? { epsilon, trials, selectedGrid: [run.nx, run.ny], converged: selectionConverged }
        : null,
      errorDefinition:
        "RMS_box(u_num − a(T)·φ) / RMS_Ω(a(T)·φ) at the last report time T, trapezoid rule on the nodes",
    },
  });
}
