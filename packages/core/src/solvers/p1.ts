/**
 * P1 — 1D diffusion with the analytic Gaussian solution (SPEC §4, thesis 4.2, tables 4.1/4.2).
 *
 *   u_t = D u_xx on [−1, 1],  u(x, 0) = δ(x)  ⇒  u = (4πDt)^{−1/2} exp(−x² / (4Dt)).
 *
 * δ(x) is not representable, so the run starts from the analytic profile at a small t₀, with the
 * initial node values taken as exact dual-cell averages of that Gaussian (mass-conserving even
 * when σ(t₀) < h). Variants:
 *  - `reference`: the analytic solution itself;
 *  - `uniform`:   explicit FDM, h = 0.01, Δt = 0.001 (CFL-clamped);
 *  - `adaptive`:  explicit FDM on a dyadic adaptive mesh (Δx ∈ [h_min, h_max]), heuristic Δx
 *                 controller with the thesis' thresholds η_th = 0.05 / η_low = 0.01.
 */
import type { ModelResult } from "../control.ts";
import { maxError, relativeL2Error, relativePointError } from "../metrics/index.ts";
import type { SolveContext } from "../modules.ts";
import type { ProblemSpecOf } from "../problems.ts";
import { HeuristicDxController } from "./controller.ts";
import {
  baseMesh,
  DiffusionEngine,
  type DyadicSpec,
  dyadicSpec,
  type MarchStats,
  march,
  type RemeshOptions,
  uniformMesh,
} from "./diffusion.ts";
import { erf, erfc, interpAt, interpOnto, linspace } from "./math.ts";
import { checkpoint, SolverInputError, timed } from "./runtime.ts";
import { DENSE_POINTS, type RunOverrides, type Variant } from "./types.ts";

/** Analytic solution of P1. */
export function analyticP1(D: number, x: number, t: number): number {
  return Math.exp(-(x * x) / (4 * D * t)) / Math.sqrt(4 * Math.PI * D * t);
}

/** Gaussian mass ∫ₐᵇ G(x, t₀) dx with variance 2Dt₀, via erf/erfc without tail cancellation. */
function gaussMass(a: number, b: number, s: number): number {
  if (a >= 0) return 0.5 * (erfc(a / s) - erfc(b / s));
  if (b <= 0) return 0.5 * (erfc(-b / s) - erfc(-a / s));
  return 0.5 * (erf(b / s) - erf(a / s));
}

/** Node values = dual-cell averages of the analytic Gaussian at t₀ (Dirichlet-0 end nodes). */
export function initialNodes(D: number, t0: number, x: Float64Array): Float64Array {
  const n = x.length;
  const s = 2 * Math.sqrt(D * t0);
  const u = new Float64Array(n);
  for (let j = 1; j < n - 1; j++) {
    const xl = 0.5 * ((x[j - 1] as number) + (x[j] as number));
    const xr = 0.5 * ((x[j] as number) + (x[j + 1] as number));
    u[j] = gaussMass(xl, xr, s) / (xr - xl);
  }
  return u;
}

/**
 * Validates the P1 inputs (report times beyond t₀, domain wide enough for the infinite-domain
 * analytic reference, probes inside the domain) and returns the sorted report times.
 */
export function checkP1Inputs(p: ProblemSpecOf<"P1">["params"]): number[] {
  const [a, b] = p.domain;
  const { D, t0 } = p;
  const times = [...p.times].sort((u, v) => u - v);
  if (times[0] !== undefined && times[0] <= t0) {
    throw new SolverInputError(`report times must exceed t0 = ${t0}`);
  }
  const sigmaEnd = Math.sqrt(2 * D * (times[times.length - 1] as number));
  if (!(a < 0 && b > 0) || Math.min(-a, b) < 6 * sigmaEnd) {
    throw new SolverInputError(
      `domain [${a}, ${b}] must contain 0 with at least 6σ = ${(6 * sigmaEnd).toPrecision(3)} on each side (the analytic reference is the infinite-domain Gaussian)`,
    );
  }
  for (const x of p.probes) {
    if (x < a || x > b) throw new SolverInputError(`probe x = ${x} lies outside [${a}, ${b}]`);
  }
  return times;
}

interface Snapshot {
  t: number;
  x: Float64Array;
  u: Float64Array;
}

export function runP1(
  spec: ProblemSpecOf<"P1">,
  variant: Variant,
  ctx: SolveContext,
  o: RunOverrides = {},
): ModelResult {
  if (variant === "coarse") {
    throw new SolverInputError("variant 'coarse' is not defined for P1 (use uniform|adaptive)");
  }
  const p = spec.params;
  const [a, b] = p.domain;
  const { D, t0 } = p;
  const times = checkP1Inputs(p);
  const dense = linspace(a, b, DENSE_POINTS);
  const tEnd = times[times.length - 1] as number;
  const snapshots: Snapshot[] = [];
  let stats: MarchStats | undefined;
  let wallMs = 0;
  let descriptor: Record<string, unknown> = {};

  checkpoint(ctx, 0, "setup");
  if (variant === "reference") {
    const analyticNodes = dense;
    for (const t of times) {
      const u = new Float64Array(analyticNodes.length);
      for (let i = 0; i < u.length; i++) u[i] = analyticP1(D, analyticNodes[i] as number, t);
      snapshots.push({ t, x: analyticNodes, u });
    }
    descriptor = { kind: "analytic", points: analyticNodes.length };
  } else {
    const adaptive = variant === "adaptive";
    const dt = o.tau ?? p.uniform.dt;
    const cflLimit = 0.45;
    const engine = new DiffusionEngine({ conductivity: () => D });
    let remesh: RemeshOptions | undefined;
    let dspec: DyadicSpec | undefined;
    const timedRun = timed(ctx, () => {
      if (adaptive) {
        const hMin = o.hMin ?? p.adaptive.hMin;
        const hMax = o.hMax ?? p.adaptive.hMax;
        dspec = dyadicSpec(a, b, hMin, hMax);
        const mesh = baseMesh(dspec);
        engine.setMesh(mesh, initialNodes(D, t0, mesh.x));
        remesh = {
          controller: new HeuristicDxController(["gradient", "jump"]),
          spec: dspec,
          every: p.adaptive.remeshEvery,
          dxMin: dspec.dxFinest,
          dxMax: dspec.dxBase,
          splitThreshold: p.adaptive.splitThreshold,
          mergeThreshold: p.adaptive.mergeThreshold,
        };
      } else {
        const h = o.h ?? p.uniform.h;
        const cells = Math.max(2, Math.round((b - a) / h));
        const mesh = uniformMesh(a, b, cells);
        engine.setMesh(mesh, initialNodes(D, t0, mesh.x));
      }
      const marchOpt = {
        t0,
        T: tEnd,
        scheme: "explicit" as const,
        dt,
        cflLimit,
        snapshots: times,
        ctx,
        onSnapshot: (t: number, e: DiffusionEngine) =>
          snapshots.push({ t, x: Float64Array.from(e.x), u: Float64Array.from(e.u) }),
      };
      return march(
        engine,
        remesh
          ? {
              ...marchOpt,
              remesh,
              initialValues: (x: Float64Array) => initialNodes(D, t0, x),
            }
          : marchOpt,
      );
    });
    stats = timedRun.value;
    wallMs = timedRun.ms;
    descriptor = dspec
      ? {
          kind: "adaptive-dyadic",
          baseCells: dspec.baseCells,
          maxLevel: dspec.maxLevel,
          dxBase: dspec.dxBase,
          dxFinest: dspec.dxFinest,
          controller: "heuristic",
          indicator: "max(|g_i|/max|g|, max(|Δg|)/max|g|)",
          splitThreshold: p.adaptive.splitThreshold,
          mergeThreshold: p.adaptive.mergeThreshold,
          remeshEvery: p.adaptive.remeshEvery,
        }
      : { kind: "uniform", h: o.h ?? p.uniform.h };
  }
  checkpoint(ctx, 0.9, "postprocess");

  // Errors against the analytic solution.
  const probeRows: Array<Record<string, number | boolean>> = [];
  const errorsByTime: Record<string, Record<string, number>> = {};
  let maxRelAll = 0;
  let l2All = 0;
  let maxAbsAll = 0;
  const series: ModelResult["series"] = [];
  for (const snap of snapshots) {
    const exactDense = new Float64Array(DENSE_POINTS);
    for (let i = 0; i < DENSE_POINTS; i++)
      exactDense[i] = analyticP1(D, dense[i] as number, snap.t);
    const numDense = interpOnto(snap.x, snap.u, dense);
    const peak = analyticP1(D, 0, snap.t);
    let maxRelT = 0;
    for (const x of p.probes) {
      const analytic = analyticP1(D, x, snap.t);
      const numeric = interpAt(snap.x, snap.u, x);
      const e = relativePointError(numeric, analytic, { scale: peak });
      maxRelT = Math.max(maxRelT, e.percent);
      probeRows.push({
        t: snap.t,
        x,
        analytic,
        numeric,
        relativeErrorPercent: e.percent,
        fallback: e.fallback,
      });
    }
    const l2Pct = relativeL2Error(numDense, exactDense) * 100;
    const maxAbs = maxError(numDense, exactDense);
    errorsByTime[String(snap.t)] = {
      maxRelativeErrorPercent: maxRelT,
      relativeL2Percent: l2Pct,
      maxAbsError: maxAbs,
    };
    maxRelAll = Math.max(maxRelAll, maxRelT);
    l2All = Math.max(l2All, l2Pct);
    maxAbsAll = Math.max(maxAbsAll, maxAbs);
    series.push({
      name: `numeric (t=${snap.t})`,
      x: Array.from(snap.x),
      y: Array.from(snap.u),
      unit: { x: "x", y: "u" },
    });
    series.push({
      name: `analytic (t=${snap.t})`,
      x: Array.from(dense),
      y: Array.from(exactDense),
      unit: { x: "x", y: "u" },
    });
  }
  if (stats && stats.nodeHistory.length > 1) {
    series.push({
      name: "nodes(t)",
      x: stats.nodeHistory.map(([t]) => t),
      y: stats.nodeHistory.map(([, n]) => n),
      unit: { x: "t", y: "nodes" },
    });
  }

  const finalNodes = snapshots.at(-1)?.x.length ?? dense.length;
  const nodesMean = stats && stats.steps > 0 ? stats.nodeSteps / stats.steps : finalNodes;
  const scalars: Record<string, number> = {
    nodes: finalNodes,
    nodesMean,
    nodesMax: stats?.nodesMax ?? finalNodes,
    nodesMin: stats?.nodesMin ?? finalNodes,
    steps: stats?.steps ?? 0,
    nodeSteps: stats?.nodeSteps ?? 0,
    dtMin: stats && Number.isFinite(stats.dtMin) ? stats.dtMin : 0,
    dtMax: stats?.dtMax ?? 0,
    cflMax: stats?.cflMax ?? 0,
    hMin: stats?.dxMin ?? (b - a) / (finalNodes - 1),
    hMax: stats?.dxMax ?? (b - a) / (finalNodes - 1),
    remeshes: stats?.remeshes ?? 0,
    maxRelativeErrorPercent: maxRelAll,
    relativeL2Percent: l2All,
    maxAbsError: maxAbsAll,
  };
  checkpoint(ctx, 1, "done");
  return {
    problem: "P1",
    method: variant === "adaptive" ? "AdaptiveFDM" : "FDM",
    scalars,
    series,
    fields: [],
    wallTimeMs: wallMs,
    simulated: false,
    meta: {
      variant,
      scheme: variant === "reference" ? "analytic" : "explicit",
      D,
      t0,
      times,
      probes: probeRows,
      errorsByTime,
      grid: descriptor,
      nearZeroFallback: "|u_ref| < 1e-6·max|u_ref| → |Δu| / max|u_ref| · 100 %",
    },
  };
}
