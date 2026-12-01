/**
 * Spectral sampling for P5: uniform grids, adaptive bisection near resonances, and extremum
 * (peak/dip) detection used to measure "peak-position accuracy" (thesis fig. 4.14 / table 4.7).
 *
 * Adaptive rule (curvature-driven bisection): start from `initialPoints` uniform samples; for each
 * interval [a, b] evaluate the midpoint m and compare with the linear interpolant,
 *   η = max(|T(m) − (T(a)+T(b))/2|, |R(m) − (R(a)+R(b))/2|);
 * η > tol (the spectrum is locally curved — a resonance flank) ⇒ both halves are refined further,
 * down to `minStepNm`. Every evaluated point is kept, so `evaluations` equals the point count.
 */
import { type OpticalStack, spectrumAt } from "./tmm.ts";

export interface SpectralSamples {
  lambda: number[];
  T: number[];
  R: number[];
  /** Number of TMM evaluations spent (= lambda.length). */
  evaluations: number;
}

export interface AdaptiveSamplingOptions {
  initialPoints: number;
  /** Interpolation-error threshold on T and R. */
  tolerance: number;
  minStepNm: number;
  maxPoints: number;
}

function evalAt(stack: OpticalStack, lambda: number): { T: number; R: number } {
  const s = spectrumAt(stack, lambda);
  return { T: s.T, R: s.R };
}

export function uniformSamples(
  stack: OpticalStack,
  lo: number,
  hi: number,
  n: number,
): SpectralSamples {
  const lambda: number[] = [];
  const T: number[] = [];
  const R: number[] = [];
  for (let i = 0; i < n; i++) {
    const l = n === 1 ? lo : lo + ((hi - lo) * i) / (n - 1);
    const s = evalAt(stack, l);
    lambda.push(l);
    T.push(s.T);
    R.push(s.R);
  }
  return { lambda, T, R, evaluations: n };
}

export function adaptiveSamples(
  stack: OpticalStack,
  lo: number,
  hi: number,
  opt: AdaptiveSamplingOptions,
): SpectralSamples {
  const base = uniformSamples(stack, lo, hi, Math.max(3, opt.initialPoints));
  const pts = base.lambda.map((l, i) => ({ l, T: base.T[i] as number, R: base.R[i] as number }));
  type Interval = { a: (typeof pts)[number]; b: (typeof pts)[number] };
  let queue: Interval[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    queue.push({ a: pts[i] as (typeof pts)[number], b: pts[i + 1] as (typeof pts)[number] });
  }
  let count = pts.length;
  while (queue.length > 0 && count < opt.maxPoints) {
    const next: Interval[] = [];
    for (const { a, b } of queue) {
      if (b.l - a.l <= opt.minStepNm || count >= opt.maxPoints) continue;
      const m = 0.5 * (a.l + b.l);
      const s = evalAt(stack, m);
      const mid = { l: m, T: s.T, R: s.R };
      pts.push(mid);
      count++;
      const eta = Math.max(Math.abs(s.T - 0.5 * (a.T + b.T)), Math.abs(s.R - 0.5 * (a.R + b.R)));
      if (eta > opt.tolerance) {
        next.push({ a, b: mid }, { a: mid, b });
      }
    }
    queue = next;
  }
  pts.sort((p, q) => p.l - q.l);
  return {
    lambda: pts.map((p) => p.l),
    T: pts.map((p) => p.T),
    R: pts.map((p) => p.R),
    evaluations: pts.length,
  };
}

// ───────────────────────────── extrema ─────────────────────────────

export interface Extremum {
  lambda: number;
  value: number;
  kind: "max" | "min";
}

/** Vertex of the parabola through three points (falls back to the middle point if degenerate). */
function parabolaVertex(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): { x: number; y: number } {
  const denom = (x0 - x1) * (x0 - x2) * (x1 - x2);
  const a = (x2 * (y1 - y0) + x1 * (y0 - y2) + x0 * (y2 - y1)) / denom;
  const b = (x2 * x2 * (y0 - y1) + x1 * x1 * (y2 - y0) + x0 * x0 * (y1 - y2)) / denom;
  if (!Number.isFinite(a) || Math.abs(a) < 1e-300) return { x: x1, y: y1 };
  const xv = -b / (2 * a);
  if (xv < x0 || xv > x2) return { x: x1, y: y1 };
  const c = y0 - a * x0 * x0 - b * x0;
  return { x: xv, y: a * xv * xv + b * xv + c };
}

/**
 * Local extrema of a sampled curve with topographic prominence ≥ `prominence` (the scale-free
 * definition of scipy's `peak_prominences`: the height of a maximum above the higher of the two
 * lowest points reached before meeting a higher maximum on either side; dually for minima).
 * Positions are refined with a parabola through the extremal sample and its neighbours.
 */
export function findExtrema(
  lambda: readonly number[],
  y: readonly number[],
  opts: { prominence?: number } = {},
): Extremum[] {
  const prominence = opts.prominence ?? 2e-3;
  const out: Extremum[] = [];
  const n = lambda.length;
  for (let i = 1; i < n - 1; i++) {
    const yi = y[i] as number;
    const yl = y[i - 1] as number;
    const yr = y[i + 1] as number;
    const isMax = yi > yl && yi >= yr;
    const isMin = yi < yl && yi <= yr;
    if (!isMax && !isMin) continue;
    const sign = isMax ? 1 : -1;
    // Walk outwards until a point beating y_i is met; track the least extreme value passed.
    let leftBase = yi;
    for (let j = i - 1; j >= 0; j--) {
      const yj = y[j] as number;
      if (sign * yj > sign * yi) break;
      if (sign * yj < sign * leftBase) leftBase = yj;
    }
    let rightBase = yi;
    for (let j = i + 1; j < n; j++) {
      const yj = y[j] as number;
      if (sign * yj > sign * yi) break;
      if (sign * yj < sign * rightBase) rightBase = yj;
    }
    const base = sign * leftBase > sign * rightBase ? leftBase : rightBase;
    if (sign * (yi - base) < prominence) continue;
    const v = parabolaVertex(
      lambda[i - 1] as number,
      yl,
      lambda[i] as number,
      yi,
      lambda[i + 1] as number,
      yr,
    );
    out.push({ lambda: v.x, value: v.y, kind: isMax ? "max" : "min" });
  }
  return out;
}

export interface PeakAccuracy {
  /** Largest |Δλ| between the estimated and true extremum positions, nm (Infinity if any is missed). */
  maxErrorNm: number;
  /** Truth extrema the sampled curve fails to reproduce as a local extremum. */
  missed: number;
  /** Per-extremum errors (nm; Infinity when missed), in the order of `truth`. */
  errorsNm: number[];
}

/**
 * Peak-position accuracy of a sampled curve against known true extrema. For each true extremum
 * the best sample within ±`windowNm` is taken; it counts as found only if it is a local extremum
 * of the sampled curve (both neighbours not better), and its position is then refined by a
 * parabola through it and its two neighbours. Independent of any prominence heuristic.
 */
export function peakAccuracy(
  truth: readonly Extremum[],
  lambda: readonly number[],
  y: readonly number[],
  windowNm = 10,
): PeakAccuracy {
  const errors: number[] = [];
  let missed = 0;
  let maxErr = 0;
  for (const t of truth) {
    let best = -1;
    for (let i = 0; i < lambda.length; i++) {
      if (Math.abs((lambda[i] as number) - t.lambda) > windowNm) continue;
      if (best < 0) best = i;
      else if (
        t.kind === "max"
          ? (y[i] as number) > (y[best] as number)
          : (y[i] as number) < (y[best] as number)
      ) {
        best = i;
      }
    }
    let err = Number.POSITIVE_INFINITY;
    if (best > 0 && best < lambda.length - 1) {
      const yb = y[best] as number;
      const yl = y[best - 1] as number;
      const yr = y[best + 1] as number;
      const isExt = t.kind === "max" ? yb >= yl && yb >= yr : yb <= yl && yb <= yr;
      if (isExt) {
        const v = parabolaVertex(
          lambda[best - 1] as number,
          yl,
          lambda[best] as number,
          yb,
          lambda[best + 1] as number,
          yr,
        );
        err = Math.abs(v.x - t.lambda);
      }
    }
    if (!Number.isFinite(err)) missed++;
    else maxErr = Math.max(maxErr, err);
    errors.push(err);
  }
  return { maxErrorNm: missed > 0 ? Number.POSITIVE_INFINITY : maxErr, missed, errorsNm: errors };
}
