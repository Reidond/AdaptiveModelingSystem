/**
 * P3 — 1D heat conduction in a heterogeneous medium, the RL testbed (thesis 4.3, table 4.3).
 *
 *   u_t = (k(x) u_x)_x,  x ∈ [0, L], t ∈ [0, T],  u(0,t) = u(L,t) = 0,
 *   u(x,0) = exp(−(x − c)²/(2w²)),  k(x) from {@link makeProfile} (A two-layer, B three-layer,
 *   C sinusoidal, D seeded correlated noise).
 *
 * Variants (all share the time grid when implicit, so differences are purely spatial):
 *  - `reference`: uniform `referenceNodes` cells (4096), Crank–Nicolson with a Rannacher start;
 *  - `coarse` / `uniform`: uniform `coarseNodes` cells (256) / `uniformNodes`;
 *  - `adaptive`: dyadic cells Δx ∈ [L/coarseNodes/2^levels, L/coarseNodes] steered by a
 *    {@link DxController} (default: gradient / gradient-jump / flux-jump heuristic). The RL policy
 *    of M3b plugs into the same interface through `overrides.controller`.
 * With `scheme: "explicit"` the step is CFL-limited, αΔt/Δx² ≤ `cflLimit` (default 0.45); the
 * reference is always implicit so it stays fast.
 */
import type { ModelResult } from "../control.ts";
import { fieldErrors } from "../metrics/index.ts";
import type { SolveContext } from "../modules.ts";
import type { ProblemSpecOf } from "../problems.ts";
import { type DxController, HeuristicDxController } from "./controller.ts";
import {
  baseMesh,
  DiffusionEngine,
  type DyadicSpec,
  dyadicSpec,
  type MarchStats,
  march,
  type RemeshOptions,
  type Scheme,
  uniformMesh,
} from "./diffusion.ts";
import { interpOnto, linspace } from "./math.ts";
import { makeProfile } from "./profiles.ts";
import { checkpoint, SolverInputError, timed } from "./runtime.ts";
import type { RunOverrides, Variant } from "./types.ts";

export type P3Overrides = RunOverrides & {
  controller?: DxController;
  /**
   * Observation hook (M3b RL environment): times at which `onSnapshot(t, x, u)` receives the node
   * coordinates and values (live arrays — copy to keep). The final time is always included.
   */
  snapshots?: readonly number[];
  onSnapshot?: (t: number, x: Float64Array, u: Float64Array) => void;
  /** Called after every completed time step (used to record reference boundary traces). */
  onStep?: (t: number, engine: DiffusionEngine) => void;
};

type P3Params = ProblemSpecOf<"P3">["params"];

/** Initial condition at one point: Σ_c exp(−(x − c·L)²/(2w²)) over the pulse centres. */
export function p3Pulse(p: P3Params, x: number): number {
  let v = 0;
  for (const c of p.pulse.centers) {
    v += Math.exp(-((x - c * p.length) ** 2) / (2 * p.pulse.width ** 2));
  }
  return v;
}

/** Name of the series carrying the final-time profile. */
export const P3_FINAL_SERIES = "u(x,T)";

export function runP3(
  spec: ProblemSpecOf<"P3">,
  variant: Variant,
  ctx: SolveContext,
  o: P3Overrides = {},
): ModelResult {
  const p = spec.params;
  const L = p.length;
  const profile = makeProfile({
    profile: p.profile,
    length: L,
    kScale: p.kScale,
    contrast: p.contrast,
    amplitude: p.amplitude,
    seed: p.seed,
    noise: p.noise,
  });
  const ic = (x: Float64Array): Float64Array => {
    const u = new Float64Array(x.length);
    for (let i = 1; i < x.length - 1; i++) u[i] = p3Pulse(p, x[i] as number);
    return u;
  };

  const adaptive = variant === "adaptive";
  const isReference = variant === "reference";
  const scheme: Scheme = isReference ? "crank-nicolson" : narrowScheme(o.scheme, p.scheme);
  // τ override (Θ.τ): the implicit step, or the upper bound of the CFL-limited explicit step. The
  // reference is the trusted answer and ignores it.
  if (o.tau !== undefined && !(Number.isFinite(o.tau) && o.tau > 0)) {
    throw new SolverInputError("time step override tau must be a positive number");
  }
  const tau = isReference ? undefined : o.tau;
  const dt = Math.min(p.T, tau ?? (scheme === "explicit" ? p.T : p.T / p.steps));

  const engine = new DiffusionEngine({ conductivity: (a, b) => profile.harmonic(a, b) });
  let dspec: DyadicSpec | undefined;
  let controllerId: string | undefined;
  let stats: MarchStats | undefined;

  checkpoint(ctx, 0, "setup");
  const run = timed(ctx, () => {
    let remesh: RemeshOptions | undefined;
    if (adaptive) {
      const hMax = L / p.coarseNodes;
      const hMin = hMax / 2 ** p.adaptive.levels;
      dspec = dyadicSpec(0, L, o.hMin ?? hMin, o.hMax ?? hMax);
      const mesh = baseMesh(dspec);
      engine.setMesh(mesh, ic(mesh.x));
      const controller = o.controller ?? new HeuristicDxController(["gradient", "jump", "flux"]);
      controllerId = controller.id;
      remesh = {
        controller,
        spec: dspec,
        every: p.adaptive.remeshEvery,
        dxMin: dspec.dxFinest,
        dxMax: dspec.dxBase,
        splitThreshold: p.adaptive.splitThreshold,
        mergeThreshold: p.adaptive.mergeThreshold,
      };
    } else {
      const cells = isReference
        ? p.referenceNodes
        : o.h !== undefined
          ? Math.max(2, Math.round(L / o.h))
          : variant === "uniform"
            ? (p.uniformNodes ?? p.coarseNodes)
            : p.coarseNodes;
      const mesh = uniformMesh(0, L, cells);
      engine.setMesh(mesh, ic(mesh.x));
    }
    const onSnapshot = o.onSnapshot;
    const base = {
      t0: 0,
      T: p.T,
      scheme,
      dt,
      cflLimit: p.cflLimit,
      rannacher: scheme === "crank-nicolson",
      ctx,
      ...(onSnapshot
        ? {
            snapshots: o.snapshots ?? [],
            onSnapshot: (t: number, e: DiffusionEngine) => onSnapshot(t, e.x, e.u),
          }
        : {}),
      ...(o.onStep ? { onStep: o.onStep } : {}),
    };
    return march(engine, remesh ? { ...base, remesh, initialValues: ic } : base);
  });
  stats = run.value;

  const nodes = engine.nodes;
  const cells = engine.n;
  const nxMean = stats.steps > 0 ? stats.nodeSteps / stats.steps - 1 : cells;
  const dense = linspace(0, L, 401);
  const kDense = Array.from(dense, (x) => profile.k(x));
  const kRange = profile.range();
  const series: ModelResult["series"] = [
    { name: P3_FINAL_SERIES, x: Array.from(engine.x), y: Array.from(engine.u) },
    { name: "k(x)", x: Array.from(dense), y: kDense },
  ];
  if (adaptive) {
    const centers: number[] = [];
    const sizes: number[] = [];
    for (let i = 0; i < engine.n; i++) {
      const x0 = engine.x[i] as number;
      const x1 = engine.x[i + 1] as number;
      centers.push(0.5 * (x0 + x1));
      sizes.push(x1 - x0);
    }
    series.push({ name: "dx(x) at T", x: centers, y: sizes });
    series.push({
      name: "nodes(t)",
      x: stats.nodeHistory.map(([t]) => t),
      y: stats.nodeHistory.map(([, n]) => n),
      unit: { x: "t", y: "nodes" },
    });
  }
  checkpoint(ctx, 1, "done");
  return {
    problem: "P3",
    method: adaptive ? "AdaptiveFDM" : "FDM",
    scalars: {
      Nx: isReference || !adaptive ? cells : nxMean,
      NxMax: stats.nodesMax - 1,
      NxMin: stats.nodesMin - 1,
      nodes,
      dxMin: stats.dxMin,
      dxMax: stats.dxMax,
      Nt: stats.steps,
      nodeSteps: stats.nodeSteps,
      dtMin: Number.isFinite(stats.dtMin) ? stats.dtMin : 0,
      dtMax: stats.dtMax,
      cflMax: stats.cflMax,
      remeshes: stats.remeshes,
      kMin: kRange.min,
      kMax: kRange.max,
      uMax: Math.max(...engine.u),
    },
    series,
    fields: [],
    wallTimeMs: run.ms,
    simulated: false,
    meta: {
      variant,
      profile: p.profile,
      interfaces: [...profile.interfaces],
      scheme,
      cflLimit: p.cflLimit,
      timeStepping:
        scheme === "explicit"
          ? `explicit Euler, Δt = min over steps of CFL-limited Δt (αΔt/Δx² ≤ cflLimit)${tau === undefined ? "" : `, Δt ≤ τ = ${tau}`}`
          : `${scheme}, ${stats.steps} equal steps${tau === undefined ? "" : ` (τ = ${tau})`}${scheme === "crank-nicolson" ? ", Rannacher start" : ""}`,
      controller: controllerId ?? null,
      grid: dspec
        ? {
            kind: "adaptive-dyadic",
            baseCells: dspec.baseCells,
            maxLevel: dspec.maxLevel,
            dxBase: dspec.dxBase,
            dxFinest: dspec.dxFinest,
            indicator: "max(|g|/max|g|, max|Δg|/max|g|, max|Δq|/max|q|)",
            splitThreshold: p.adaptive.splitThreshold,
            mergeThreshold: p.adaptive.mergeThreshold,
            remeshEvery: p.adaptive.remeshEvery,
          }
        : { kind: "uniform", cells },
    },
  };
}

function narrowScheme(requested: RunOverrides["scheme"], fallback: Scheme): Scheme {
  if (requested === undefined) return fallback;
  if (requested === "leapfrog")
    throw new SolverInputError("scheme 'leapfrog' is not defined for P3");
  return requested;
}

// ───────────────────────────── comparison with the reference ─────────────────────────────

export interface P3Comparison {
  /** ‖u − u_ref‖₂ / ‖u_ref‖₂ in percent (on the reference nodes). */
  l2Percent: number;
  /** max|u − u_ref| / max|u_ref| in percent. */
  maxPercent: number;
  /** Wall-time speedup T_ref / T. */
  speedup: number;
  /** Cost speedup (reference node-steps / node-steps). */
  costRatio: number;
}

function seriesOf(result: ModelResult, name: string): { x: number[]; y: number[] } {
  const s = result.series.find((q) => q.name === name);
  if (!s) throw new Error(`series ${name} missing`);
  return s;
}

/** Error / speedup of a P3 run against the reference run (profile at t = T on the reference nodes). */
export function compareP3(reference: ModelResult, run: ModelResult): P3Comparison {
  const ref = seriesOf(reference, P3_FINAL_SERIES);
  const cur = seriesOf(run, P3_FINAL_SERIES);
  const onRef = interpOnto(cur.x, cur.y, ref.x);
  const e = fieldErrors(onRef, ref.y);
  return {
    l2Percent: e.relativeL2Percent,
    maxPercent: e.maxPercentOfScale,
    speedup: reference.wallTimeMs / Math.max(run.wallTimeMs, 1e-6),
    costRatio: (reference.scalars.nodeSteps ?? 0) / Math.max(run.scalars.nodeSteps ?? 1, 1),
  };
}
