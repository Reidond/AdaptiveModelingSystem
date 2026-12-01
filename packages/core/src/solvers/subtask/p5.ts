/**
 * P5 subtask: TE transfer-matrix spectrum of the planar stack on a wavelength band [λ₀', λ₁'] (the
 * "subdomain" of P5), sampled on a uniform grid of spacing h, or — when the spec asks for adaptive
 * sampling (`params.adaptiveSampling`, default true) — by curvature-driven bisection started from
 * spacing-h samples. The |E(z,λ)| map is evaluated at every sample like in `runP5` (it is most of
 * the cost, and what the decomposition's node count `samples·layers·depth points` models).
 *
 * Reference: the dense uniform scan (`referenceSamples`, 0.1 nm), computed once per spec and cached.
 * No interface data is needed: TMM is pointwise in λ, so bands are independent.
 *
 * Error: the combined (T, R) relative L2 norm,
 *   sqrt( mean_band[(T_num − T_ref)² + (R_num − R_ref)²] / mean_Ω[T_ref² + R_ref²] ),
 * with the numeric spectra interpolated linearly onto the reference nodes of the band (half-open
 * bands [λ₀', λ₁'); the last band includes its right end). The adaptive sampler is run with
 * tolerance ε/2 because its criterion bounds the *peak* interpolation error of T and R separately
 * while this norm is a root-mean-square of both.
 */
import type { ModelResult } from "../../control.ts";
import type { ProblemSpecOf } from "../../problems.ts";
import { interpOnto } from "../math.ts";
import { referenceScan, stackOf } from "../p5.ts";
import { checkpoint, SolverInputError, timed } from "../runtime.ts";
import { adaptiveSamples, type SpectralSamples, uniformSamples } from "../sampling.ts";
import { fieldAt } from "../tmm.ts";
import {
  epsilonOf,
  intervalOf,
  LruCache,
  memoryMB,
  REFERENCE_CACHE_SIZE,
  type SubtaskRequest,
  stableStringify,
  stepOf,
  subtaskResult,
} from "./common.ts";

type P5Spec = ProblemSpecOf<"P5">;

export interface P5Reference {
  scan: SpectralSamples;
  /** mean over the scan of T² + R². */
  meanSquare: number;
}

const referenceCache = new LruCache<P5Reference>(REFERENCE_CACHE_SIZE);

export function referenceP5(p: P5Spec["params"]): P5Reference {
  const key = stableStringify({
    angleDeg: p.angleDeg,
    lambda: p.lambda,
    nIncident: p.nIncident,
    nSubstrate: p.nSubstrate,
    kSubstrate: p.kSubstrate,
    layers: p.layers,
    referenceSamples: p.referenceSamples,
  });
  return referenceCache.getOrCreate(key, () => {
    const scan = referenceScan(p);
    let s = 0;
    for (let i = 0; i < scan.lambda.length; i++) {
      s += (scan.T[i] as number) ** 2 + (scan.R[i] as number) ** 2;
    }
    if (!Number.isFinite(s)) {
      throw new SolverInputError(
        "P5: the reference spectrum is not finite (NaN/∞ in T or R) — check n, k and the thicknesses of the stack",
      );
    }
    return { scan, meanSquare: s / scan.lambda.length };
  });
}

/** Indices [first, last] of the reference nodes inside the band (empty when first > last). */
function bandIndices(
  lambda0: number,
  step: number,
  count: number,
  lo: number,
  hi: number,
  closed: boolean,
): [number, number] {
  const first = Math.max(0, Math.ceil((lo - lambda0) / step - 1e-9));
  const last = closed
    ? Math.min(count - 1, Math.floor((hi - lambda0) / step + 1e-9))
    : Math.min(count - 1, Math.ceil((hi - lambda0) / step - 1e-9) - 1);
  return [first, last];
}

/**
 * Combined-norm error of sampled spectra against the reference scan on nodes [first, last]:
 * returns (mean over the nodes of (ΔT)² + (ΔR)², number of nodes).
 */
export function spectrumMeanSquare(
  ref: SpectralSamples,
  samples: { lambda: readonly number[]; T: readonly number[]; R: readonly number[] },
  first: number,
  last: number,
): { meanSquare: number; count: number } {
  const count = Math.max(0, last - first + 1);
  if (count === 0) return { meanSquare: 0, count: 0 };
  const lam = Float64Array.from(ref.lambda.slice(first, last + 1));
  const numT = interpOnto(samples.lambda, samples.T, lam);
  const numR = interpOnto(samples.lambda, samples.R, lam);
  let s = 0;
  for (let k = 0; k < count; k++) {
    const dT = (numT[k] as number) - (ref.T[first + k] as number);
    const dR = (numR[k] as number) - (ref.R[first + k] as number);
    s += dT * dT + dR * dR;
  }
  return { meanSquare: s / count, count };
}

export function solveP5Subtask(spec: P5Spec, req: SubtaskRequest): ModelResult {
  const { ctx, method, subtask } = req;
  const p = spec.params;
  const [l0, l1] = p.lambda;
  const [lo, hi] = intervalOf(subtask, l0, l1);
  const stack = stackOf(p);
  const adaptive = p.adaptiveSampling;
  const h = stepOf(req, (l1 - l0) / (p.samples - 1));
  const epsilon = epsilonOf(req, spec);
  const length = hi - lo;
  const pts = p.depthPointsPerLayer;
  const nz = stack.layers.length * pts;

  checkpoint(ctx, 0, "setup");
  const reference = referenceP5(p);
  let fieldMaxAbsE = 0;
  const run = timed(ctx, () => {
    const initial = Math.max(adaptive ? 3 : 2, Math.round(length / h) + 1);
    const samples = adaptive
      ? adaptiveSamples(stack, lo, hi, {
          initialPoints: initial,
          tolerance: 0.5 * epsilon,
          minStepNm: p.adaptive.minStepNm,
          maxPoints: Math.max(8, Math.ceil((p.adaptive.maxPoints * length) / (l1 - l0))),
        })
      : uniformSamples(stack, lo, hi, initial);
    checkpoint(ctx, 0.5, "field-map");
    for (const lambda of samples.lambda) {
      const f = fieldAt(stack, lambda, pts);
      for (let q = 0; q < f.absE.length; q++)
        fieldMaxAbsE = Math.max(fieldMaxAbsE, f.absE[q] as number);
    }
    return samples;
  });
  const samples = run.value;

  checkpoint(ctx, 0.9, "postprocess");
  const scan = reference.scan;
  const step = (l1 - l0) / (scan.lambda.length - 1);
  const closed = hi >= l1 - 1e-9 * Math.max(1, Math.abs(l1));
  const [first, last] = bandIndices(l0, step, scan.lambda.length, lo, hi, closed);
  const { meanSquare, count } = spectrumMeanSquare(scan, samples, first, last);
  const rms = Math.sqrt(meanSquare);
  const refRms = Math.sqrt(reference.meanSquare);
  // An empty band has nothing to compare (error 0). Otherwise the error must be a real number:
  // NaN/∞ spectra or a zero/NaN reference are a broken stack, never "no error".
  const error = count === 0 ? 0 : refRms > 0 ? rms / refRms : rms === 0 ? 0 : Number.NaN;
  if (!Number.isFinite(fieldMaxAbsE)) {
    throw new SolverInputError("P5: the |E(z,λ)| map is not finite (overflow in the layer stack)");
  }

  const n = samples.lambda.length;
  let hMin = Number.POSITIVE_INFINITY;
  let hMax = 0;
  for (let i = 1; i < n; i++) {
    const d = (samples.lambda[i] as number) - (samples.lambda[i - 1] as number);
    hMin = Math.min(hMin, d);
    hMax = Math.max(hMax, d);
  }
  const nodes = n * nz;
  checkpoint(ctx, 1, "done");
  return subtaskResult({
    problem: "P5",
    method,
    subtask,
    reference: "dense-scan",
    wallMs: run.ms,
    scalars: {
      error,
      area: length / (l1 - l0),
      nodes,
      steps: 1,
      nodeSteps: nodes,
      memoryMB: memoryMB(method, nodes),
      meshHMin: Number.isFinite(hMin) ? hMin : 0,
      meshHMax: hMax,
      rmsError: rms,
      referenceRms: refRms,
      samples: n,
      evaluations: samples.evaluations,
      referencePoints: count,
      fieldMaxAbsE,
    },
    series: [
      { name: "T(λ)", x: samples.lambda, y: samples.T, unit: { x: "nm", y: "T" } },
      { name: "R(λ)", x: samples.lambda, y: samples.R, unit: { x: "nm", y: "R" } },
    ],
    meta: {
      band: [lo, hi],
      polarization: "TE",
      sampling: adaptive
        ? {
            kind: "adaptive-bisection",
            initialPoints: Math.max(3, Math.round(length / h) + 1),
            tolerance: 0.5 * epsilon,
            minStepNm: p.adaptive.minStepNm,
          }
        : { kind: "uniform", points: n },
      referenceSamples: scan.lambda.length,
      errorDefinition:
        "sqrt(mean_band[(T−T_ref)² + (R−R_ref)²] / mean_Ω[T_ref² + R_ref²]) on the reference nodes of the band",
    },
  });
}
