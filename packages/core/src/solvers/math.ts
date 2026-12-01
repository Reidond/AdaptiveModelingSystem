/**
 * Small numerical toolbox shared by the solvers (pure TypeScript, no platform APIs).
 *
 * Everything here is deterministic: the same inputs give bit-identical outputs on every
 * JS engine that implements IEEE-754 doubles (the Python parity implementation in M3b can follow
 * the same formulas — see `docs/DEVIATIONS.md` for the PRNG and special-function choices).
 */

const SQRT_PI = Math.sqrt(Math.PI);

// ───────────────────────────── special functions ─────────────────────────────

/** erf(x) for 0 ≤ x < 2.5 via the all-positive series (no cancellation). */
function erfSeries(x: number): number {
  const x2 = x * x;
  let term = x;
  let sum = x;
  for (let n = 0; n < 200; n++) {
    term *= (2 * x2) / (2 * n + 3);
    sum += term;
    if (term < 1e-17 * sum) break;
  }
  return ((2 / SQRT_PI) * Math.exp(-x2) * sum) as number;
}

/** erfc(x) for x ≥ 2.5 via the Laplace continued fraction (evaluated bottom-up). */
function erfcTail(x: number): number {
  let t = x;
  for (let k = 60; k >= 1; k--) t = x + k / 2 / t;
  return Math.exp(-x * x) / (SQRT_PI * t);
}

/** Complementary error function, relative accuracy ≈ 1e-13 over the whole real line. */
export function erfc(x: number): number {
  if (x < 0) return 2 - erfc(-x);
  if (x < 2.5) return 1 - erfSeries(x);
  return erfcTail(x);
}

/** Error function, absolute accuracy ≈ 1e-15. */
export function erf(x: number): number {
  if (x < 0) return -erf(-x);
  if (x < 2.5) return erfSeries(x);
  return 1 - erfcTail(x);
}

// ───────────────────────────── random numbers ─────────────────────────────

/** mulberry32 — 32-bit seeded PRNG returning floats in [0, 1). Trivial to port (see DEVIATIONS). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal sampler (Box–Muller, one value per call pair, cached). */
export function normalSampler(uniform: () => number): () => number {
  let cached: number | undefined;
  return () => {
    if (cached !== undefined) {
      const v = cached;
      cached = undefined;
      return v;
    }
    const u1 = Math.max(uniform(), 1e-300);
    const u2 = uniform();
    const r = Math.sqrt(-2 * Math.log(u1));
    cached = r * Math.sin(2 * Math.PI * u2);
    return r * Math.cos(2 * Math.PI * u2);
  };
}

// ───────────────────────────── linear algebra ─────────────────────────────

/**
 * Tridiagonal solver (Thomas algorithm) with reusable scratch memory.
 * Solves `lower[i]·x[i−1] + diag[i]·x[i] + upper[i]·x[i+1] = rhs[i]` for i = 0..m−1
 * (`lower[0]` and `upper[m−1]` are ignored). The solution overwrites `rhs`.
 */
export class TridiagonalSolver {
  private cp = new Float64Array(0);

  solve(
    lower: Float64Array,
    diag: Float64Array,
    upper: Float64Array,
    rhs: Float64Array,
    m: number,
  ): void {
    if (this.cp.length < m) this.cp = new Float64Array(m);
    const cp = this.cp;
    let denom = diag[0] as number;
    cp[0] = (upper[0] as number) / denom;
    rhs[0] = (rhs[0] as number) / denom;
    for (let i = 1; i < m; i++) {
      const li = lower[i] as number;
      denom = (diag[i] as number) - li * (cp[i - 1] as number);
      cp[i] = (upper[i] as number) / denom;
      rhs[i] = ((rhs[i] as number) - li * (rhs[i - 1] as number)) / denom;
    }
    for (let i = m - 2; i >= 0; i--) {
      rhs[i] = (rhs[i] as number) - (cp[i] as number) * (rhs[i + 1] as number);
    }
  }
}

// ───────────────────────────── grids and interpolation ─────────────────────────────

export function linspace(a: number, b: number, n: number): Float64Array {
  const out = new Float64Array(n);
  if (n === 1) {
    out[0] = a;
    return out;
  }
  const step = (b - a) / (n - 1);
  for (let i = 0; i < n; i++) out[i] = a + step * i;
  out[n - 1] = b;
  return out;
}

/** Piecewise-linear interpolation of (xs, ys) at `xq`; constant extrapolation outside. */
export function interpAt(xs: ArrayLike<number>, ys: ArrayLike<number>, xq: number): number {
  const n = xs.length;
  if (xq <= (xs[0] as number)) return ys[0] as number;
  if (xq >= (xs[n - 1] as number)) return ys[n - 1] as number;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if ((xs[mid] as number) <= xq) lo = mid;
    else hi = mid;
  }
  const x0 = xs[lo] as number;
  const x1 = xs[hi] as number;
  const w = (xq - x0) / (x1 - x0);
  return (1 - w) * (ys[lo] as number) + w * (ys[hi] as number);
}

/** Piecewise-linear interpolation onto many query points (`xq` ascending → O(n + m)). */
export function interpOnto(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  xq: ArrayLike<number>,
): Float64Array {
  const n = xs.length;
  const out = new Float64Array(xq.length);
  let j = 0;
  for (let q = 0; q < xq.length; q++) {
    const x = xq[q] as number;
    if (x <= (xs[0] as number)) {
      out[q] = ys[0] as number;
      continue;
    }
    if (x >= (xs[n - 1] as number)) {
      out[q] = ys[n - 1] as number;
      continue;
    }
    while (j < n - 2 && (xs[j + 1] as number) < x) j++;
    const x0 = xs[j] as number;
    const x1 = xs[j + 1] as number;
    const w = (x - x0) / (x1 - x0);
    out[q] = (1 - w) * (ys[j] as number) + w * (ys[j + 1] as number);
  }
  return out;
}

export function maxAbs(a: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] as number));
  return m;
}

export function sum(a: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] as number;
  return s;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

// ───────────────────────────── quadrature ─────────────────────────────

/** 3-point Gauss–Legendre nodes/weights on [−1, 1]. */
const GL3_X = [-Math.sqrt(3 / 5), 0, Math.sqrt(3 / 5)] as const;
const GL3_W = [5 / 9, 8 / 9, 5 / 9] as const;

/** ∫ₐᵇ f(x) dx with `panels` composite 3-point Gauss–Legendre panels. */
export function gauss3(f: (x: number) => number, a: number, b: number, panels = 1): number {
  const h = (b - a) / panels;
  let total = 0;
  for (let p = 0; p < panels; p++) {
    const mid = a + (p + 0.5) * h;
    for (let q = 0; q < 3; q++) {
      total += (GL3_W[q] as number) * f(mid + 0.5 * h * (GL3_X[q] as number));
    }
  }
  return 0.5 * h * total;
}

/** Composite Simpson rule on `n` (even) sub-intervals. */
export function simpson(f: (x: number) => number, a: number, b: number, n: number): number {
  const m = n % 2 === 0 ? n : n + 1;
  const h = (b - a) / m;
  let s = f(a) + f(b);
  for (let i = 1; i < m; i++) s += f(a + i * h) * (i % 2 === 1 ? 4 : 2);
  return (s * h) / 3;
}
