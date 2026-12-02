/**
 * 1D conservative finite-difference engine for  u_t = (k(x) u_x)_x  with Dirichlet ends (zero by
 * default, optionally time-dependent: `bcLeft` / `bcRight`), on uniform or dyadic-adaptive node
 * meshes. Used by P1 (k = D), P2 (k = D) and P3 (k = k(x)), and by their per-subtask solvers.
 *
 * Discretisation (node-based, flux form — "finite differences on a non-uniform grid"):
 *   V_j · du_j/dt = c_j (u_{j+1} − u_j) − c_{j−1} (u_j − u_{j−1}),
 *   c_i = k_i / Δx_i   (k_i = harmonic mean of k over cell i),   V_j = (Δx_{j−1} + Δx_j) / 2.
 * On a uniform mesh with constant k this is the classic 3-point stencil. Time integrators:
 * explicit Euler (CFL-limited), backward Euler and Crank–Nicolson (θ-scheme, Thomas algorithm),
 * optionally with a Rannacher start (two half-size backward-Euler steps) to damp the kink-induced
 * oscillations CN would otherwise carry.
 *
 * Adaptivity: the mesh is a dyadic hierarchy — base cells of size Δx_base, each splittable up to
 * `maxLevel` times into halves. A {@link DxController} chooses refine/keep/coarsen per cell; the
 * engine enforces 2:1 grading and sibling alignment. Refinement inserts the midpoint with the
 * linear interpolant (the piecewise-linear function — and therefore the trapezoid mass — is
 * unchanged); coarsening drops the shared node.
 */
import type { SolveContext } from "../modules.ts";
import type { CellAction, CellState, DxController, MeshState } from "./controller.ts";
import { TridiagonalSolver } from "./math.ts";
import { assertWork, checkpoint, SolverInputError, throwIfAborted } from "./runtime.ts";

export type Scheme = "explicit" | "backward-euler" | "crank-nicolson";

// ───────────────────────────── dyadic mesh specification ─────────────────────────────

export interface DyadicSpec {
  a: number;
  b: number;
  /** Number of level-0 cells. */
  baseCells: number;
  /** Deepest refinement level. */
  maxLevel: number;
  /** Size of a level-0 cell (≤ requested Δx_max). */
  dxBase: number;
  /** Size of the deepest cells (≥ requested Δx_min). */
  dxFinest: number;
}

/**
 * Builds the dyadic hierarchy for `[a, b]` honouring Δx_min ≤ Δx ≤ Δx_max. Because cells split in
 * halves, the achievable bounds are `dxFinest ∈ [hMin, 2·hMin)` and `dxBase ≤ hMax`.
 */
export function dyadicSpec(a: number, b: number, hMin: number, hMax: number): DyadicSpec {
  if (!(hMin > 0) || !(hMax >= hMin)) {
    throw new SolverInputError(
      `adaptive mesh needs 0 < hMin ≤ hMax (got hMin = ${hMin}, hMax = ${hMax})`,
    );
  }
  const len = b - a;
  const l0 = Math.max(0, Math.floor(Math.log2(hMax / hMin) + 1e-9));
  const hb0 = hMin * 2 ** l0;
  let n0 = Math.max(1, Math.floor(len / hb0 + 1e-9));
  while (len / n0 > hMax * (1 + 1e-9)) n0++;
  const dxBase = len / n0;
  const maxLevel = Math.max(0, Math.floor(Math.log2(dxBase / hMin) + 1e-9));
  return { a, b, baseCells: n0, maxLevel, dxBase, dxFinest: dxBase / 2 ** maxLevel };
}

export interface MeshArrays {
  x: Float64Array;
  /** Refinement level per cell (length = x.length − 1). */
  lev: Int16Array;
}

export function baseMesh(spec: DyadicSpec): MeshArrays {
  const n = spec.baseCells;
  const x = new Float64Array(n + 1);
  for (let i = 0; i <= n; i++) x[i] = spec.a + i * spec.dxBase;
  x[n] = spec.b;
  return { x, lev: new Int16Array(n) };
}

/** Uniform mesh with `cells` equal cells on [a, b] (all level 0, never adapted). */
export function uniformMesh(a: number, b: number, cells: number): MeshArrays {
  const x = new Float64Array(cells + 1);
  const h = (b - a) / cells;
  for (let i = 0; i <= cells; i++) x[i] = a + i * h;
  x[cells] = b;
  return { x, lev: new Int16Array(cells) };
}

// ───────────────────────────── engine ─────────────────────────────

export interface EngineConfig {
  /** Effective conductivity of the cell [x0, x1] (harmonic mean of k). */
  conductivity: (x0: number, x1: number) => number;
}

/** Dirichlet datum at one end of the interval as a function of time. */
export type BoundaryFn = (t: number) => number;

const ZERO_BOUNDARY: BoundaryFn = () => 0;

export class DiffusionEngine {
  x: Float64Array = new Float64Array(0);
  lev: Int16Array = new Int16Array(0);
  u: Float64Array = new Float64Array(0);
  /** Number of cells. */
  n = 0;
  /**
   * Time-dependent Dirichlet data u(a, t) / u(b, t) at the two ends (default 0: the homogeneous
   * problems P1–P3). Used by the per-subtask solvers, which take the interface data from the
   * reference solution. The θ-scheme treats the known new boundary value implicitly (moved to the
   * right-hand side); the explicit scheme simply sets it after the interior update.
   */
  bcLeft: BoundaryFn = ZERO_BOUNDARY;
  bcRight: BoundaryFn = ZERO_BOUNDARY;
  /** Current time: set by {@link march}, advanced by every step. */
  time = 0;

  private kc: Float64Array = new Float64Array(0);
  private c: Float64Array = new Float64Array(0);
  private vol: Float64Array = new Float64Array(0);
  private lower: Float64Array = new Float64Array(0);
  private diag: Float64Array = new Float64Array(0);
  private upper: Float64Array = new Float64Array(0);
  private rhs: Float64Array = new Float64Array(0);
  private un: Float64Array = new Float64Array(0);
  private readonly tri = new TridiagonalSolver();
  /** max_j (c_{j−1} + c_j) / (2 V_j) of the current mesh (CFL number per unit Δt). */
  private maxRate = 0;
  private capacity = 0;
  private prevX: Float64Array = new Float64Array(0);
  private prevK: Float64Array = new Float64Array(0);

  constructor(private readonly cfg: EngineConfig) {}

  /** Installs a mesh and the node values on it; rebuilds all coefficients. */
  setMesh(mesh: MeshArrays, u: Float64Array): void {
    this.x = mesh.x;
    this.lev = mesh.lev;
    this.u = u;
    this.n = mesh.lev.length;
    const n = this.n;
    if (n + 1 > this.capacity) {
      // Scratch arrays only grow (geometrically), so re-meshing does not reallocate every time.
      const cap = Math.max(n + 1, Math.ceil(this.capacity * 1.5));
      this.capacity = cap;
      this.kc = new Float64Array(cap);
      this.c = new Float64Array(cap);
      this.vol = new Float64Array(cap);
      this.lower = new Float64Array(cap);
      this.diag = new Float64Array(cap);
      this.upper = new Float64Array(cap);
      this.rhs = new Float64Array(cap);
      this.un = new Float64Array(cap);
    }
    const x = this.x;
    // Cells that survive a re-mesh keep their conductivity: both meshes are sorted, so a single
    // merge walk over the previous (x, k) finds cells with identical end nodes.
    const prevX = this.prevX;
    const prevK = this.prevK;
    const prevN = prevK.length;
    let j = 0;
    for (let i = 0; i < n; i++) {
      const x0 = x[i] as number;
      const x1 = x[i + 1] as number;
      while (j < prevN && (prevX[j] as number) < x0) j++;
      const k =
        j < prevN && prevX[j] === x0 && prevX[j + 1] === x1
          ? (prevK[j] as number)
          : this.cfg.conductivity(x0, x1);
      this.kc[i] = k;
      this.c[i] = k / (x1 - x0);
    }
    this.prevX = x;
    this.prevK = Float64Array.from(this.kc.subarray(0, n));
    let maxRate = 0;
    for (let j = 1; j < n; j++) {
      const v = 0.5 * ((x[j + 1] as number) - (x[j - 1] as number));
      this.vol[j] = v;
      const rate = ((this.c[j - 1] as number) + (this.c[j] as number)) / (2 * v);
      if (rate > maxRate) maxRate = rate;
    }
    this.maxRate = maxRate;
  }

  get nodes(): number {
    return this.n + 1;
  }

  cellConductivity(i: number): number {
    return this.kc[i] as number;
  }

  /** max_j Δt·(c_{j−1} + c_j) / (2 V_j) — the explicit-Euler CFL number (αΔt/Δx² on uniform meshes). */
  cfl(dt: number): number {
    return dt * this.maxRate;
  }

  /** Largest Δt with CFL number ≤ `limit` on the current mesh. */
  stableDt(limit: number): number {
    return limit / this.maxRate;
  }

  /** Writes the Dirichlet data of time `t` (default: the current time) into the end nodes. */
  applyBoundary(t: number = this.time): void {
    this.u[0] = this.bcLeft(t);
    this.u[this.n] = this.bcRight(t);
  }

  stepExplicit(dt: number): void {
    const { u, c, vol, un, n } = this;
    un.set(u);
    for (let j = 1; j < n; j++) {
      const uj = un[j] as number;
      const flux =
        (c[j] as number) * ((un[j + 1] as number) - uj) -
        (c[j - 1] as number) * (uj - (un[j - 1] as number));
      u[j] = uj + (dt / (vol[j] as number)) * flux;
    }
    this.time += dt;
    u[0] = this.bcLeft(this.time);
    u[n] = this.bcRight(this.time);
  }

  /** θ-scheme step: θ = 1 backward Euler, θ = ½ Crank–Nicolson. */
  stepImplicit(dt: number, theta: number): void {
    const { u, c, vol, lower, diag, upper, rhs, n } = this;
    const m = n - 1; // interior unknowns j = 1..n−1 stored at index j−1
    for (let j = 1; j <= m; j++) {
      const cl = c[j - 1] as number;
      const cr = c[j] as number;
      const v = (vol[j] as number) / dt;
      const uj = u[j] as number;
      const explicitPart =
        (1 - theta) * (cr * ((u[j + 1] as number) - uj) - cl * (uj - (u[j - 1] as number)));
      rhs[j - 1] = v * uj + explicitPart;
      lower[j - 1] = -theta * cl;
      diag[j - 1] = v + theta * (cl + cr);
      upper[j - 1] = -theta * cr;
    }
    // Known Dirichlet values at t + Δt move to the right-hand side (θ·c·u_boundary).
    const t1 = this.time + dt;
    const uL = this.bcLeft(t1);
    const uR = this.bcRight(t1);
    rhs[0] = (rhs[0] as number) + theta * (c[0] as number) * uL;
    rhs[m - 1] = (rhs[m - 1] as number) + theta * (c[n - 1] as number) * uR;
    this.tri.solve(lower, diag, upper, rhs, m);
    for (let j = 1; j <= m; j++) u[j] = rhs[j - 1] as number;
    this.time = t1;
    u[0] = uL;
    u[n] = uR;
  }

  step(dt: number, scheme: Scheme): void {
    if (scheme === "explicit") this.stepExplicit(dt);
    else this.stepImplicit(dt, scheme === "backward-euler" ? 1 : 0.5);
  }

  // ───────────────────────────── adaptivity ─────────────────────────────

  /** Builds the controller-facing state of the current mesh. */
  meshState(info: {
    t: number;
    T: number;
    step: number;
    nodeSteps: number;
    dxMin: number;
    dxMax: number;
    splitThreshold: number;
    mergeThreshold: number;
  }): MeshState {
    const { x, u, lev, kc, n } = this;
    const g = new Float64Array(n);
    const q = new Float64Array(n);
    let gMax = 0;
    let qMax = 0;
    let uMax = 0;
    for (let i = 0; i < n; i++) {
      const dx = (x[i + 1] as number) - (x[i] as number);
      const gi = ((u[i + 1] as number) - (u[i] as number)) / dx;
      g[i] = gi;
      q[i] = (kc[i] as number) * gi;
      gMax = Math.max(gMax, Math.abs(gi));
      qMax = Math.max(qMax, Math.abs(q[i] as number));
    }
    for (let j = 0; j <= n; j++) uMax = Math.max(uMax, Math.abs(u[j] as number));
    const tiny = 1e-300;
    const gS = Math.max(gMax, tiny);
    const qS = Math.max(qMax, tiny);
    const cells: CellState[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const x0 = x[i] as number;
      const x1 = x[i + 1] as number;
      const dx = x1 - x0;
      const gi = g[i] as number;
      const qi = q[i] as number;
      const gl = i > 0 ? Math.abs(gi - (g[i - 1] as number)) : 0;
      const gr = i < n - 1 ? Math.abs((g[i + 1] as number) - gi) : 0;
      const fl = i > 0 ? Math.abs(qi - (q[i - 1] as number)) : 0;
      const fr = i < n - 1 ? Math.abs((q[i + 1] as number) - qi) : 0;
      const k = kc[i] as number;
      let contrast = 1;
      if (i > 0) {
        const kn = kc[i - 1] as number;
        contrast = Math.max(contrast, k / kn, kn / k);
      }
      if (i < n - 1) {
        const kn = kc[i + 1] as number;
        contrast = Math.max(contrast, k / kn, kn / k);
      }
      const gradientIndicator = Math.abs(gi) / gS;
      const jumpIndicator = Math.max(gl, gr) / gS;
      const fluxIndicator = Math.max(fl, fr) / qS;
      cells[i] = {
        index: i,
        x0,
        x1,
        dx,
        level: lev[i] as number,
        u: 0.5 * ((u[i] as number) + (u[i + 1] as number)),
        gradient: gi,
        flux: qi,
        k,
        gradientJumpLeft: gl,
        gradientJumpRight: gr,
        fluxJumpLeft: fl,
        fluxJumpRight: fr,
        kContrast: contrast,
        dxLeft: i > 0 ? x0 - (x[i - 1] as number) : null,
        dxRight: i < n - 1 ? (x[i + 2] as number) - x1 : null,
        gradientIndicator,
        jumpIndicator,
        fluxIndicator,
        indicator: Math.max(gradientIndicator, jumpIndicator),
      };
    }
    return {
      t: info.t,
      T: info.T,
      step: info.step,
      dxMin: info.dxMin,
      dxMax: info.dxMax,
      splitThreshold: info.splitThreshold,
      mergeThreshold: info.mergeThreshold,
      nodes: n + 1,
      nodeSteps: info.nodeSteps,
      uMax,
      gradientMax: gMax,
      fluxMax: qMax,
      cells,
      nodeX: x,
      nodeU: u,
    };
  }

  /**
   * Applies per-cell actions under the mesh constraints (max level, 2:1 grading, sibling
   * alignment) and installs the new mesh. Returns how many cells were refined / pairs merged.
   */
  applyActions(
    actions: readonly CellAction[],
    spec: DyadicSpec,
  ): { refined: number; merged: number } {
    const r = adaptDyadicMesh({ x: this.x, lev: this.lev }, this.u, actions, spec);
    this.setMesh(r.mesh, r.u);
    return { refined: r.refined, merged: r.merged };
  }
}

/**
 * Dyadic mesh surgery shared by the finite-difference and the finite-element solvers: applies one
 * action per cell under the mesh constraints (max level, 2:1 grading, sibling alignment) and
 * returns the new mesh with the node values carried over (a refined cell gets its midpoint from the
 * linear interpolant — the piecewise-linear function is unchanged; coarsening drops the shared node).
 */
export function adaptDyadicMesh(
  mesh: MeshArrays,
  values: Float64Array,
  actions: readonly CellAction[],
  spec: DyadicSpec,
): { mesh: MeshArrays; u: Float64Array; refined: number; merged: number } {
  const { x, lev } = mesh;
  const u = values;
  const n = lev.length;
  const newLev = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const l = lev[i] as number;
    newLev[i] = actions[i] === "refine" && l < spec.maxLevel ? l + 1 : l;
  }
  // 2:1 grading cascade for refinement.
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < n; i++) {
      const need = Math.max(
        i > 0 ? (newLev[i - 1] as number) - 1 : 0,
        i < n - 1 ? (newLev[i + 1] as number) - 1 : 0,
      );
      if ((newLev[i] as number) < need) {
        newLev[i] = need;
        changed = true;
      }
    }
  }
  // Pair merges (left-to-right, checking grading against current neighbour levels).
  const mergeWithNext = new Uint8Array(n);
  let merged = 0;
  for (let i = 0; i < n - 1; i++) {
    const l = lev[i] as number;
    if (
      actions[i] !== "coarsen" ||
      actions[i + 1] !== "coarsen" ||
      l === 0 ||
      newLev[i] !== l ||
      newLev[i + 1] !== l ||
      lev[i + 1] !== l
    ) {
      continue;
    }
    const dx = (x[i + 1] as number) - (x[i] as number);
    const pos = Math.round(((x[i] as number) - spec.a) / dx);
    if (pos % 2 !== 0) continue; // not the left sibling
    const target = l - 1;
    const leftOk = i === 0 || Math.abs(target - (newLev[i - 1] as number)) <= 1;
    const rightOk = i + 2 >= n || Math.abs(target - (newLev[i + 2] as number)) <= 1;
    if (!leftOk || !rightOk) continue;
    mergeWithNext[i] = 1;
    newLev[i] = target;
    newLev[i + 1] = target;
    merged++;
    i++; // the right sibling is consumed
  }
  // Build the new mesh.
  const nx: number[] = [];
  const nl: number[] = [];
  const nu: number[] = [];
  let refined = 0;
  for (let i = 0; i < n; i++) {
    const x0 = x[i] as number;
    const x1 = x[i + 1] as number;
    const l = lev[i] as number;
    if (mergeWithNext[i]) {
      nx.push(x0);
      nu.push(u[i] as number);
      nl.push(l - 1);
      i++; // skip the sibling; its right node is emitted by the next iteration / final push
      continue;
    }
    nx.push(x0);
    nu.push(u[i] as number);
    if ((newLev[i] as number) > l) {
      refined++;
      nl.push(l + 1, l + 1);
      nx.push(0.5 * (x0 + x1));
      nu.push(0.5 * ((u[i] as number) + (u[i + 1] as number)));
    } else {
      nl.push(l);
    }
  }
  nx.push(x[n] as number);
  nu.push(u[n] as number);
  return {
    mesh: { x: Float64Array.from(nx), lev: Int16Array.from(nl) },
    u: Float64Array.from(nu),
    refined,
    merged,
  };
}

// ───────────────────────────── time marching ─────────────────────────────

export interface RemeshOptions {
  controller: DxController;
  spec: DyadicSpec;
  /** Re-mesh every `every` time steps. */
  every: number;
  dxMin: number;
  dxMax: number;
  splitThreshold: number;
  mergeThreshold: number;
}

export interface MarchOptions {
  t0: number;
  T: number;
  scheme: Scheme;
  /** Fixed step for implicit schemes; upper bound for the explicit scheme. */
  dt: number;
  /** Explicit stability limit αΔt/Δx² ≤ cflLimit (also bounds `dt` for explicit runs). */
  cflLimit: number;
  /** Replace the first Crank–Nicolson step by two backward-Euler half steps. */
  rannacher?: boolean;
  /** Times at which `onSnapshot` fires (must lie in (t0, T]; T is always included). */
  snapshots?: readonly number[];
  onSnapshot?: (t: number, engine: DiffusionEngine) => void;
  /** Called after every completed time step (not at t0), before any re-meshing. */
  onStep?: (t: number, engine: DiffusionEngine) => void;
  remesh?: RemeshOptions;
  /**
   * Re-evaluate the initial data on the mesh refined by the controller (before stepping). The end
   * nodes are overwritten with the engine's Dirichlet data at t0.
   */
  initialValues?: (x: Float64Array) => Float64Array;
  ctx: SolveContext;
}

export interface MarchStats {
  steps: number;
  /** Σ over steps of the node count — the cost proxy ("node-steps"). */
  nodeSteps: number;
  nodesMin: number;
  nodesMax: number;
  nodesFinal: number;
  dtMin: number;
  dtMax: number;
  /** Largest explicit-equivalent CFL number seen. */
  cflMax: number;
  remeshes: number;
  /** Mesh size history sampled at every re-mesh: [t, nodes]. */
  nodeHistory: Array<[number, number]>;
  dxMin: number;
  dxMax: number;
}

/** Advances the engine from t0 to T. */
export function march(engine: DiffusionEngine, opt: MarchOptions): MarchStats {
  const { ctx } = opt;
  const stats: MarchStats = {
    steps: 0,
    nodeSteps: 0,
    nodesMin: engine.nodes,
    nodesMax: engine.nodes,
    nodesFinal: engine.nodes,
    dtMin: Number.POSITIVE_INFINITY,
    dtMax: 0,
    cflMax: 0,
    remeshes: 0,
    nodeHistory: [[opt.t0, engine.nodes]],
    dxMin: Number.POSITIVE_INFINITY,
    dxMax: 0,
  };
  const trackDx = () => {
    for (let i = 0; i < engine.n; i++) {
      const dx = (engine.x[i + 1] as number) - (engine.x[i] as number);
      if (dx < stats.dxMin) stats.dxMin = dx;
      if (dx > stats.dxMax) stats.dxMax = dx;
    }
  };
  trackDx();
  engine.time = opt.t0;

  const snaps = [...(opt.snapshots ?? [])].filter((s) => s > opt.t0 && s < opt.T);
  snaps.sort((p, q) => p - q);
  snaps.push(opt.T);
  let snapIdx = 0;
  const eps = 1e-12 * Math.max(1, Math.abs(opt.T));

  const runRemesh = (t: number): void => {
    const r = opt.remesh;
    if (!r) return;
    const state = engine.meshState({
      t,
      T: opt.T,
      step: stats.steps,
      nodeSteps: stats.nodeSteps,
      dxMin: r.dxMin,
      dxMax: r.dxMax,
      splitThreshold: r.splitThreshold,
      mergeThreshold: r.mergeThreshold,
    });
    const actions = r.controller.decide(state);
    const res = engine.applyActions(actions, r.spec);
    if (res.refined > 0 || res.merged > 0) {
      stats.remeshes++;
      trackDx();
    }
    stats.nodesMin = Math.min(stats.nodesMin, engine.nodes);
    stats.nodesMax = Math.max(stats.nodesMax, engine.nodes);
    stats.nodeHistory.push([t, engine.nodes]);
  };

  // Initial adaptation: refine/coarsen against the analytic initial data.
  if (opt.remesh && opt.initialValues) {
    for (let pass = 0; pass < opt.remesh.spec.maxLevel + 2; pass++) {
      const before = engine.nodes;
      const sizeBefore = engine.x.length;
      runRemesh(opt.t0);
      engine.u = opt.initialValues(engine.x);
      engine.applyBoundary(opt.t0);
      if (engine.nodes === before && engine.x.length === sizeBefore) break;
    }
    stats.nodeHistory.length = 1;
    stats.nodeHistory[0] = [opt.t0, engine.nodes];
    stats.remeshes = 0;
    stats.nodesMin = engine.nodes;
    stats.nodesMax = engine.nodes;
  }

  // Work budget: refuse up front when the projected work (current nodes × steps at the step the
  // scheme will take) is over it — a huge coefficient makes the stable step tiny — and keep
  // counting while marching (re-meshing can add nodes).
  const stepEstimate =
    (opt.T - opt.t0) /
    (opt.scheme === "explicit" ? Math.min(opt.dt, engine.stableDt(opt.cflLimit)) : opt.dt);
  assertWork(ctx, engine.nodes * stepEstimate, "the time march");
  const progressEvery = Math.max(1, Math.floor((opt.T - opt.t0) / opt.dt / 40));
  let t = opt.t0;
  while (t < opt.T - eps) {
    throwIfAborted(ctx);
    if (ctx.maxNodeSteps !== undefined) assertWork(ctx, stats.nodeSteps, "the time march");
    const target = snaps[snapIdx] as number;
    let dt = Math.min(opt.dt, target - t);
    if (opt.scheme === "explicit") dt = Math.min(dt, engine.stableDt(opt.cflLimit));
    const last = t + dt >= target - eps;
    if (last) dt = target - t;

    if (opt.scheme === "crank-nicolson" && opt.rannacher && stats.steps === 0) {
      engine.step(dt / 2, "backward-euler");
      engine.step(dt / 2, "backward-euler");
    } else {
      engine.step(dt, opt.scheme);
    }
    t = last ? target : t + dt;
    stats.steps++;
    stats.nodeSteps += engine.nodes;
    stats.dtMin = Math.min(stats.dtMin, dt);
    stats.dtMax = Math.max(stats.dtMax, dt);
    stats.cflMax = Math.max(stats.cflMax, engine.cfl(dt));
    opt.onStep?.(t, engine);

    if (last) {
      opt.onSnapshot?.(t, engine);
      snapIdx++;
    }
    if (opt.remesh && stats.steps % opt.remesh.every === 0 && t < opt.T - eps) runRemesh(t);
    if (stats.steps % progressEvery === 0) {
      checkpoint(ctx, (t - opt.t0) / (opt.T - opt.t0), "time-step", {
        t,
        nodes: engine.nodes,
      });
    }
  }
  stats.nodesFinal = engine.nodes;
  return stats;
}
