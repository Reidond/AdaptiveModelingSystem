/**
 * 1D linear-Lagrange finite elements (FEM / AdaptiveFEM, M2c) for  u_t = (k(x) u_x)_x  on [a, b]
 * with time-dependent Dirichlet data — the engine behind P1, P2 and P3.
 *
 * Galerkin discretisation on an arbitrary (dyadic-graded) node mesh with hat functions φ_j:
 *
 *   M u̇ + K u = 0,   K_e = (k_e/h_e)·[[1, −1], [−1, 1]],   k_e = (1/h_e) ∫_e k dx   (element-wise k)
 *   consistent mass   M_e = (h_e/6)·[[2, 1], [1, 2]]      (the Galerkin mass matrix)
 *   lumped mass       M_e = (h_e/2)·I                      (row-sum lumping; on a uniform mesh with
 *                                                          constant k this is the 3-point FD stencil)
 *
 * Time integration is the θ-scheme (θ = ½ Crank–Nicolson with an optional Rannacher start, θ = 1
 * backward Euler, θ = 0 forward Euler — the latter CFL-clamped from the element eigenvalue bound
 * λ_e = 12 k/h² (consistent) / 4 k/h² (lumped)). Every θ-step solves one tridiagonal system.
 *
 * AdaptiveFEM refines h by solve → estimate → mark → refine (and coarsen) on the same dyadic 2:1
 * graded hierarchy as AdaptiveFDM (`adaptDyadicMesh`), driven by the element residual /
 * flux-jump estimator of {@link FemEngine1D.indicators}.
 */
import { workFactorOf } from "../../intelligence/methods.ts";
import type { SolveContext } from "../../modules.ts";
import type { CellAction } from "../controller.ts";
import {
  adaptDyadicMesh,
  type BoundaryFn,
  type DyadicSpec,
  type MeshArrays,
} from "../diffusion.ts";
import { gauss3, TridiagonalSolver } from "../math.ts";
import { assertWork, checkpoint, throwIfAborted } from "../runtime.ts";

export type FemMass = "consistent" | "lumped";
export type FemTimeScheme = "explicit" | "backward-euler" | "crank-nicolson";

const ZERO_BOUNDARY: BoundaryFn = () => 0;

/** Safety factor on the explicit stability bound Δt ≤ 2/λ_max. */
const EXPLICIT_SAFETY = 0.9;

export interface FemEngineConfig {
  /** Element conductivity k_e = (1/h)∫_e k dx (the Galerkin-exact stiffness coefficient). */
  conductivity: (x0: number, x1: number) => number;
  mass: FemMass;
}

export class FemEngine1D {
  x: Float64Array = new Float64Array(0);
  lev: Int16Array = new Int16Array(0);
  u: Float64Array = new Float64Array(0);
  /** Number of elements. */
  n = 0;
  bcLeft: BoundaryFn = ZERO_BOUNDARY;
  bcRight: BoundaryFn = ZERO_BOUNDARY;
  time = 0;

  private ke: Float64Array = new Float64Array(0);
  private kOff: Float64Array = new Float64Array(0);
  private kDiag: Float64Array = new Float64Array(0);
  private mOff: Float64Array = new Float64Array(0);
  private mDiag: Float64Array = new Float64Array(0);
  private lower: Float64Array = new Float64Array(0);
  private diag: Float64Array = new Float64Array(0);
  private upper: Float64Array = new Float64Array(0);
  private rhs: Float64Array = new Float64Array(0);
  private readonly tri = new TridiagonalSolver();
  /** max_e λ_e of the current mesh (generalised eigenvalue bound of M⁻¹K). */
  private lambdaMax = 0;
  private prevX: Float64Array = new Float64Array(0);
  private prevK: Float64Array = new Float64Array(0);
  /** u before the latest step (for the u_t term of the estimator), and that step's size. */
  private uPrev: Float64Array | null = null;
  private dtLast = 0;

  constructor(private readonly cfg: FemEngineConfig) {}

  /** Installs a mesh and the node values on it; assembles K and M. */
  setMesh(mesh: MeshArrays, u: Float64Array): void {
    this.x = mesh.x;
    this.lev = mesh.lev;
    this.u = u;
    const n = mesh.lev.length;
    this.n = n;
    const x = this.x;
    this.ke = new Float64Array(n);
    this.kOff = new Float64Array(n);
    this.mOff = new Float64Array(n);
    this.kDiag = new Float64Array(n + 1);
    this.mDiag = new Float64Array(n + 1);
    this.lower = new Float64Array(n);
    this.diag = new Float64Array(n);
    this.upper = new Float64Array(n);
    this.rhs = new Float64Array(n);
    // Elements that survive a re-mesh keep their conductivity (one merge walk over the sorted meshes).
    const prevX = this.prevX;
    const prevK = this.prevK;
    const prevN = prevK.length;
    const lumped = this.cfg.mass === "lumped";
    const eig = lumped ? 4 : 12;
    let j = 0;
    let lambdaMax = 0;
    for (let i = 0; i < n; i++) {
      const x0 = x[i] as number;
      const x1 = x[i + 1] as number;
      const h = x1 - x0;
      while (j < prevN && (prevX[j] as number) < x0) j++;
      const k =
        j < prevN && prevX[j] === x0 && prevX[j + 1] === x1
          ? (prevK[j] as number)
          : this.cfg.conductivity(x0, x1);
      this.ke[i] = k;
      const s = k / h;
      this.kOff[i] = -s;
      this.kDiag[i] = (this.kDiag[i] as number) + s;
      this.kDiag[i + 1] = (this.kDiag[i + 1] as number) + s;
      if (lumped) {
        this.mDiag[i] = (this.mDiag[i] as number) + h / 2;
        this.mDiag[i + 1] = (this.mDiag[i + 1] as number) + h / 2;
      } else {
        this.mOff[i] = h / 6;
        this.mDiag[i] = (this.mDiag[i] as number) + h / 3;
        this.mDiag[i + 1] = (this.mDiag[i + 1] as number) + h / 3;
      }
      lambdaMax = Math.max(lambdaMax, (eig * k) / (h * h));
    }
    this.prevX = x;
    this.prevK = Float64Array.from(this.ke);
    this.lambdaMax = lambdaMax;
    this.uPrev = null;
  }

  get nodes(): number {
    return this.n + 1;
  }

  /** Largest forward-Euler step that is stable on the current mesh. */
  stableDt(): number {
    return (2 * EXPLICIT_SAFETY) / this.lambdaMax;
  }

  /** Writes the Dirichlet data of time `t` into the end nodes. */
  applyBoundary(t: number = this.time): void {
    this.u[0] = this.bcLeft(t);
    this.u[this.n] = this.bcRight(t);
  }

  /** Remembers u (the state before the next step) for the u_t term of the estimator. */
  rememberState(): void {
    if (!this.uPrev || this.uPrev.length !== this.u.length)
      this.uPrev = new Float64Array(this.u.length);
    this.uPrev.set(this.u);
  }

  /**
   * θ-step: (M + θΔt K) uⁿ⁺¹ = (M − (1−θ)Δt K) uⁿ with the Dirichlet values of tⁿ⁺¹ moved to the
   * right-hand side. θ = ½ Crank–Nicolson, θ = 1 backward Euler, θ = 0 forward Euler.
   */
  stepTheta(dt: number, theta: number): void {
    const { u, kOff, kDiag, mOff, mDiag, lower, diag, upper, rhs, n } = this;
    const m = n - 1; // interior unknowns j = 1..n−1 stored at index j−1
    const tNew = this.time + dt;
    const uL = this.bcLeft(tNew);
    const uR = this.bcRight(tNew);
    for (let j = 1; j <= m; j++) {
      const ul = u[j - 1] as number;
      const uj = u[j] as number;
      const ur = u[j + 1] as number;
      const mu =
        (mOff[j - 1] as number) * ul + (mDiag[j] as number) * uj + (mOff[j] as number) * ur;
      const ku =
        (kOff[j - 1] as number) * ul + (kDiag[j] as number) * uj + (kOff[j] as number) * ur;
      rhs[j - 1] = mu - (1 - theta) * dt * ku;
      lower[j - 1] = (mOff[j - 1] as number) + theta * dt * (kOff[j - 1] as number);
      diag[j - 1] = (mDiag[j] as number) + theta * dt * (kDiag[j] as number);
      upper[j - 1] = (mOff[j] as number) + theta * dt * (kOff[j] as number);
    }
    rhs[0] = (rhs[0] as number) - (lower[0] as number) * uL;
    rhs[m - 1] = (rhs[m - 1] as number) - (upper[m - 1] as number) * uR;
    this.tri.solve(lower, diag, upper, rhs, m);
    for (let j = 1; j <= m; j++) u[j] = rhs[j - 1] as number;
    this.time = tNew;
    this.dtLast = dt;
    u[0] = uL;
    u[n] = uR;
  }

  step(dt: number, scheme: FemTimeScheme): void {
    this.stepTheta(dt, scheme === "explicit" ? 0 : scheme === "backward-euler" ? 1 : 0.5);
  }

  /**
   * L² projection of a continuous initial function onto the current mesh: M u₀ = b with
   * b_j = ∫ f φ_j dx (composite 3-point Gauss, panels sized to `scale`, the feature width of f);
   * the end nodes take the Dirichlet data of `t`. With the lumped mass the projection is the
   * hat-weighted average b_j / Σ_e(h_e/2) (positivity preserving).
   */
  project(f: (x: number) => number, scale: number, t: number): void {
    const { x, n, mOff, mDiag } = this;
    const b = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const x0 = x[i] as number;
      const x1 = x[i + 1] as number;
      const h = x1 - x0;
      const panels = Math.min(256, Math.max(4, Math.ceil((2 * h) / scale)));
      b[i] = (b[i] as number) + gauss3((s) => f(s) * ((x1 - s) / h), x0, x1, panels);
      b[i + 1] = (b[i + 1] as number) + gauss3((s) => f(s) * ((s - x0) / h), x0, x1, panels);
    }
    const uL = this.bcLeft(t);
    const uR = this.bcRight(t);
    const m = n - 1;
    const u = new Float64Array(n + 1);
    u[0] = uL;
    u[n] = uR;
    if (this.cfg.mass === "lumped") {
      for (let j = 1; j <= m; j++) u[j] = (b[j] as number) / (mDiag[j] as number);
    } else {
      const lower = new Float64Array(m);
      const diag = new Float64Array(m);
      const upper = new Float64Array(m);
      const rhs = new Float64Array(m);
      for (let j = 1; j <= m; j++) {
        lower[j - 1] = mOff[j - 1] as number;
        diag[j - 1] = mDiag[j] as number;
        upper[j - 1] = mOff[j] as number;
        rhs[j - 1] = b[j] as number;
      }
      rhs[0] = (rhs[0] as number) - (mOff[0] as number) * uL;
      rhs[m - 1] = (rhs[m - 1] as number) - (mOff[n - 1] as number) * uR;
      this.tri.solve(lower, diag, upper, rhs, m);
      for (let j = 1; j <= m; j++) u[j] = rhs[j - 1] as number;
    }
    this.u = u;
    this.uPrev = null;
  }

  /**
   * Element residual / flux-jump error estimator (residual-based a posteriori estimate for
   * u_t − (k u_x)_x = 0 with piecewise-linear u_h):
   *
   *   η_K² = (h_K²/k_K) ‖u_t‖²_{L²(K)}  +  (h_K / (2 k_K)) · ([k u_x]_a² + [k u_x]_b²),
   *
   * where [k u_x] is the flux jump at the element's end nodes (zero at the domain boundary: the
   * Dirichlet nodes carry no residual) and u_t ≈ (uⁿ − uⁿ⁻¹)/Δt is the piecewise-linear time
   * derivative of the last step (absent right after a re-mesh / at t₀ → only the jump term).
   */
  indicators(): Float64Array {
    const { x, u, ke, n } = this;
    const q = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      q[i] =
        (ke[i] as number) *
        (((u[i + 1] as number) - (u[i] as number)) / ((x[i + 1] as number) - (x[i] as number)));
    }
    const prev = this.uPrev;
    const useRate = prev !== null && prev.length === u.length && this.dtLast > 0;
    const eta = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const h = (x[i + 1] as number) - (x[i] as number);
      const k = ke[i] as number;
      const jl = i > 0 ? (q[i] as number) - (q[i - 1] as number) : 0;
      const jr = i < n - 1 ? (q[i + 1] as number) - (q[i] as number) : 0;
      let s = (h / (2 * k)) * (jl * jl + jr * jr);
      if (useRate) {
        const da = ((u[i] as number) - (prev[i] as number)) / this.dtLast;
        const db = ((u[i + 1] as number) - (prev[i + 1] as number)) / this.dtLast;
        s += ((h * h) / k) * ((h / 3) * (da * da + da * db + db * db));
      }
      eta[i] = Math.sqrt(s);
    }
    return eta;
  }
}

// ───────────────────────────── adaptivity ─────────────────────────────

export interface FemAdaptConfig {
  /** Dyadic hierarchy (levels, bounds) the mesh lives in. */
  spec: DyadicSpec;
  /** Re-mesh every `every` time steps. */
  every: number;
  /** Normalised estimator η_K / max η: split above, coarsen (sibling pairs) below. */
  splitThreshold: number;
  mergeThreshold: number;
  /** Initial function (continuous) and its feature width, re-projected after every refinement at t₀. */
  initial: (x: number) => number;
  scale: number;
}

/** Marks elements from the normalised estimator (η_th / η_low of the thesis, as for AdaptiveFDM). */
export function femActions(
  eta: Float64Array,
  splitThreshold: number,
  mergeThreshold: number,
): CellAction[] {
  let max = 0;
  for (let i = 0; i < eta.length; i++) max = Math.max(max, eta[i] as number);
  const out: CellAction[] = new Array(eta.length);
  for (let i = 0; i < eta.length; i++) {
    const r = max > 0 ? (eta[i] as number) / max : 0;
    out[i] = r > splitThreshold ? "refine" : r < mergeThreshold ? "coarsen" : "keep";
  }
  return out;
}

// ───────────────────────────── time marching ─────────────────────────────

export interface FemMarchOptions {
  t0: number;
  T: number;
  scheme: FemTimeScheme;
  /** Fixed step for the implicit schemes; upper bound (clamped to the stable step) for forward Euler. */
  dt: number;
  /** Replace the first Crank–Nicolson step by two backward-Euler half steps. */
  rannacher?: boolean;
  snapshots?: readonly number[];
  onSnapshot?: (t: number, engine: FemEngine1D) => void;
  adapt?: FemAdaptConfig;
  ctx: SolveContext;
}

export interface FemStats {
  steps: number;
  /** Σ over steps of the node count — the cost proxy. */
  nodeSteps: number;
  nodesMin: number;
  nodesMax: number;
  nodesFinal: number;
  dtMin: number;
  dtMax: number;
  remeshes: number;
  dxMin: number;
  dxMax: number;
  /** Largest normalised element indicator seen at a re-mesh is 1 by construction; the raw maximum is reported. */
  etaMax: number;
}

/** Advances the engine from t0 to T. */
export function marchFem(engine: FemEngine1D, opt: FemMarchOptions): FemStats {
  const { ctx } = opt;
  const stats: FemStats = {
    steps: 0,
    nodeSteps: 0,
    nodesMin: engine.nodes,
    nodesMax: engine.nodes,
    nodesFinal: engine.nodes,
    dtMin: Number.POSITIVE_INFINITY,
    dtMax: 0,
    remeshes: 0,
    dxMin: Number.POSITIVE_INFINITY,
    dxMax: 0,
    etaMax: 0,
  };
  const trackDx = (): void => {
    for (let i = 0; i < engine.n; i++) {
      const dx = (engine.x[i + 1] as number) - (engine.x[i] as number);
      if (dx < stats.dxMin) stats.dxMin = dx;
      if (dx > stats.dxMax) stats.dxMax = dx;
    }
  };
  trackDx();
  engine.time = opt.t0;

  const remesh = (): boolean => {
    const a = opt.adapt;
    if (!a) return false;
    const eta = engine.indicators();
    for (let i = 0; i < eta.length; i++) stats.etaMax = Math.max(stats.etaMax, eta[i] as number);
    const actions = femActions(eta, a.splitThreshold, a.mergeThreshold);
    const r = adaptDyadicMesh({ x: engine.x, lev: engine.lev }, engine.u, actions, a.spec);
    if (r.refined === 0 && r.merged === 0) return false;
    engine.setMesh(r.mesh, r.u);
    stats.remeshes++;
    trackDx();
    stats.nodesMin = Math.min(stats.nodesMin, engine.nodes);
    stats.nodesMax = Math.max(stats.nodesMax, engine.nodes);
    return true;
  };

  // Initial adaptation: refine/coarsen against the projected initial data.
  if (opt.adapt) {
    const a = opt.adapt;
    engine.project(a.initial, a.scale, opt.t0);
    for (let pass = 0; pass < a.spec.maxLevel + 2; pass++) {
      if (!remesh()) break;
      engine.project(a.initial, a.scale, opt.t0);
    }
    // The initial adaptation is set-up, not part of the run: its statistics start afresh.
    stats.remeshes = 0;
    stats.etaMax = 0;
    stats.nodesMin = engine.nodes;
    stats.nodesMax = engine.nodes;
  }

  const snaps = [...(opt.snapshots ?? [])].filter((s) => s > opt.t0 && s < opt.T);
  snaps.sort((p, q) => p - q);
  snaps.push(opt.T);
  let snapIdx = 0;
  const eps = 1e-12 * Math.max(1, Math.abs(opt.T));

  const stepEstimate =
    (opt.T - opt.t0) / (opt.scheme === "explicit" ? Math.min(opt.dt, engine.stableDt()) : opt.dt);
  // Work in budget units (the planner's charge): node-steps × the profile's 1D work factor.
  const workFactor = workFactorOf("FEM", 1);
  assertWork(ctx, engine.nodes * stepEstimate * workFactor, "the finite-element time march");
  const progressEvery = Math.max(1, Math.floor((opt.T - opt.t0) / opt.dt / 40));
  let t = opt.t0;
  while (t < opt.T - eps) {
    throwIfAborted(ctx);
    if (ctx.maxNodeSteps !== undefined) {
      assertWork(ctx, stats.nodeSteps * workFactor, "the finite-element time march");
    }
    const target = snaps[snapIdx] as number;
    let dt = Math.min(opt.dt, target - t);
    if (opt.scheme === "explicit") dt = Math.min(dt, engine.stableDt());
    const last = t + dt >= target - eps;
    if (last) dt = target - t;

    if (opt.adapt) engine.rememberState();
    if (opt.scheme === "crank-nicolson" && opt.rannacher && stats.steps === 0) {
      engine.step(dt / 2, "backward-euler");
      // u_t of the estimator is measured over the last (half) step
      if (opt.adapt) engine.rememberState();
      engine.step(dt / 2, "backward-euler");
    } else {
      engine.step(dt, opt.scheme);
    }
    t = last ? target : t + dt;
    stats.steps++;
    stats.nodeSteps += engine.nodes;
    stats.dtMin = Math.min(stats.dtMin, dt);
    stats.dtMax = Math.max(stats.dtMax, dt);

    if (last) {
      opt.onSnapshot?.(t, engine);
      snapIdx++;
    }
    if (opt.adapt && stats.steps % opt.adapt.every === 0 && t < opt.T - eps) remesh();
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
