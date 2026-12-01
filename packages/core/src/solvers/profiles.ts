/**
 * Conductivity profiles k(x) of P3 (thesis 4.3, table 4.3), x ∈ [0, L]:
 *
 *   A — two-layer jump at x = L/2:           k = k₀ (left), c·k₀ (right)        (c = `contrast`)
 *   B — three-layer, interfaces at 0.3L, 0.7L: k = k₀, c·k₀, √c·k₀
 *   C — smooth sinusoid:                     k = k₀ (1 + a·sin(6πx/L))           (a = `amplitude`)
 *   D — seeded correlated noise:             k = k₀ exp(s·g(x)),  g ~ N(0,1), Gaussian covariance
 *                                            exp(−r²/(2ℓ²)) built from a random Fourier series.
 *
 * The cell-effective conductivity is the harmonic mean over the cell, k_eff = Δx / ∫ dx/k, which
 * is the exact series-resistance value for layered media (computed exactly there, by Gauss–Legendre
 * quadrature elsewhere).
 */
import { gauss3, mulberry32, normalSampler } from "./math.ts";

export interface ProfileConfig {
  profile: "A" | "B" | "C" | "D";
  length: number;
  /** Conductivity scale k₀. */
  kScale: number;
  contrast: number;
  amplitude: number;
  seed: number;
  noise: { correlationLength: number; sigma: number };
}

export interface KProfile {
  id: ProfileConfig["profile"];
  /** Points where k is discontinuous. */
  interfaces: readonly number[];
  k(x: number): number;
  /** Harmonic mean of k over [a, b]. */
  harmonic(a: number, b: number): number;
  /** Largest and smallest k over [0, L] (sampled; exact for piecewise-constant profiles). */
  range(): { min: number; max: number };
}

function layered(
  id: "A" | "B",
  length: number,
  cuts: readonly number[],
  values: readonly number[],
): KProfile {
  const edges = [0, ...cuts, length];
  const kAt = (x: number): number => {
    for (let i = 0; i < cuts.length; i++) if (x < (cuts[i] as number)) return values[i] as number;
    return values[values.length - 1] as number;
  };
  return {
    id,
    interfaces: cuts,
    k: kAt,
    harmonic(a, b) {
      let resistance = 0;
      for (let i = 0; i < values.length; i++) {
        const lo = Math.max(a, edges[i] as number);
        const hi = Math.min(b, edges[i + 1] as number);
        if (hi > lo) resistance += (hi - lo) / (values[i] as number);
      }
      return (b - a) / resistance;
    },
    range: () => ({ min: Math.min(...values), max: Math.max(...values) }),
  };
}

function smooth(id: "C" | "D", k: (x: number) => number, length: number): KProfile {
  let range: { min: number; max: number } | undefined;
  return {
    id,
    interfaces: [],
    k,
    harmonic(a, b) {
      // Cells are much smaller than the profile's length scales; 2 panels of 3-point Gauss
      // are accurate to ~1e-12 relative.
      const integral = gauss3((x) => 1 / k(x), a, b, 2);
      return (b - a) / integral;
    },
    range() {
      if (!range) {
        let min = Number.POSITIVE_INFINITY;
        let max = 0;
        const m = 4000;
        for (let i = 0; i <= m; i++) {
          const v = k((length * i) / m);
          min = Math.min(min, v);
          max = Math.max(max, v);
        }
        range = { min, max };
      }
      return range;
    },
  };
}

/**
 * Random Fourier series g(x) = Σ_m a_m (ξ_m cos(2πmx/L) + ζ_m sin(2πmx/L)) with ξ, ζ ~ N(0,1) drawn
 * from mulberry32(seed) via Box–Muller, a_m² ∝ exp(−(2πmℓ/L)²/2) normalised to Σ a_m² = 1.
 */
export function noiseSeries(
  seed: number,
  length: number,
  correlationLength: number,
): (x: number) => number {
  const modes = Math.max(4, Math.ceil((7 * length) / (2 * Math.PI * correlationLength)));
  const amp = new Float64Array(modes);
  let norm = 0;
  for (let m = 1; m <= modes; m++) {
    const w = (2 * Math.PI * m * correlationLength) / length;
    const a2 = Math.exp(-(w * w) / 2);
    amp[m - 1] = a2;
    norm += a2;
  }
  const normal = normalSampler(mulberry32(seed));
  const xi = new Float64Array(modes);
  const zeta = new Float64Array(modes);
  for (let m = 0; m < modes; m++) {
    xi[m] = normal();
    zeta[m] = normal();
  }
  return (x: number): number => {
    let s = 0;
    for (let m = 1; m <= modes; m++) {
      const ph = (2 * Math.PI * m * x) / length;
      s +=
        Math.sqrt((amp[m - 1] as number) / norm) *
        ((xi[m - 1] as number) * Math.cos(ph) + (zeta[m - 1] as number) * Math.sin(ph));
    }
    return s;
  };
}

export function makeProfile(c: ProfileConfig): KProfile {
  const { length: L, kScale: k0 } = c;
  switch (c.profile) {
    case "A":
      return layered("A", L, [0.5 * L], [k0, c.contrast * k0]);
    case "B":
      return layered("B", L, [0.3 * L, 0.7 * L], [k0, c.contrast * k0, Math.sqrt(c.contrast) * k0]);
    case "C":
      return smooth("C", (x) => k0 * (1 + c.amplitude * Math.sin((6 * Math.PI * x) / L)), L);
    case "D": {
      const g = noiseSeries(c.seed, L, c.noise.correlationLength);
      return smooth("D", (x) => k0 * Math.exp(c.noise.sigma * g(x)), L);
    }
  }
}
