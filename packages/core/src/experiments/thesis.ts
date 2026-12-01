/**
 * Numbers REPORTED IN THE THESIS (chapter 4 tables), copied verbatim for side-by-side display.
 *
 * Honesty rule (SPEC §9): these values are never used as outputs of any computation. They exist
 * only so the experiment tables can show a labelled "reported in thesis" reference next to the
 * numbers this implementation actually computes.
 */

/** Table 4.1 (t = 0.05): analytic vs numeric (adaptive) — x, u_analytic, u_numeric, δ %. */
export const THESIS_T41 = [
  { x: -1.0, analytic: 0.0891, numeric: 0.0885, relativeErrorPercent: 0.67 },
  { x: -0.5, analytic: 0.1506, numeric: 0.1499, relativeErrorPercent: 0.46 },
  { x: 0.0, analytic: 0.1784, numeric: 0.1782, relativeErrorPercent: 0.11 },
  { x: 0.5, analytic: 0.1506, numeric: 0.1503, relativeErrorPercent: 0.2 },
  { x: 1.0, analytic: 0.0891, numeric: 0.0888, relativeErrorPercent: 0.34 },
] as const;

/** Table 4.2 (t = 0.05): uniform fine reference vs adaptive. */
export const THESIS_T42 = [
  { x: -1.0, reference: 0.0891, adaptive: 0.0887, relativeErrorPercent: 0.45 },
  { x: -0.5, reference: 0.1506, adaptive: 0.1502, relativeErrorPercent: 0.26 },
  { x: 0.0, reference: 0.1784, adaptive: 0.1783, relativeErrorPercent: 0.06 },
  { x: 0.5, reference: 0.1506, adaptive: 0.1503, relativeErrorPercent: 0.2 },
  { x: 1.0, reference: 0.0891, adaptive: 0.0889, relativeErrorPercent: 0.22 },
] as const;

export interface ThesisT43Row {
  Nx: number | string;
  dxMin: number;
  dxMax: number;
  Nt: number;
  timeS: number;
  l2Percent: number;
  maxPercent: number;
  speedup: number;
  meanReward: number | null;
}

/** Table 4.3: P3 per profile — reference fine, uniform coarse, adaptive (PPO+MLP in the thesis). */
export const THESIS_T43: Record<
  "A" | "B" | "C" | "D",
  { reference: ThesisT43Row; coarse: ThesisT43Row; adaptive: ThesisT43Row }
> = {
  A: {
    reference: {
      Nx: 4096,
      dxMin: 2.44e-4,
      dxMax: 2.44e-4,
      Nt: 18000,
      timeS: 120.4,
      l2Percent: 0.0,
      maxPercent: 0.0,
      speedup: 1.0,
      meanReward: null,
    },
    coarse: {
      Nx: 256,
      dxMin: 3.91e-3,
      dxMax: 3.91e-3,
      Nt: 280,
      timeS: 8.3,
      l2Percent: 6.3,
      maxPercent: 11.8,
      speedup: 14.5,
      meanReward: null,
    },
    adaptive: {
      Nx: "~420",
      dxMin: 4.88e-4,
      dxMax: 4.27e-3,
      Nt: 12000,
      timeS: 15.2,
      l2Percent: 1.3,
      maxPercent: 2.7,
      speedup: 7.9,
      meanReward: -0.42,
    },
  },
  B: {
    reference: {
      Nx: 4096,
      dxMin: 2.44e-4,
      dxMax: 2.44e-4,
      Nt: 18000,
      timeS: 139.6,
      l2Percent: 0.0,
      maxPercent: 0.0,
      speedup: 1.0,
      meanReward: null,
    },
    coarse: {
      Nx: 256,
      dxMin: 3.91e-3,
      dxMax: 3.91e-3,
      Nt: 280,
      timeS: 9.1,
      l2Percent: 5.8,
      maxPercent: 10.6,
      speedup: 15.3,
      meanReward: null,
    },
    adaptive: {
      Nx: "~480",
      dxMin: 3.66e-4,
      dxMax: 3.91e-3,
      Nt: 13000,
      timeS: 17.8,
      l2Percent: 1.4,
      maxPercent: 2.9,
      speedup: 7.8,
      meanReward: -0.39,
    },
  },
  C: {
    reference: {
      Nx: 4096,
      dxMin: 2.44e-4,
      dxMax: 2.44e-4,
      Nt: 18000,
      timeS: 131.2,
      l2Percent: 0.0,
      maxPercent: 0.0,
      speedup: 1.0,
      meanReward: null,
    },
    coarse: {
      Nx: 256,
      dxMin: 3.91e-3,
      dxMax: 3.91e-3,
      Nt: 280,
      timeS: 8.6,
      l2Percent: 5.1,
      maxPercent: 9.2,
      speedup: 15.2,
      meanReward: null,
    },
    adaptive: {
      Nx: "~450",
      dxMin: 4.27e-4,
      dxMax: 4.27e-3,
      Nt: 12500,
      timeS: 16.1,
      l2Percent: 1.2,
      maxPercent: 2.4,
      speedup: 8.1,
      meanReward: -0.37,
    },
  },
  D: {
    reference: {
      Nx: 4096,
      dxMin: 2.44e-4,
      dxMax: 2.44e-4,
      Nt: 18000,
      timeS: 159.8,
      l2Percent: 0.0,
      maxPercent: 0.0,
      speedup: 1.0,
      meanReward: null,
    },
    coarse: {
      Nx: 256,
      dxMin: 3.91e-3,
      dxMax: 3.91e-3,
      Nt: 280,
      timeS: 10.0,
      l2Percent: 7.2,
      maxPercent: 13.5,
      speedup: 16.0,
      meanReward: null,
    },
    adaptive: {
      Nx: "~520",
      dxMin: 3.05e-4,
      dxMax: 4.88e-3,
      Nt: 14000,
      timeS: 21.9,
      l2Percent: 1.6,
      maxPercent: 3.2,
      speedup: 7.3,
      meanReward: -0.45,
    },
  },
};

/** Table 4.4: 2D wave amplitude — t, analytic, model, relative error %. */
export const THESIS_T44 = [
  { t: 0.1, analytic: 0.98, model: 0.966, relativeErrorPercent: 1.43 },
  { t: 0.2, analytic: 0.861, model: 0.849, relativeErrorPercent: 1.39 },
  { t: 0.3, analytic: 0.701, model: 0.69, relativeErrorPercent: 1.57 },
  { t: 0.4, analytic: 0.532, model: 0.525, relativeErrorPercent: 1.32 },
  { t: 0.5, analytic: 0.369, model: 0.364, relativeErrorPercent: 1.36 },
] as const;

/** Table 4.6: diffusion on [0,1] — method, nodes, time (s), max error. */
export const THESIS_T46 = {
  uniformFine: { nodes: "101", timeS: 5.6, maxError: 3.2e-4 },
  uniformCoarse: { nodes: "21", timeS: 0.7, maxError: 1.8e-3 },
  adaptive: { nodes: "35–70 (variable)", timeS: 1.2, maxError: 3.5e-4 },
} as const;

/** Fig. 4.14 / section 4.5 text: spectrum deviation and resource claims for adaptive sampling. */
export const THESIS_OPTICS = {
  meanDeviationAdaptivePercent: 1.2,
  meanDeviationUniformPercent: 4.5,
  resourceSavings: "3–5× (table 4.7)",
  resonanceRangeNm: [500, 550],
  localizationLayer: "n = 2.0, 50 nm",
} as const;
