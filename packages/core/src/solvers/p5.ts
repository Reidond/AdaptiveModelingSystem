/**
 * P5 — TE multilayer optics by the transfer-matrix method (thesis 4.2, 4.5; figs 4.3, 4.4, 4.14).
 *
 * Stack: incident medium (air) → layers → substrate; λ ∈ [400, 800] nm, normal incidence by
 * default, complex indices allowed (`layers[].k`, `kSubstrate`). Outputs T(λ), R(λ), A(λ), the
 * |E(z,λ)| field map (`depthPointsPerLayer` points per layer), the stepped n(z) profile and
 * rule-based optimisation recommendations (`recommend.ts`).
 *
 * Variants: `reference` — dense uniform scan (`referenceSamples`, 0.1 nm); `uniform` — `samples`
 * equidistant wavelengths; `adaptive` — curvature-driven bisection (`sampling.ts`). The thesis'
 * "RCWA with 15 harmonics" reduces to TMM for a planar stack; `harmonics` is ignored.
 */
import type { ModelResult } from "../control.ts";
import type { SolveContext } from "../modules.ts";
import type { ProblemSpecOf } from "../problems.ts";
import { linspace } from "./math.ts";
import { recommendFor } from "./recommend.ts";
import { checkpoint, SolverInputError, timed } from "./runtime.ts";
import {
  adaptiveSamples,
  findExtrema,
  peakAccuracy,
  type SpectralSamples,
  uniformSamples,
} from "./sampling.ts";
import { fieldAt, indexAtDepth, layerEdges, type OpticalStack } from "./tmm.ts";
import type { RunOverrides, Variant } from "./types.ts";

/** Minimum topographic prominence (in T) for a feature to count as a peak/dip. */
export const PEAK_PROMINENCE = 5e-3;

export function stackOf(p: ProblemSpecOf<"P5">["params"]): OpticalStack {
  return {
    nIncident: p.nIncident,
    layers: p.layers.map((l) => ({ n: l.n, k: l.k ?? 0, d: l.d })),
    nSubstrate: p.nSubstrate,
    kSubstrate: p.kSubstrate,
    angleDeg: p.angleDeg,
  };
}

/** Dense scan used as the truth of the peak-position accuracy measure. */
export function referenceScan(
  p: ProblemSpecOf<"P5">["params"],
  samples = p.referenceSamples,
): SpectralSamples {
  return uniformSamples(stackOf(p), p.lambda[0], p.lambda[1], samples);
}

export function runP5(
  spec: ProblemSpecOf<"P5">,
  variant: Variant,
  ctx: SolveContext,
  o: RunOverrides = {},
): ModelResult {
  if (variant === "coarse") {
    throw new SolverInputError(
      "variant 'coarse' is not defined for P5 (use reference|uniform|adaptive)",
    );
  }
  const p = spec.params;
  const stack = stackOf(p);
  const [lo, hi] = p.lambda;
  const pts = p.depthPointsPerLayer;
  const nz = stack.layers.length * pts;

  checkpoint(ctx, 0, "setup");
  let samples: SpectralSamples | undefined;
  let map: Float64Array = new Float64Array(0);
  let zGrid: Float64Array = new Float64Array(0);
  /** Wavelengths of the |E| map: the sample grid (the reference uses the uniform `samples` grid). */
  let mapLambda: number[] = [];
  const run = timed(ctx, () => {
    if (variant === "reference") {
      samples = uniformSamples(stack, lo, hi, p.referenceSamples);
    } else if (variant === "uniform") {
      samples = uniformSamples(stack, lo, hi, p.samples);
    } else {
      samples = adaptiveSamples(stack, lo, hi, {
        ...p.adaptive,
        tolerance: o.epsilon ?? p.adaptive.tolerance,
      });
    }
    checkpoint(ctx, 0.5, "field-map");
    mapLambda = variant === "reference" ? Array.from(linspace(lo, hi, p.samples)) : samples.lambda;
    map = new Float64Array(mapLambda.length * nz);
    for (let i = 0; i < mapLambda.length; i++) {
      const f = fieldAt(stack, mapLambda[i] as number, pts);
      map.set(f.absE, i * nz);
      if (i === 0) zGrid = f.z;
    }
  });
  const s = samples as unknown as SpectralSamples;
  checkpoint(ctx, 0.9, "postprocess");

  const nl = s.lambda.length;
  let maxDev = 0;
  let Tmax = Number.NEGATIVE_INFINITY;
  let Tmin = Number.POSITIVE_INFINITY;
  let lTmax = lo;
  let lTmin = lo;
  let sumT = 0;
  let sumR = 0;
  for (let i = 0; i < nl; i++) {
    const T = s.T[i] as number;
    const R = s.R[i] as number;
    maxDev = Math.max(maxDev, Math.abs(1 - R - T));
    sumT += T;
    sumR += R;
    if (T > Tmax) {
      Tmax = T;
      lTmax = s.lambda[i] as number;
    }
    if (T < Tmin) {
      Tmin = T;
      lTmin = s.lambda[i] as number;
    }
  }
  // Field-map summary.
  let eMax = 0;
  let eMaxLambda = lo;
  let eMaxZ = 0;
  let eSum = 0;
  const nMap = mapLambda.length;
  for (let i = 0; i < nMap; i++) {
    for (let q = 0; q < nz; q++) {
      const v = map[i * nz + q] as number;
      eSum += v;
      if (v > eMax) {
        eMax = v;
        eMaxLambda = mapLambda[i] as number;
        eMaxZ = zGrid[q] as number;
      }
    }
  }
  const edges = layerEdges(stack);
  const eMaxLayer = Math.max(
    0,
    edges.findIndex(
      (e, j) => j < stack.layers.length && eMaxZ >= e && eMaxZ < (edges[j + 1] as number),
    ),
  );

  // Peak-position accuracy against the dense truth (skipped for the truth itself).
  const extrema = findExtrema(s.lambda, s.T, { prominence: PEAK_PROMINENCE });
  let peakErrorNm: number | null = null;
  let missedPeaks = 0;
  if (variant !== "reference") {
    const truth = referenceScan(p);
    const acc = peakAccuracy(
      findExtrema(truth.lambda, truth.T, { prominence: PEAK_PROMINENCE }),
      s.lambda,
      s.T,
    );
    peakErrorNm = Number.isFinite(acc.maxErrorNm) ? acc.maxErrorNm : null;
    missedPeaks = acc.missed;
  }

  // Stepped n(z) for display: incident margin, layers, substrate margin.
  const margin = 50;
  const stepZ: number[] = [-margin, 0];
  const stepN: number[] = [stack.nIncident, stack.nIncident];
  stack.layers.forEach((l, j) => {
    stepZ.push(edges[j] as number, edges[j + 1] as number);
    stepN.push(l.n, l.n);
  });
  const total = edges.at(-1) as number;
  stepZ.push(total, total + margin);
  stepN.push(stack.nSubstrate, stack.nSubstrate);

  const rec = recommendFor(stack, [lo, hi], { T: s.T });
  checkpoint(ctx, 1, "done");
  return {
    problem: "P5",
    method: "TMM",
    scalars: {
      samples: nl,
      evaluations: s.evaluations,
      meanT: sumT / nl,
      meanR: sumR / nl,
      Tmax,
      lambdaTmax: lTmax,
      Tmin,
      lambdaTmin: lTmin,
      maxEnergyDeviation: maxDev,
      fieldMaxAbsE: eMax,
      fieldMaxLambdaNm: eMaxLambda,
      fieldMaxZNm: eMaxZ,
      fieldMaxLayer: eMaxLayer + 1,
      fieldMeanAbsE: eSum / Math.max(1, nMap * nz),
      extrema: extrema.length,
      peakErrorNm: peakErrorNm ?? -1,
      missedPeaks,
    },
    series: [
      { name: "T(λ)", x: s.lambda, y: s.T, unit: { x: "nm", y: "T" } },
      { name: "R(λ)", x: s.lambda, y: s.R, unit: { x: "nm", y: "R" } },
      {
        name: "A(λ)",
        x: s.lambda,
        y: s.T.map((T, i) => 1 - T - (s.R[i] as number)),
        unit: { x: "nm", y: "A" },
      },
      { name: "n(z)", x: stepZ, y: stepN, unit: { x: "nm", y: "n" } },
      {
        name: "λ of |E| map",
        x: mapLambda.map((_, i) => i),
        y: mapLambda,
        unit: { x: "index", y: "nm" },
      },
      {
        name: "z grid",
        x: Array.from(zGrid, (_, i) => i),
        y: Array.from(zGrid),
        unit: { x: "index", y: "nm" },
      },
      {
        name: "n at z grid",
        x: Array.from(zGrid),
        y: Array.from(indexAtDepth(stack, pts)),
        unit: { x: "nm", y: "n" },
      },
    ],
    fields: [{ name: "|E|(λ,z)", shape: [nMap, nz], data: Array.from(map) }],
    wallTimeMs: run.ms,
    simulated: false,
    meta: {
      variant,
      polarization: "TE",
      method: "TMM (planar RCWA reduces to TMM; harmonics ignored)",
      stack: {
        nIncident: stack.nIncident,
        nSubstrate: stack.nSubstrate,
        kSubstrate: stack.kSubstrate ?? 0,
        angleDeg: stack.angleDeg ?? 0,
        layers: stack.layers,
        edgesNm: edges,
      },
      sampling:
        variant === "adaptive"
          ? {
              kind: "adaptive-bisection",
              ...p.adaptive,
              tolerance: o.epsilon ?? p.adaptive.tolerance,
            }
          : { kind: "uniform", points: nl },
      extrema: extrema,
      recommendations: rec,
    },
  };
}
