/**
 * Shapes exchanged with the profiles Web Worker (`profiles.worker.ts`).
 *
 * `/api/experiments/:id` ships tables and a few spectra, but no solution profiles (u(x,t), k(x),
 * Δx(x), |E(z,λ)|). The figures of the thesis need them, so the page recomputes them in a browser
 * Web Worker with the very same `@ams/core` solvers (deterministic, same default specs as the
 * server) — never from thesis numbers.
 */

export interface Curve {
  x: number[];
  y: number[];
}

/** P1 (t4.1, t4.2): snapshots at the report times. */
export interface P1Data {
  diffusion: number;
  snapshots: {
    t: number;
    /** Analytic solution on a dense grid. */
    analytic: Curve;
    /** Adaptive nodes and values. */
    adaptive: Curve;
    /** Analytic value at the adaptive nodes. */
    adaptiveExact: number[];
    /** Uniform fine nodes (h = 0.01). */
    uniform: Curve;
    uniformExact: number[];
  }[];
  /** Number of nodes of the adaptive run over time. */
  nodeHistory: Curve;
  uniformNodes: number;
}

/** P2 (t4.6): fields at T. */
export interface P2Data {
  time: number;
  exact: Curve;
  fine: Curve;
  coarse: Curve;
  adaptive: Curve;
  nodeHistory: Curve;
}

export type P3ProfileId = "A" | "B" | "C" | "D";

/** P3 (t4.3): per k(x) profile, final fields and the adaptive mesh. */
export interface P3Data {
  profiles: {
    id: P3ProfileId;
    reference: Curve;
    coarse: Curve;
    adaptive: Curve;
    k: Curve;
    /** Cell size of the adaptive mesh at T, at the cell centres. */
    dx: Curve;
  }[];
}

/** P5 (optics): the |E(z,λ)| map (rows thinned in λ) and a per-wavelength summary. */
export interface P5Data {
  lambda: number[];
  z: number[];
  /** Row-major `lambda.length × z.length`. */
  values: number[];
  /** Interior layer interfaces (nm), without the outer edges. */
  interfaces: number[];
  maxValue: number;
  /** Every `stride`-th wavelength sample of the full map is shown. */
  stride: number;
  samples: number;
  summary: { lambda: number; maxAbsE: number; zAtMax: number }[];
}

export interface ProfileMap {
  p1: P1Data;
  p2: P2Data;
  p3: P3Data;
  p5: P5Data;
}
export type ProfileKind = keyof ProfileMap;

export type ProfileRequest = { id: number; kind: ProfileKind };
export type ProfileResponse =
  | { id: number; ok: true; data: ProfileMap[ProfileKind] }
  | { id: number; ok: false; message: string };
