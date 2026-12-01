/**
 * P2 — 1D diffusion on [0, 1] with adaptive cells (thesis 4.5, table 4.6; multi-level
 * decomposition demo).
 *
 *   u_t = D u_xx,  u(0,t) = u(1,t) = 0,  u(x,0) = exp(−(x − c)² / (2w²))   (w = `bump.width`).
 *
 * Variants: `uniform` (h = 0.01), `coarse` (h = 0.05), `adaptive` (dyadic cells Δx ∈ [h_min, h_max],
 * split threshold η_th = 0.05, merge threshold η_low = 0.01 on the normalised gradient / gradient-jump
 * indicator — see `controller.ts`), `reference` (spectral sine-series solution, ~1e-12 accurate).
 * All numerical variants share Δt and the Crank–Nicolson scheme, so the differences are spatial.
 */
import type { ModelResult } from "../control.ts";
import { maxError, relativeL2Error } from "../metrics/index.ts";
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
import { interpOnto, linspace, simpson } from "./math.ts";
import { checkpoint, SolverInputError, timed } from "./runtime.ts";
import type { RunOverrides, Variant } from "./types.ts";

/** Evaluation grid for the "max error" (shared by all variants for a fair comparison). */
const P2_DENSE = 1001;

/** Spectral (Fourier sine series) solution of P2: returns u(x, t). */
export function spectralP2(
  D: number,
  center: number,
  width: number,
): { at: (x: Float64Array, t: number) => Float64Array; modes: number } {
  const modes = Math.min(2000, Math.max(64, Math.ceil(10 / (Math.PI * width))));
  const ic = (x: number) => Math.exp(-((x - center) ** 2) / (2 * width * width));
  const nq = 2 * Math.ceil((40 * modes) / 2);
  const coef = new Float64Array(modes);
  for (let n = 1; n <= modes; n++) {
    coef[n - 1] = 2 * simpson((x) => ic(x) * Math.sin(n * Math.PI * x), 0, 1, Math.max(nq, 4000));
  }
  return {
    modes,
    at(x, t) {
      const out = new Float64Array(x.length);
      for (let n = 1; n <= modes; n++) {
        const decay = Math.exp(-D * (n * Math.PI) ** 2 * t) * (coef[n - 1] as number);
        if (Math.abs(decay) < 1e-18) continue;
        for (let i = 0; i < x.length; i++) {
          out[i] = (out[i] as number) + decay * Math.sin(n * Math.PI * (x[i] as number));
        }
      }
      return out;
    },
  };
}

export function runP2(
  spec: ProblemSpecOf<"P2">,
  variant: Variant,
  ctx: SolveContext,
  o: RunOverrides = {},
): ModelResult {
  const p = spec.params;
  const [a, b] = p.domain;
  if (a !== 0 || b !== 1) {
    // The spectral reference assumes [0, 1]; the numerical variants would work on any interval.
    throw new SolverInputError("P2 supports the domain [0, 1] only (spectral reference)");
  }
  const { D, T } = p;
  const ic = (x: Float64Array): Float64Array => {
    const u = new Float64Array(x.length);
    for (let i = 1; i < x.length - 1; i++) {
      u[i] = Math.exp(-(((x[i] as number) - p.bump.center) ** 2) / (2 * p.bump.width ** 2));
    }
    return u;
  };
  const scheme = o.scheme === "leapfrog" || o.scheme === undefined ? p.scheme : o.scheme;
  const dt = o.tau ?? p.dt;

  checkpoint(ctx, 0, "setup");
  const dense = linspace(0, 1, P2_DENSE);
  const spectral = spectralP2(D, p.bump.center, p.bump.width);
  const exactDense = spectral.at(dense, T);

  let nodesX: Float64Array;
  let nodesU: Float64Array;
  let stats: MarchStats | undefined;
  let wallMs = 0;
  let descriptor: Record<string, unknown>;

  if (variant === "reference") {
    nodesX = dense;
    nodesU = exactDense;
    descriptor = { kind: "spectral", modes: spectral.modes, points: P2_DENSE };
  } else {
    const adaptive = variant === "adaptive";
    const engine = new DiffusionEngine({ conductivity: () => D });
    let dspec: DyadicSpec | undefined;
    const run = timed(ctx, () => {
      let remesh: RemeshOptions | undefined;
      if (adaptive) {
        dspec = dyadicSpec(0, 1, o.hMin ?? p.hMin, o.hMax ?? p.hMax);
        const mesh = baseMesh(dspec);
        engine.setMesh(mesh, ic(mesh.x));
        remesh = {
          controller: new HeuristicDxController(["gradient", "jump"]),
          spec: dspec,
          every: p.remeshEvery,
          dxMin: dspec.dxFinest,
          dxMax: dspec.dxBase,
          splitThreshold: p.splitThreshold,
          mergeThreshold: p.mergeThreshold,
        };
      } else {
        const h =
          o.h ?? (variant === "coarse" ? (p.uniformSteps[1] ?? 0.05) : (p.uniformSteps[0] ?? 0.01));
        const mesh = uniformMesh(0, 1, Math.max(2, Math.round(1 / h)));
        engine.setMesh(mesh, ic(mesh.x));
      }
      const base = {
        t0: 0,
        T,
        scheme,
        dt,
        cflLimit: 0.45,
        ctx,
      };
      return march(engine, remesh ? { ...base, remesh, initialValues: ic } : base);
    });
    stats = run.value;
    wallMs = run.ms;
    nodesX = Float64Array.from(engine.x);
    nodesU = Float64Array.from(engine.u);
    descriptor = dspec
      ? {
          kind: "adaptive-dyadic",
          baseCells: dspec.baseCells,
          maxLevel: dspec.maxLevel,
          dxBase: dspec.dxBase,
          dxFinest: dspec.dxFinest,
          controller: "heuristic",
          indicator: "max(|g_i|/max|g|, max|Δg|/max|g|)",
          splitThreshold: p.splitThreshold,
          mergeThreshold: p.mergeThreshold,
          remeshEvery: p.remeshEvery,
        }
      : { kind: "uniform", h: (b - a) / (nodesX.length - 1) };
  }

  checkpoint(ctx, 0.9, "postprocess");
  const exactAtNodes = spectral.at(nodesX, T);
  const numDense = interpOnto(nodesX, nodesU, dense);
  const maxErr = maxError(numDense, exactDense);
  const maxNodal = maxError(nodesU, exactAtNodes);
  const relL2 = relativeL2Error(numDense, exactDense) * 100;
  const series: ModelResult["series"] = [
    { name: `numeric (t=${T})`, x: Array.from(nodesX), y: Array.from(nodesU) },
    { name: `exact (t=${T})`, x: Array.from(dense), y: Array.from(exactDense) },
  ];
  if (stats && stats.nodeHistory.length > 1) {
    series.push({
      name: "nodes(t)",
      x: stats.nodeHistory.map(([t]) => t),
      y: stats.nodeHistory.map(([, n]) => n),
      unit: { x: "t", y: "nodes" },
    });
  }
  const nodes = nodesX.length;
  checkpoint(ctx, 1, "done");
  return {
    problem: "P2",
    method: variant === "adaptive" ? "AdaptiveFDM" : "FDM",
    scalars: {
      nodes,
      nodesMean: stats && stats.steps > 0 ? stats.nodeSteps / stats.steps : nodes,
      nodesMax: stats?.nodesMax ?? nodes,
      nodesMin: stats?.nodesMin ?? nodes,
      steps: stats?.steps ?? 0,
      nodeSteps: stats?.nodeSteps ?? 0,
      dt: stats?.dtMax ?? 0,
      hMin: stats?.dxMin ?? 1 / (nodes - 1),
      hMax: stats?.dxMax ?? 1 / (nodes - 1),
      remeshes: stats?.remeshes ?? 0,
      maxError: maxErr,
      maxNodalError: maxNodal,
      relativeL2Percent: relL2,
    },
    series,
    fields: [],
    wallTimeMs: wallMs,
    simulated: false,
    meta: {
      variant,
      scheme: variant === "reference" ? "spectral" : scheme,
      maxErrorDefinition: `max |interp(u_num) − u_exact| on a ${P2_DENSE}-point grid at t = T`,
      grid: descriptor,
    },
  };
}
