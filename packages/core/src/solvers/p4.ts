/**
 * P4 — 2D damped wave equation on a rectangle with Dirichlet boundaries (thesis 4.3, table 4.4).
 *
 *   u_tt + γ u_t = c² Δu  on [0, Lx]×[0, Ly],  u = 0 on the boundary,
 *   u(x,y,0) = sin(mπx/Lx)·sin(nπy/Ly),  u_t(x,y,0) = 0.
 *
 * The initial mode is an eigenfunction, so the analytic solution is u = φ(x,y)·T(t) with
 *   T(t) = e^{−γt/2} [cos ω_d t + (γ / 2ω_d) sin ω_d t],  ω_d = sqrt(ω² − γ²/4),  ω² = c²π²(m²/Lx² + n²/Ly²)
 * (critically damped / overdamped branches handled). "Amplitude" is the modal amplitude a(t), the
 * discrete L2 projection of u(·,t) on the initial mode shape, compared with T(t).
 *
 * Numerics: second-order central differences in space (5-point Laplacian), explicit leapfrog in
 * time with the damping term centred, Δt = courant · Δt_CFL (CFL: cΔt·sqrt(1/Δx²+1/Δy²) ≤ 1).
 * Variants: `uniform` (grid), `coarse` (grid/4), `adaptive` (grid selection: start at a coarse
 * grid, double it until the self-convergence estimate of the amplitude error — a Richardson
 * estimate for this second-order scheme — drops below ε; the cost of every trial is included),
 * `reference` (analytic).
 */
import type { ModelResult } from "../control.ts";
import { relativePointError } from "../metrics/index.ts";
import type { SolveContext } from "../modules.ts";
import type { ProblemSpecOf } from "../problems.ts";
import { linspace } from "./math.ts";
import { assertWork, checkpoint, clockOf, SolverInputError } from "./runtime.ts";
import type { RunOverrides, Variant } from "./types.ts";

export type P4Params = ProblemSpecOf<"P4">["params"];

/** Analytic amplitude T(t) of the mode (m, n) for u_t(0) = 0. */
export function analyticAmplitudeP4(p: P4Params, t: number): number {
  const w2 = (p.c * Math.PI) ** 2 * ((p.mode.m / p.Lx) ** 2 + (p.mode.n / p.Ly) ** 2);
  const half = p.gamma / 2;
  const decay = Math.exp(-half * t);
  const disc = w2 - half * half;
  if (Math.abs(disc) < 1e-12 * Math.max(w2, 1)) return decay * (1 + half * t);
  if (disc > 0) {
    const wd = Math.sqrt(disc);
    return decay * (Math.cos(wd * t) + (half / wd) * Math.sin(wd * t));
  }
  // Over-damped: e^{−γt/2}(cosh βt + (γ/2β) sinh βt) with β < γ/2, written with exponents ≤ 0 only
  // (cosh/sinh of βt alone overflow once γt/2 exceeds ≈ 710).
  const beta = Math.sqrt(-disc);
  return (
    0.5 * (1 + half / beta) * Math.exp((beta - half) * t) +
    0.5 * (1 - half / beta) * Math.exp(-(beta + half) * t)
  );
}

/** Grid points per half-wavelength a mesh needs to resolve the initial standing mode (≥ 2 is Nyquist). */
export const RESOLVE_POINTS = 6;

/** Points per half-wavelength of the mode on an `nx × ny` grid of the whole rectangle. */
export function pointsPerHalfWaveP4(p: P4Params, nx: number, ny: number): number {
  return Math.min(nx / p.mode.m, ny / p.mode.n);
}

interface LeapfrogResult {
  nx: number;
  ny: number;
  dt: number;
  steps: number;
  /** Modal amplitude at each requested time. */
  amplitudes: number[];
  /** Modal amplitude after every step (index k ↔ t = k·dt), for the amplitude(t) curve. */
  history: Array<[number, number]>;
  field: Float64Array;
  peak: number;
  courantNumber: number;
}

/**
 * Amplitude at time `t` from the per-step history (index k ↔ t = k·dt) by cubic Lagrange
 * interpolation on the four nearest steps (error O(Δt⁴), below the scheme's O(Δt²)); exact at the
 * steps themselves. Report times therefore never constrain Δt.
 */
function amplitudeAt(history: ReadonlyArray<[number, number]>, dt: number, t: number): number {
  const last = history.length - 1;
  const count = Math.min(4, last + 1);
  const s = t / dt;
  const first = Math.min(Math.max(Math.floor(s) - 1, 0), last + 1 - count);
  let value = 0;
  for (let a = 0; a < count; a++) {
    let w = 1;
    for (let b = 0; b < count; b++) if (b !== a) w *= (s - (first + b)) / (a - b);
    value += w * (history[first + a] as [number, number])[1];
  }
  return value;
}

function leapfrog(
  p: P4Params,
  n: number,
  times: readonly number[],
  ctx: SolveContext,
  keepField: boolean,
): LeapfrogResult {
  const nx = n;
  const ny = Math.max(2, Math.round((n * p.Ly) / p.Lx));
  const hx = p.Lx / nx;
  const hy = p.Ly / ny;
  const dtCfl = 1 / (p.c * Math.sqrt(1 / (hx * hx) + 1 / (hy * hy)));
  // Δt = the largest CFL-stable step that divides the last report time into whole steps;
  // earlier report times are interpolated, so their precision never dictates the grid.
  const last = Math.max(...times);
  const totalSteps = Math.max(1, Math.ceil(last / (p.courant * dtCfl) - 1e-9));
  const dt = last / totalSteps;
  const stride = nx + 1;
  const size = stride * (ny + 1);
  assertWork(ctx, size * totalSteps, "the leapfrog march");
  let prev = new Float64Array(size);
  let cur = new Float64Array(size);
  let next = new Float64Array(size);
  const shape = new Float64Array(size);
  let norm = 0;
  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      const s =
        Math.sin((p.mode.m * Math.PI * i * hx) / p.Lx) *
        Math.sin((p.mode.n * Math.PI * j * hy) / p.Ly);
      shape[j * stride + i] = s;
      norm += s * s;
    }
  }
  // A grid that samples the mode only at its zeros (e.g. 16 intervals for m = 16) cannot represent
  // it at all: the discrete field stays 0, the modal projection divides by 0.
  if (!(norm > 1e-9 * size)) {
    throw new SolverInputError(
      `P4: a ${nx}×${ny} grid cannot represent the mode (${p.mode.m}, ${p.mode.n}) — its nodal values are all zero; use at least ${RESOLVE_POINTS} points per half-wavelength`,
    );
  }
  // Below the Nyquist limit (2 points per half-wavelength) the grid aliases the mode to a longer
  // wave: whatever it computes is not a solution of the requested problem.
  if (pointsPerHalfWaveP4(p, nx, ny) < 2) {
    throw new SolverInputError(
      `P4: a ${nx}×${ny} grid cannot resolve the mode (${p.mode.m}, ${p.mode.n}) — below the Nyquist limit of 2 points per half-wavelength; use at least ${RESOLVE_POINTS}`,
    );
  }
  const rx = (p.c * dt) ** 2 / (hx * hx);
  const ry = (p.c * dt) ** 2 / (hy * hy);
  const lap = (u: Float64Array, idx: number): number =>
    rx * ((u[idx - 1] as number) - 2 * (u[idx] as number) + (u[idx + 1] as number)) +
    ry * ((u[idx - stride] as number) - 2 * (u[idx] as number) + (u[idx + stride] as number));
  // u⁰ = φ, u¹ = u⁰ + ½ Δt² c² Δu⁰ (u_t(0) = 0).
  prev.set(shape);
  for (let j = 1; j < ny; j++) {
    for (let i = 1; i < nx; i++) {
      const idx = j * stride + i;
      cur[idx] = (prev[idx] as number) + 0.5 * lap(prev, idx);
    }
  }
  const amplitude = (u: Float64Array): number => {
    let s = 0;
    for (let k = 0; k < size; k++) s += (u[k] as number) * (shape[k] as number);
    return s / norm;
  };
  const alpha = (p.gamma * dt) / 2;
  const history: Array<[number, number]> = [[0, 1]];
  const checkpointEvery = Math.max(1, Math.floor(totalSteps / 20));
  for (let step = 1; step <= totalSteps; step++) {
    // `cur` holds u^step, `prev` u^{step−1}; compute u^{step+1} into `next`.
    history.push([step * dt, amplitude(cur)]);
    if (step === totalSteps) break;
    for (let j = 1; j < ny; j++) {
      for (let i = 1; i < nx; i++) {
        const idx = j * stride + i;
        next[idx] =
          (2 * (cur[idx] as number) - (1 - alpha) * (prev[idx] as number) + lap(cur, idx)) /
          (1 + alpha);
      }
    }
    const tmp = prev;
    prev = cur;
    cur = next;
    next = tmp;
    if (step % checkpointEvery === 0) checkpoint(ctx, step / totalSteps, "time-step", { step });
  }
  let peak = 0;
  for (let k = 0; k < size; k++) peak = Math.max(peak, Math.abs(cur[k] as number));
  return {
    nx,
    ny,
    dt,
    steps: totalSteps,
    amplitudes: times.map((t) => amplitudeAt(history, dt, t)),
    history,
    field: keepField ? cur : new Float64Array(0),
    peak,
    courantNumber: p.c * dt * Math.sqrt(1 / (hx * hx) + 1 / (hy * hy)),
  };
}

export function runP4(
  spec: ProblemSpecOf<"P4">,
  variant: Variant,
  ctx: SolveContext,
  o: RunOverrides = {},
): ModelResult {
  const p = spec.params;
  const times = [...p.times].sort((a, b) => a - b);
  if (variant === "reference" && o.h !== undefined) {
    throw new SolverInputError("variant 'reference' takes no step override");
  }
  const now = clockOf(ctx);
  checkpoint(ctx, 0, "setup");

  const analytic = times.map((t) => analyticAmplitudeP4(p, t));
  let run: LeapfrogResult | undefined;
  let wallMs = 0;
  let numeric: number[];
  const trials: Array<{ grid: number; refinedGrid: number; estimate: number }> = [];
  let selectedGrid = 0;
  let totalNodeSteps = 0;
  const epsilon = o.epsilon ?? spec.tolerance;

  if (variant === "reference") {
    numeric = analytic;
  } else {
    const t0 = now();
    if (variant === "adaptive") {
      // Grid selection: double until the Richardson estimate of the finer solution's error ≤ ε.
      let n = p.adaptive.startGrid;
      // Start on a grid that resolves the mode: refining an aliased one only converges on garbage.
      const intervalsY = (g: number): number => Math.max(2, Math.round((g * p.Ly) / p.Lx));
      while (pointsPerHalfWaveP4(p, n, intervalsY(n)) < RESOLVE_POINTS && n < 4096) n *= 2;
      let coarse = leapfrog(p, n, times, ctx, false);
      totalNodeSteps += (coarse.nx + 1) * (coarse.ny + 1) * coarse.steps;
      for (let d = 0; d < p.adaptive.maxDoublings; d++) {
        checkpoint(ctx, (d + 1) / (p.adaptive.maxDoublings + 1), "refine", { grid: n });
        const fine = leapfrog(p, 2 * n, times, ctx, true);
        totalNodeSteps += (fine.nx + 1) * (fine.ny + 1) * fine.steps;
        let diff = 0;
        for (let i = 0; i < times.length; i++) {
          diff = Math.max(
            diff,
            Math.abs((fine.amplitudes[i] as number) - (coarse.amplitudes[i] as number)),
          );
        }
        const estimate = diff / 3; // second-order scheme: e_fine ≈ (u_fine − u_coarse)/3
        trials.push({ grid: n, refinedGrid: 2 * n, estimate });
        run = fine;
        // The estimate says nothing about a pair of grids that cannot resolve the mode (both
        // alias to the same wrong field): only accept convergence once the coarse one does.
        const resolved = pointsPerHalfWaveP4(p, coarse.nx, coarse.ny) >= RESOLVE_POINTS;
        n *= 2;
        coarse = fine;
        if (estimate <= epsilon && resolved) break;
      }
      selectedGrid = n;
    } else {
      const grid =
        o.h !== undefined
          ? Math.max(4, Math.round(p.Lx / o.h))
          : variant === "coarse"
            ? Math.max(4, Math.round(p.grid / 4))
            : p.grid;
      run = leapfrog(p, grid, times, ctx, true);
      totalNodeSteps = (run.nx + 1) * (run.ny + 1) * run.steps;
    }
    wallMs = Math.max(0, now() - t0);
    numeric = (run as LeapfrogResult).amplitudes;
  }

  checkpoint(ctx, 0.95, "postprocess");
  const rows = times.map((t, i) => {
    const a = analytic[i] as number;
    const m = numeric[i] as number;
    const e = relativePointError(m, a, { scale: 1, nearZero: 1e-3 });
    return {
      t,
      analytic: a,
      numeric: m,
      relativeErrorPercent: e.percent,
      fallback: e.fallback,
    };
  });
  const maxRel = Math.max(...rows.map((r) => r.relativeErrorPercent));
  const dense = linspace(0, Math.max(...times), 201);
  const series: ModelResult["series"] = [
    {
      name: "amplitude analytic",
      x: Array.from(dense),
      y: Array.from(dense, (t) => analyticAmplitudeP4(p, t)),
      unit: { x: "t", y: "a" },
    },
    {
      name: "amplitude numeric",
      x: run ? run.history.map(([t]) => t) : times,
      y: run ? run.history.map(([, a]) => a) : numeric,
      unit: { x: "t", y: "a" },
    },
  ];
  const fields: ModelResult["fields"] = [];
  if (run && run.field.length > 0) {
    fields.push({
      name: "u(x,y,T)",
      shape: [run.nx + 1, run.ny + 1],
      data: Array.from(run.field),
    });
  }
  const nodes = run ? (run.nx + 1) * (run.ny + 1) : 0;
  checkpoint(ctx, 1, "done");
  return {
    problem: "P4",
    method: variant === "adaptive" ? "AdaptiveFDM" : "FDM",
    scalars: {
      grid: run?.nx ?? 0,
      nodes,
      steps: run?.steps ?? 0,
      dt: run?.dt ?? 0,
      courantNumber: run?.courantNumber ?? 0,
      nodeSteps: totalNodeSteps,
      maxRelativeErrorPercent: maxRel,
      peak: run?.peak ?? 0,
    },
    series,
    fields,
    wallTimeMs: wallMs,
    simulated: false,
    meta: {
      variant,
      scheme: variant === "reference" ? "analytic" : "leapfrog",
      amplitude:
        "modal amplitude a(t) = <u, φ>/<φ, φ> (discrete L2 projection on the initial mode)",
      table: rows,
      gridSelection:
        variant === "adaptive"
          ? {
              epsilon,
              trials,
              selectedGrid,
              converged: (trials.at(-1)?.estimate ?? Number.POSITIVE_INFINITY) <= epsilon,
            }
          : null,
      times,
    },
  };
}
