/**
 * Quality and efficiency metrics (SPEC §3.9), thesis 4.1–4.4, 4.7.
 *
 *  - relative point error  δ = |u_num − u_ref| / |u_ref| · 100 %  (near-zero fallback below);
 *  - discrete L2           ‖e‖₂ = sqrt( (1/N) Σ (u_num − u_ref)² ), relative L2 = ‖e‖₂ / ‖u_ref‖₂;
 *  - max error;
 *  - speedup S_p = T₁ / T_p and parallel efficiency E_p = S_p / p;
 *  - integral efficiency η = (E_base / E_adaptive) · (T_base / T_adaptive).
 *
 * Pure functions over numbers and array-likes; no platform APIs.
 */

type Vec = ArrayLike<number>;

function checkSameLength(a: Vec, b: Vec): void {
  if (a.length !== b.length) {
    throw new RangeError(`array length mismatch: ${a.length} vs ${b.length}`);
  }
  if (a.length === 0) throw new RangeError("empty array");
}

// ───────────────────────────── point errors ─────────────────────────────

export interface RelativePointErrorOptions {
  /**
   * Characteristic magnitude of the field (e.g. max|u_ref|). Used to decide when |u_ref| is
   * "near zero" and as the denominator of the fallback. Default 1.
   */
  scale?: number;
  /** |u_ref| < nearZero · scale triggers the fallback. Default 1e-6. */
  nearZero?: number;
}

export interface RelativePointError {
  /** Error in percent. */
  percent: number;
  /** True when the scaled-absolute fallback was used because |u_ref| ≈ 0. */
  fallback: boolean;
}

/**
 * δ = |u_num − u_ref| / |u_ref| · 100 %. When |u_ref| < nearZero·scale the quotient is meaningless,
 * so the error is reported as |u_num − u_ref| / scale · 100 % ("scaled absolute") and flagged.
 */
export function relativePointError(
  num: number,
  ref: number,
  options: RelativePointErrorOptions = {},
): RelativePointError {
  const scale = options.scale ?? 1;
  const nearZero = options.nearZero ?? 1e-6;
  const diff = Math.abs(num - ref);
  if (Math.abs(ref) < nearZero * scale) {
    return { percent: (diff / scale) * 100, fallback: true };
  }
  return { percent: (diff / Math.abs(ref)) * 100, fallback: false };
}

/** Max over points of {@link relativePointError} (percent), with the fallback applied per point. */
export function maxRelativeError(
  num: Vec,
  ref: Vec,
  options: RelativePointErrorOptions = {},
): number {
  checkSameLength(num, ref);
  let scale = options.scale;
  if (scale === undefined) {
    scale = 0;
    for (let i = 0; i < ref.length; i++) scale = Math.max(scale, Math.abs(ref[i] as number));
    if (scale === 0) scale = 1;
  }
  let m = 0;
  for (let i = 0; i < num.length; i++) {
    const e = relativePointError(num[i] as number, ref[i] as number, { ...options, scale });
    if (e.percent > m) m = e.percent;
  }
  return m;
}

// ───────────────────────────── norms ─────────────────────────────

/** Max error  max_i |u_num,i − u_ref,i|. */
export function maxError(num: Vec, ref: Vec): number {
  checkSameLength(num, ref);
  let m = 0;
  for (let i = 0; i < num.length; i++) {
    m = Math.max(m, Math.abs((num[i] as number) - (ref[i] as number)));
  }
  return m;
}

/** Discrete L2 error  sqrt( (1/N) Σ (u_num − u_ref)² ). */
export function l2Error(num: Vec, ref: Vec): number {
  checkSameLength(num, ref);
  let s = 0;
  for (let i = 0; i < num.length; i++) {
    const d = (num[i] as number) - (ref[i] as number);
    s += d * d;
  }
  return Math.sqrt(s / num.length);
}

/** Discrete L2 norm  sqrt( (1/N) Σ u² ). */
export function l2Norm(u: Vec): number {
  if (u.length === 0) throw new RangeError("empty array");
  let s = 0;
  for (let i = 0; i < u.length; i++) s += (u[i] as number) ** 2;
  return Math.sqrt(s / u.length);
}

/** Relative L2 error  ‖e‖₂ / ‖u_ref‖₂ (a fraction; ×100 for percent). Returns ‖e‖₂ if u_ref ≡ 0. */
export function relativeL2Error(num: Vec, ref: Vec): number {
  const e = l2Error(num, ref);
  const n = l2Norm(ref);
  return n > 0 ? e / n : e;
}

// ───────────────────────────── efficiency ─────────────────────────────

/** Speedup S_p = T₁ / T_p. */
export function speedup(t1: number, tp: number): number {
  if (!(t1 > 0) || !(tp > 0)) throw new RangeError("times must be positive");
  return t1 / tp;
}

/** Parallel efficiency E_p = S_p / p. */
export function parallelEfficiency(speedupValue: number, p: number): number {
  if (!(p > 0)) throw new RangeError("p must be positive");
  return speedupValue / p;
}

/**
 * Integral efficiency η = (E_base / E_adaptive) · (T_base / T_adaptive): the error-reduction factor
 * times the time-reduction factor of the adaptive method relative to the base method.
 */
export function integralEfficiency(args: {
  eBase: number;
  eAdaptive: number;
  tBase: number;
  tAdaptive: number;
}): number {
  const { eBase, eAdaptive, tBase, tAdaptive } = args;
  if (!(eAdaptive > 0) || !(tAdaptive > 0))
    throw new RangeError("adaptive E and T must be positive");
  return (eBase / eAdaptive) * (tBase / tAdaptive);
}

// ───────────────────────────── bundles ─────────────────────────────

export interface FieldErrorMetrics {
  /** Discrete L2 error. */
  l2: number;
  /** Relative L2 error (fraction). */
  relativeL2: number;
  /** Relative L2 error in percent. */
  relativeL2Percent: number;
  /** Max absolute error. */
  max: number;
  /** Max error relative to max|u_ref|, in percent. */
  maxPercentOfScale: number;
  /** Max relative point error (percent) with the near-zero fallback. */
  maxRelativePercent: number;
}

/** All field-error metrics of `num` against `ref` in one call. */
export function fieldErrors(num: Vec, ref: Vec): FieldErrorMetrics {
  checkSameLength(num, ref);
  let scale = 0;
  for (let i = 0; i < ref.length; i++) scale = Math.max(scale, Math.abs(ref[i] as number));
  const max = maxError(num, ref);
  const rel = relativeL2Error(num, ref);
  return {
    l2: l2Error(num, ref),
    relativeL2: rel,
    relativeL2Percent: rel * 100,
    max,
    maxPercentOfScale: scale > 0 ? (max / scale) * 100 : max * 100,
    maxRelativePercent: maxRelativeError(num, ref, { scale: scale > 0 ? scale : 1 }),
  };
}
