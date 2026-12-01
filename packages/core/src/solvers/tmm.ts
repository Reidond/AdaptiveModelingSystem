/**
 * Transfer-matrix method for TE (s-polarised) light in a planar multilayer (thesis 4.2).
 *
 * Convention: time dependence e^{−iωt}, complex index ñ = n + iκ (κ ≥ 0 absorbs), forward waves
 * e^{+ik_z z}. For TE the tangential fields are E_y and H_x with admittance η = ñ·cosθ (free-space
 * units). Characteristic matrix of a layer of thickness d:
 *
 *   M = [[cos δ, −i sin δ / η], [−i η sin δ, cos δ]],   δ = (2π/λ) ñ d cosθ.
 *
 * For a stack M₁…M_N and substrate admittance η_s:  [B, C]ᵀ = M [1, η_s]ᵀ,
 * r = (η₀B − C)/(η₀B + C), t = 2η₀/(η₀B + C), R = |r|², T = Re(η_s)/Re(η₀) · |t|², A = 1 − R − T.
 * For a planar stack RCWA reduces to this (the `harmonics` parameter is accepted but unused).
 */

export interface Cx {
  re: number;
  im: number;
}

const cx = (re: number, im = 0): Cx => ({ re, im });
const add = (a: Cx, b: Cx): Cx => ({ re: a.re + b.re, im: a.im + b.im });
const sub = (a: Cx, b: Cx): Cx => ({ re: a.re - b.re, im: a.im - b.im });
const mul = (a: Cx, b: Cx): Cx => ({
  re: a.re * b.re - a.im * b.im,
  im: a.re * b.im + a.im * b.re,
});
const div = (a: Cx, b: Cx): Cx => {
  const d = b.re * b.re + b.im * b.im;
  return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
};
const abs2 = (a: Cx): number => a.re * a.re + a.im * a.im;
/** Principal square root with Im ≥ 0. */
function csqrt(a: Cx): Cx {
  const m = Math.hypot(a.re, a.im);
  const re = Math.sqrt(Math.max(0, (m + a.re) / 2));
  const im = Math.sqrt(Math.max(0, (m - a.re) / 2));
  return { re, im: a.im < 0 ? -im : im };
}
const ccos = (a: Cx): Cx => ({
  re: Math.cos(a.re) * Math.cosh(a.im),
  im: -Math.sin(a.re) * Math.sinh(a.im),
});
const csin = (a: Cx): Cx => ({
  re: Math.sin(a.re) * Math.cosh(a.im),
  im: Math.cos(a.re) * Math.sinh(a.im),
});
const I: Cx = { re: 0, im: 1 };

export interface OpticalLayerSpec {
  /** Refractive index n. */
  n: number;
  /** Extinction coefficient κ (≥ 0). */
  k?: number;
  /** Thickness in nm. */
  d: number;
}

export interface OpticalStack {
  nIncident: number;
  layers: readonly OpticalLayerSpec[];
  nSubstrate: number;
  kSubstrate?: number;
  /** Incidence angle in degrees (0 = normal). */
  angleDeg?: number;
}

export interface SpectrumPoint {
  R: number;
  T: number;
  A: number;
  r: Cx;
  t: Cx;
}

/** Per-layer quantities that do not depend on the depth coordinate. */
interface LayerOptics {
  eta: Cx;
  /** k₀·ñ·cosθ in 1/nm (phase per nm). */
  kz: Cx;
  d: number;
}

function prepare(stack: OpticalStack, lambdaNm: number) {
  const theta = ((stack.angleDeg ?? 0) * Math.PI) / 180;
  const k0 = (2 * Math.PI) / lambdaNm;
  const sinNom = stack.nIncident * Math.sin(theta);
  const cosOf = (n: Cx): Cx => {
    const s = div(cx(sinNom), n);
    return csqrt(sub(cx(1), mul(s, s)));
  };
  const cos0 = Math.cos(theta);
  const eta0 = cx(stack.nIncident * cos0);
  const layers: LayerOptics[] = stack.layers.map((l) => {
    const n = cx(l.n, l.k ?? 0);
    const c = cosOf(n);
    const nc = mul(n, c);
    return { eta: nc, kz: { re: k0 * nc.re, im: k0 * nc.im }, d: l.d };
  });
  const ns = cx(stack.nSubstrate, stack.kSubstrate ?? 0);
  const etaS = mul(ns, cosOf(ns));
  return { eta0, layers, etaS };
}

/** Propagation of (E, H) through depth `z` of a layer: forward transfer matrix. */
function propagate(layer: LayerOptics, z: number, e: Cx, h: Cx): { e: Cx; h: Cx } {
  const delta: Cx = { re: layer.kz.re * z, im: layer.kz.im * z };
  const c = ccos(delta);
  const s = csin(delta);
  // [E; H](z) = [[cos, i sin/η], [iη sin, cos]] [E; H](0)
  return {
    e: add(mul(c, e), mul(mul(I, div(s, layer.eta)), h)),
    h: add(mul(mul(I, mul(layer.eta, s)), e), mul(c, h)),
  };
}

/** Reflection/transmission of the stack at one wavelength. */
export function spectrumAt(stack: OpticalStack, lambdaNm: number): SpectrumPoint {
  const { eta0, layers, etaS } = prepare(stack, lambdaNm);
  // M = Π M_j (incident → substrate), M_j = [[cos, −i sin/η], [−iη sin, cos]].
  let m00 = cx(1);
  let m01 = cx(0);
  let m10 = cx(0);
  let m11 = cx(1);
  for (const l of layers) {
    const delta: Cx = { re: l.kz.re * l.d, im: l.kz.im * l.d };
    const c = ccos(delta);
    const s = csin(delta);
    const a01 = mul(cx(0, -1), div(s, l.eta));
    const a10 = mul(cx(0, -1), mul(l.eta, s));
    const n00 = add(mul(m00, c), mul(m01, a10));
    const n01 = add(mul(m00, a01), mul(m01, c));
    const n10 = add(mul(m10, c), mul(m11, a10));
    const n11 = add(mul(m10, a01), mul(m11, c));
    m00 = n00;
    m01 = n01;
    m10 = n10;
    m11 = n11;
  }
  const B = add(m00, mul(m01, etaS));
  const C = add(m10, mul(m11, etaS));
  const den = add(mul(eta0, B), C);
  const r = div(sub(mul(eta0, B), C), den);
  const t = div(mul(cx(2), eta0), den);
  const R = abs2(r);
  const T = (etaS.re / eta0.re) * abs2(t);
  return { R, T, A: 1 - R - T, r, t };
}

/**
 * |E_y| at depth points of every layer (cell-centred, `pointsPerLayer` per layer), in units of the
 * incident amplitude. Returns the z-grid (nm, from the first interface) and |E|.
 */
export function fieldAt(
  stack: OpticalStack,
  lambdaNm: number,
  pointsPerLayer: number,
): { z: Float64Array; absE: Float64Array } {
  const { eta0, layers } = prepare(stack, lambdaNm);
  const { r } = spectrumAt(stack, lambdaNm);
  let e = add(cx(1), r);
  let h = mul(eta0, sub(cx(1), r));
  const z = new Float64Array(layers.length * pointsPerLayer);
  const absE = new Float64Array(layers.length * pointsPerLayer);
  let z0 = 0;
  let idx = 0;
  for (const l of layers) {
    for (let q = 0; q < pointsPerLayer; q++) {
      const depth = (l.d * (q + 0.5)) / pointsPerLayer;
      const f = propagate(l, depth, e, h);
      z[idx] = z0 + depth;
      absE[idx] = Math.sqrt(abs2(f.e));
      idx++;
    }
    const end = propagate(l, l.d, e, h);
    e = end.e;
    h = end.h;
    z0 += l.d;
  }
  return { z, absE };
}

/** Layer boundaries z_j (nm, first interface at 0): [0, d₁, d₁+d₂, …]. */
export function layerEdges(stack: OpticalStack): number[] {
  const edges = [0];
  for (const l of stack.layers) edges.push((edges.at(-1) as number) + l.d);
  return edges;
}

/** n(z) at the depth points returned by {@link fieldAt}. */
export function indexAtDepth(stack: OpticalStack, pointsPerLayer: number): Float64Array {
  const out = new Float64Array(stack.layers.length * pointsPerLayer);
  stack.layers.forEach((l, j) => {
    for (let q = 0; q < pointsPerLayer; q++) out[j * pointsPerLayer + q] = l.n;
  });
  return out;
}
