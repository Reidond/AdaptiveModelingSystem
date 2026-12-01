/**
 * Subdomain runner shared by P1–P3: u_t = (k u_x)_x on [a, b] with time-dependent Dirichlet data
 * (taken from the reference solution) on a uniform or a dyadic-adaptive node mesh.
 */
import type { SolveContext } from "../../modules.ts";
import { type DxController, HeuristicDxController, type IndicatorKind } from "../controller.ts";
import {
  type BoundaryFn,
  baseMesh,
  DiffusionEngine,
  type DyadicSpec,
  type MarchStats,
  march,
  type RemeshOptions,
  type Scheme,
  uniformMesh,
} from "../diffusion.ts";
import { timed } from "../runtime.ts";

export interface AdaptiveMeshConfig {
  /** Refinement levels below the base cell (finest cell = base / 2^levels). */
  levels: number;
  /** Lower bound of the finest cell (a level is dropped rather than going below it). */
  finestFloor?: number;
  remeshEvery: number;
  splitThreshold: number;
  mergeThreshold: number;
  kinds: readonly IndicatorKind[];
  controller?: DxController;
}

export interface Diffusion1DConfig {
  a: number;
  b: number;
  /** Cell-effective conductivity (harmonic mean of k over the cell). */
  conductivity: (x0: number, x1: number) => number;
  /** Initial values on the nodes `x`; end nodes are replaced by the Dirichlet data at t₀. */
  initial: (x: Float64Array) => Float64Array;
  bcLeft: BoundaryFn;
  bcRight: BoundaryFn;
  /** Uniform spacing, or the base cell of the adaptive mesh. */
  h: number;
  adaptive?: AdaptiveMeshConfig;
  t0: number;
  T: number;
  scheme: Scheme;
  dt: number;
  cflLimit: number;
  rannacher?: boolean;
  snapshots?: readonly number[];
  onSnapshot?: (t: number, engine: DiffusionEngine) => void;
  ctx: SolveContext;
}

export interface Diffusion1DRun {
  engine: DiffusionEngine;
  stats: MarchStats;
  wallMs: number;
  /** Mesh descriptor for `meta.grid`. */
  grid: Record<string, unknown>;
}

/** Dyadic hierarchy on [a, b] with base cells of size ≈ `hBase` and at most `levels` refinements. */
export function subdomainDyadic(
  a: number,
  b: number,
  hBase: number,
  levels: number,
  finestFloor?: number,
): DyadicSpec {
  const len = b - a;
  const baseCells = Math.max(2, Math.round(len / hBase));
  const dxBase = len / baseCells;
  let maxLevel = Math.max(0, Math.floor(levels));
  if (finestFloor !== undefined && finestFloor > 0) {
    maxLevel = Math.min(maxLevel, Math.max(0, Math.floor(Math.log2(dxBase / finestFloor) + 1e-9)));
  }
  return { a, b, baseCells, maxLevel, dxBase, dxFinest: dxBase / 2 ** maxLevel };
}

/** Builds the mesh, installs the Dirichlet data and marches from t₀ to T. */
export function runDiffusion1D(cfg: Diffusion1DConfig): Diffusion1DRun {
  const { ctx } = cfg;
  const engine = new DiffusionEngine({ conductivity: cfg.conductivity });
  engine.bcLeft = cfg.bcLeft;
  engine.bcRight = cfg.bcRight;
  let grid: Record<string, unknown> = {};
  const run = timed(ctx, () => {
    let remesh: RemeshOptions | undefined;
    if (cfg.adaptive) {
      const ad = cfg.adaptive;
      const dspec = subdomainDyadic(cfg.a, cfg.b, cfg.h, ad.levels, ad.finestFloor);
      const mesh = baseMesh(dspec);
      engine.setMesh(mesh, cfg.initial(mesh.x));
      remesh = {
        controller: ad.controller ?? new HeuristicDxController(ad.kinds),
        spec: dspec,
        every: ad.remeshEvery,
        dxMin: dspec.dxFinest,
        dxMax: dspec.dxBase,
        splitThreshold: ad.splitThreshold,
        mergeThreshold: ad.mergeThreshold,
      };
      grid = {
        kind: "adaptive-dyadic",
        baseCells: dspec.baseCells,
        maxLevel: dspec.maxLevel,
        dxBase: dspec.dxBase,
        dxFinest: dspec.dxFinest,
        controller: remesh.controller.id,
        splitThreshold: ad.splitThreshold,
        mergeThreshold: ad.mergeThreshold,
        remeshEvery: ad.remeshEvery,
      };
    } else {
      const cells = Math.max(2, Math.round((cfg.b - cfg.a) / cfg.h));
      const mesh = uniformMesh(cfg.a, cfg.b, cells);
      engine.setMesh(mesh, cfg.initial(mesh.x));
      grid = { kind: "uniform", cells, h: (cfg.b - cfg.a) / cells };
    }
    engine.time = cfg.t0;
    engine.applyBoundary(cfg.t0);
    const base = {
      t0: cfg.t0,
      T: cfg.T,
      scheme: cfg.scheme,
      dt: cfg.dt,
      cflLimit: cfg.cflLimit,
      ctx,
      ...(cfg.rannacher ? { rannacher: true } : {}),
      ...(cfg.snapshots ? { snapshots: cfg.snapshots } : {}),
      ...(cfg.onSnapshot ? { onSnapshot: cfg.onSnapshot } : {}),
    };
    return march(engine, remesh ? { ...base, remesh, initialValues: cfg.initial } : base);
  });
  return { engine, stats: run.value, wallMs: run.ms, grid };
}

/** Equal implicit time steps of at most `tau`: Δt = T / ⌈T/τ⌉. */
export function equalSteps(T: number, tau: number): number {
  return T / Math.max(1, Math.ceil(T / tau - 1e-9));
}
