/**
 * 2D bilinear (Q1) finite elements on a rectangle (FEM / AdaptiveFEM for P4, M2c):
 *
 *   u_tt + γ u_t = c² Δu   ⇒   M ü + γ M u̇ + c² K u = 0   (damping matrix C = γ·M, "mass-proportional").
 *
 * The mesh is a tensor product of two 1D node sets (x_i) × (y_j), so M = M_x ⊗ M_y and
 * K = K_x ⊗ M_y + M_x ⊗ K_y with tridiagonal 1D factors; every operator is applied matrix-free in
 * a few tridiagonal passes. Dirichlet data on the box boundary come from the analytic modal
 * solution φ(x, y)·T(t) (values, rates and accelerations), exactly like the finite-difference
 * subtask solver, which also gives the initial data (u⁰ = φ, u_t⁰ = 0).
 *
 * Time integration is Newmark-β:
 *   - `crank-nicolson`  → average acceleration (β = ¼, γ = ½): implicit, unconditionally stable,
 *     second order; consistent mass (default) or lumped; each step solves
 *     [(1 + γΔtγ_d) M + βΔt²c²K] a = r by Jacobi-preconditioned CG (SPD);
 *   - `leapfrog`        → central difference (β = 0, γ = ½): explicit with the lumped mass
 *     (a diagonal solve); stable for Δt ≤ 2/ω_max, and the finite-difference rule
 *     Δt = courant·Δt_CFL (≤ 0.7 · h/(c√2)) is well inside that bound for bilinear elements.
 *
 * AdaptiveFEM (`solveQ1Box` with `adaptive`) is solve → estimate → mark → refine over dyadic strips:
 * the Kelly-type gradient-jump indicator of the final field marks element strips (an x- or y-interval
 * is bisected when its largest element indicator exceeds {@link MARK_FRACTION} of the maximum;
 * 2:1 graded by the same dyadic machinery as the 1D solvers), the problem is re-solved on the refined
 * tensor mesh and the loop stops when the Richardson-type estimate (difference of two successive
 * solutions on the coarse nodes, divided by 2^p − 1 = 3) is ≤ ε. Every trial mesh is counted in the cost.
 */
import { workFactorOf } from "../../intelligence/methods.ts";
import type { SolveContext } from "../../modules.ts";
import { adaptDyadicMesh, type DyadicSpec } from "../diffusion.ts";
import { linspace } from "../math.ts";
import { analyticAmplitudeP4, type P4Params, RESOLVE_POINTS } from "../p4.ts";
import { assertWork, checkpoint, isWorkBudgetError, SolverInputError } from "../runtime.ts";

/**
 * Work accounting in budget units (one unit ≈ one explicit stencil node-update, `workFactorOf`): a
 * Newmark step costs `STEP_WORK` (right-hand side: three operator applications) plus `CG_ITERATION_WORK`
 * per CG iteration (one operator application and the vector updates). The planner charges the profile's
 * `workFactorOf("FEM", 2)` = 12 per node-step (≈ 3 + 1.5 × 6 iterations); the march counts the actual
 * iterations, so a stiffer system is stopped at the budget instead of overrunning the plan.
 */
const STEP_WORK = 3;
const CG_ITERATION_WORK = 1.5;
/** Strips with η_strip/η_max above this are bisected. */
export const MARK_FRACTION = 0.2;
/**
 * Memory of one Q1 solve per node: ~20 Float64Arrays (state, predictors, CG vectors, operator
 * scratch, shape, preconditioners) + masks ≈ 170 bytes. A trial mesh may not exceed 48 MB (≈ 2.8·10⁵
 * nodes), far below the 128 MB of an isolate that also holds the reference, the field copies and the
 * JSON result.
 */
const Q1_BYTES_PER_NODE = 170;
const MAX_TRIAL_BYTES = 48_000_000;
const CG_TOLERANCE = 1e-12;
const CG_MAX_ITERATIONS = 500;

export type Q1Scheme = "newmark" | "central-difference";

/** T(t), T′(t), T″(t) of the modal amplitude (T″ from the ODE T″ + γT′ + ω²T = 0). */
export function amplitudeRatesP4(p: P4Params, t: number): { T: number; dT: number; ddT: number } {
  const w2 = (p.c * Math.PI) ** 2 * ((p.mode.m / p.Lx) ** 2 + (p.mode.n / p.Ly) ** 2);
  const half = p.gamma / 2;
  const decay = Math.exp(-half * t);
  const disc = w2 - half * half;
  const T = analyticAmplitudeP4(p, t);
  let dT: number;
  if (Math.abs(disc) < 1e-12 * Math.max(w2, 1)) {
    dT = -half * half * t * decay;
  } else if (disc > 0) {
    const wd = Math.sqrt(disc);
    dT = -(w2 / wd) * decay * Math.sin(wd * t);
  } else {
    const beta = Math.sqrt(-disc);
    dT =
      0.5 * (1 + half / beta) * (beta - half) * Math.exp((beta - half) * t) -
      0.5 * (1 - half / beta) * (beta + half) * Math.exp(-(beta + half) * t);
  }
  return { T, dT, ddT: -p.gamma * dT - w2 * T };
}

// ───────────────────────────── 1D factors and matrix-free operators ─────────────────────────────

interface Tri {
  d: Float64Array;
  o: Float64Array;
}

/** 1D mass matrix on the nodes `xs` (consistent h/6·[2 1; 1 2] or row-sum lumped h/2·I). */
function massTri(xs: Float64Array, lumped: boolean): Tri {
  const n = xs.length;
  const d = new Float64Array(n);
  const o = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const h = (xs[i + 1] as number) - (xs[i] as number);
    if (lumped) {
      d[i] = (d[i] as number) + h / 2;
      d[i + 1] = (d[i + 1] as number) + h / 2;
    } else {
      o[i] = h / 6;
      d[i] = (d[i] as number) + h / 3;
      d[i + 1] = (d[i + 1] as number) + h / 3;
    }
  }
  return { d, o };
}

/** 1D stiffness matrix (1/h)·[1 −1; −1 1] on the nodes `xs`. */
function stiffTri(xs: Float64Array): Tri {
  const n = xs.length;
  const d = new Float64Array(n);
  const o = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const s = 1 / ((xs[i + 1] as number) - (xs[i] as number));
    o[i] = -s;
    d[i] = (d[i] as number) + s;
    d[i + 1] = (d[i + 1] as number) + s;
  }
  return { d, o };
}

function applyX(t: Tri, src: Float64Array, dst: Float64Array, nx1: number, ny1: number): void {
  const { d, o } = t;
  for (let j = 0; j < ny1; j++) {
    const b = j * nx1;
    dst[b] = (d[0] as number) * (src[b] as number) + (o[0] as number) * (src[b + 1] as number);
    for (let i = 1; i < nx1 - 1; i++) {
      dst[b + i] =
        (o[i - 1] as number) * (src[b + i - 1] as number) +
        (d[i] as number) * (src[b + i] as number) +
        (o[i] as number) * (src[b + i + 1] as number);
    }
    dst[b + nx1 - 1] =
      (o[nx1 - 2] as number) * (src[b + nx1 - 2] as number) +
      (d[nx1 - 1] as number) * (src[b + nx1 - 1] as number);
  }
}

function applyY(t: Tri, src: Float64Array, dst: Float64Array, nx1: number, ny1: number): void {
  const { d, o } = t;
  for (let j = 0; j < ny1; j++) {
    const b = j * nx1;
    const dj = d[j] as number;
    const lo = j > 0 ? (o[j - 1] as number) : 0;
    const hi = j < ny1 - 1 ? (o[j] as number) : 0;
    for (let i = 0; i < nx1; i++) {
      let v = dj * (src[b + i] as number);
      if (j > 0) v += lo * (src[b - nx1 + i] as number);
      if (j < ny1 - 1) v += hi * (src[b + nx1 + i] as number);
      dst[b + i] = v;
    }
  }
}

/**
 * Matrix-free  out = aM·M·U + bK·K·U  on the tensor mesh. The stiffness is always the Galerkin one,
 * K = K_x⊗Mᶜ_y + Mᶜ_x⊗K_y with the *consistent* 1D mass Mᶜ; only the mass matrix M of the dynamic
 * term is lumped when requested (M = M_x⊗M_y with M the 1D row-sum lumped mass).
 */
class Q1Operators {
  readonly nx1: number;
  readonly ny1: number;
  readonly size: number;
  /** 1D mass factors of M (lumped or consistent) and the consistent ones of K. */
  readonly mx: Tri;
  readonly my: Tri;
  readonly cx: Tri;
  readonly cy: Tri;
  readonly kx: Tri;
  readonly ky: Tri;
  private readonly lumped: boolean;
  private readonly s1: Float64Array;
  private readonly s2: Float64Array;
  private readonly s3: Float64Array;
  private readonly s4: Float64Array;

  constructor(xs: Float64Array, ys: Float64Array, lumped: boolean) {
    this.nx1 = xs.length;
    this.ny1 = ys.length;
    this.size = this.nx1 * this.ny1;
    this.lumped = lumped;
    this.cx = massTri(xs, false);
    this.cy = massTri(ys, false);
    this.mx = lumped ? massTri(xs, true) : this.cx;
    this.my = lumped ? massTri(ys, true) : this.cy;
    this.kx = stiffTri(xs);
    this.ky = stiffTri(ys);
    this.s1 = new Float64Array(this.size);
    this.s2 = new Float64Array(this.size);
    this.s3 = new Float64Array(this.size);
    this.s4 = new Float64Array(this.size);
  }

  apply(u: Float64Array, out: Float64Array, aM: number, bK: number): void {
    const { nx1, ny1, size, s1, s2, s3, s4 } = this;
    if (bK === 0) {
      applyX(this.mx, u, s1, nx1, ny1);
      applyY(this.my, s1, out, nx1, ny1);
      if (aM !== 1) for (let k = 0; k < size; k++) out[k] = aM * (out[k] as number);
      return;
    }
    // K u = Mᶜ_y(K_x u) + K_y(Mᶜ_x u)
    applyX(this.cx, u, s1, nx1, ny1);
    applyX(this.kx, u, s2, nx1, ny1);
    if (aM === 0 || !this.lumped) {
      for (let k = 0; k < size; k++) s3[k] = aM * (s1[k] as number) + bK * (s2[k] as number);
      applyY(this.cy, s3, out, nx1, ny1);
    } else {
      // lumped dynamic mass: M u = M_y(M_x u) on its own
      applyY(this.cy, s2, s3, nx1, ny1);
      applyX(this.mx, u, s4, nx1, ny1);
      applyY(this.my, s4, out, nx1, ny1);
      for (let k = 0; k < size; k++) {
        out[k] = aM * (out[k] as number) + bK * (s3[k] as number);
      }
    }
    applyY(this.ky, s1, s4, nx1, ny1);
    for (let k = 0; k < size; k++) out[k] = (out[k] as number) + bK * (s4[k] as number);
  }

  /** diag(aM·M + bK·K) for the Jacobi preconditioner. */
  diagonal(aM: number, bK: number): Float64Array {
    const { nx1, ny1 } = this;
    const out = new Float64Array(this.size);
    for (let j = 0; j < ny1; j++) {
      const myd = this.my.d[j] as number;
      const cyd = this.cy.d[j] as number;
      const kyd = this.ky.d[j] as number;
      for (let i = 0; i < nx1; i++) {
        const mxd = this.mx.d[i] as number;
        const cxd = this.cx.d[i] as number;
        out[j * nx1 + i] = aM * mxd * myd + bK * ((this.kx.d[i] as number) * cyd + cxd * kyd);
      }
    }
    return out;
  }
}

// ───────────────────────────── Newmark march ─────────────────────────────

export interface NewmarkOptions {
  scheme: Q1Scheme;
  lumped: boolean;
  /** Upper bound of Δt (Θ.τ); the FD rule Δt = courant·Δt_CFL applies below it. */
  dtMax: number;
  lastTime: number;
  ctx: SolveContext;
}

/** Δt = the largest step ≤ min(courant·Δt_CFL, Θ.τ) that divides the last report time into whole steps. */
function timeStepOf(
  p: P4Params,
  xs: Float64Array,
  ys: Float64Array,
  dtMax: number,
  last: number,
): { dt: number; totalSteps: number; hxMin: number; hyMin: number } {
  let hxMin = Number.POSITIVE_INFINITY;
  let hyMin = Number.POSITIVE_INFINITY;
  for (let i = 0; i < xs.length - 1; i++)
    hxMin = Math.min(hxMin, (xs[i + 1] as number) - (xs[i] as number));
  for (let j = 0; j < ys.length - 1; j++)
    hyMin = Math.min(hyMin, (ys[j + 1] as number) - (ys[j] as number));
  const dtCfl = 1 / (p.c * Math.sqrt(1 / (hxMin * hxMin) + 1 / (hyMin * hyMin)));
  const dt = last / Math.max(1, Math.ceil(last / Math.min(p.courant * dtCfl, dtMax) - 1e-9));
  return { dt, totalSteps: Math.max(1, Math.round(last / dt)), hxMin, hyMin };
}

export interface NewmarkRun {
  field: Float64Array;
  steps: number;
  dt: number;
  nodeSteps: number;
  /** Work actually done, in budget units (steps × `STEP_WORK` + CG iterations × `CG_ITERATION_WORK`). */
  work: number;
  /** Total CG iterations of all implicit solves (0 for the explicit central difference). */
  cgIterations: number;
  courantNumber: number;
}

/**
 * Newmark-β march of the damped wave equation on the tensor mesh `xs × ys` (absolute coordinates)
 * with the analytic modal Dirichlet data; returns the field at `lastTime`.
 */
export function newmarkBox(
  p: P4Params,
  xs: Float64Array,
  ys: Float64Array,
  o: NewmarkOptions,
): NewmarkRun {
  const nx1 = xs.length;
  const ny1 = ys.length;
  const size = nx1 * ny1;
  const explicit = o.scheme === "central-difference";
  if (explicit && !o.lumped) {
    throw new SolverInputError(
      "FEM on P4: the explicit central difference needs the lumped mass (use mass 'lumped' or scheme 'crank-nicolson')",
    );
  }
  const beta = explicit ? 0 : 0.25;
  const gammaN = 0.5;
  const { dt, totalSteps, hxMin, hyMin } = timeStepOf(p, xs, ys, o.dtMax, o.lastTime);
  // Up front: the planner's charge (the profile's 2D work factor; the explicit step needs no CG).
  assertWork(
    o.ctx,
    size * totalSteps * (explicit ? STEP_WORK : workFactorOf("FEM", 2)),
    "the Newmark march of the Q1 finite-element model",
  );
  let work = 0;

  const op = new Q1Operators(xs, ys, o.lumped);
  const gd = p.gamma;
  const aM = 1 + gammaN * dt * gd;
  const bK = beta * dt * dt * p.c * p.c;
  const invDiag = op.diagonal(aM, bK);
  for (let k = 0; k < size; k++) invDiag[k] = 1 / (invDiag[k] as number);

  // boundary dofs and the modal shape at all nodes
  const phi = new Float64Array(size);
  const isBoundary = new Uint8Array(size);
  const boundary: number[] = [];
  for (let j = 0; j < ny1; j++) {
    const sy = Math.sin((p.mode.n * Math.PI * (ys[j] as number)) / p.Ly);
    for (let i = 0; i < nx1; i++) {
      const idx = j * nx1 + i;
      phi[idx] = Math.sin((p.mode.m * Math.PI * (xs[i] as number)) / p.Lx) * sy;
      if (i === 0 || i === nx1 - 1 || j === 0 || j === ny1 - 1) {
        isBoundary[idx] = 1;
        boundary.push(idx);
      }
    }
  }
  const zeroBoundary = (v: Float64Array): void => {
    for (const idx of boundary) v[idx] = 0;
  };

  let cgIterations = 0;
  const diagM = op.diagonal(1, 0);
  const r = new Float64Array(size);
  const z = new Float64Array(size);
  const pv = new Float64Array(size);
  const ap = new Float64Array(size);
  /** Solves A x = b on the interior dofs (boundary entries of b and x are zero); returns iterations. */
  const solve = (b: Float64Array, x: Float64Array, matM: number, matK: number): number => {
    if (matK === 0 && o.lumped) {
      for (let k = 0; k < size; k++) {
        x[k] = isBoundary[k] ? 0 : (b[k] as number) / (matM * (diagM[k] as number));
      }
      return 0;
    }
    let bnorm = 0;
    for (let k = 0; k < size; k++) bnorm += (b[k] as number) * (b[k] as number);
    bnorm = Math.sqrt(bnorm);
    if (bnorm === 0) {
      x.fill(0);
      return 0;
    }
    const inv = matM === aM && matK === bK ? invDiag : invDiagOf(matM, matK);
    op.apply(x, ap, matM, matK);
    let rz = 0;
    for (let k = 0; k < size; k++) {
      const rk = isBoundary[k] ? 0 : (b[k] as number) - (ap[k] as number);
      r[k] = rk;
      z[k] = rk * (inv[k] as number);
      pv[k] = z[k] as number;
      rz += rk * (z[k] as number);
    }
    let it = 0;
    for (; it < CG_MAX_ITERATIONS; it++) {
      let rnorm = 0;
      for (let k = 0; k < size; k++) rnorm += (r[k] as number) * (r[k] as number);
      if (Math.sqrt(rnorm) <= CG_TOLERANCE * bnorm) break;
      op.apply(pv, ap, matM, matK);
      zeroBoundary(ap);
      let pap = 0;
      for (let k = 0; k < size; k++) pap += (pv[k] as number) * (ap[k] as number);
      if (!(pap > 0)) break;
      const alpha = rz / pap;
      let rzNew = 0;
      for (let k = 0; k < size; k++) {
        x[k] = (x[k] as number) + alpha * (pv[k] as number);
        const rk = (r[k] as number) - alpha * (ap[k] as number);
        r[k] = rk;
        const zk = rk * (inv[k] as number);
        z[k] = zk;
        rzNew += rk * zk;
      }
      const betaCg = rzNew / rz;
      rz = rzNew;
      for (let k = 0; k < size; k++) pv[k] = (z[k] as number) + betaCg * (pv[k] as number);
    }
    return it;
  };
  const invDiagOf = (matM: number, matK: number): Float64Array => {
    const d = op.diagonal(matM, matK);
    for (let k = 0; k < size; k++) d[k] = 1 / (d[k] as number);
    return d;
  };

  const u = new Float64Array(size);
  const v = new Float64Array(size);
  const a = new Float64Array(size);
  const ut = new Float64Array(size);
  const vt = new Float64Array(size);
  const aB = new Float64Array(size);
  const rhs = new Float64Array(size);
  const tmp = new Float64Array(size);
  const aI = new Float64Array(size);
  u.set(phi);

  // a⁰: M a⁰ = −(γ M v⁰ + c² K u⁰) with prescribed boundary accelerations φ_B T″(0)
  {
    const r0 = amplitudeRatesP4(p, 0);
    aB.fill(0);
    for (const idx of boundary) aB[idx] = (phi[idx] as number) * r0.ddT;
    op.apply(u, rhs, 0, p.c * p.c);
    op.apply(v, tmp, gd, 0);
    for (let k = 0; k < size; k++) rhs[k] = -((rhs[k] as number) + (tmp[k] as number));
    op.apply(aB, tmp, 1, 0);
    for (let k = 0; k < size; k++) rhs[k] = (rhs[k] as number) - (tmp[k] as number);
    zeroBoundary(rhs);
    aI.fill(0);
    cgIterations += solve(rhs, aI, 1, 0);
    for (let k = 0; k < size; k++) a[k] = (aI[k] as number) + (aB[k] as number);
  }

  const checkpointEvery = Math.max(1, Math.floor(totalSteps / 20));
  const dt2 = dt * dt;
  for (let step = 1; step <= totalSteps; step++) {
    const rate = amplitudeRatesP4(p, step * dt);
    for (let k = 0; k < size; k++) {
      const ak = a[k] as number;
      ut[k] = (u[k] as number) + dt * (v[k] as number) + (0.5 - beta) * dt2 * ak;
      vt[k] = (v[k] as number) + (1 - gammaN) * dt * ak;
    }
    aB.fill(0);
    for (const idx of boundary) {
      const ph = phi[idx] as number;
      const aNew = ph * rate.ddT;
      aB[idx] = aNew;
      ut[idx] = ph * rate.T - beta * dt2 * aNew;
      vt[idx] = ph * rate.dT - gammaN * dt * aNew;
    }
    // interior rows of  A a = −(γ M ṽ + c² K ũ) − A a_B
    op.apply(ut, rhs, 0, p.c * p.c);
    op.apply(vt, tmp, gd, 0);
    for (let k = 0; k < size; k++) rhs[k] = -((rhs[k] as number) + (tmp[k] as number));
    op.apply(aB, tmp, aM, bK);
    for (let k = 0; k < size; k++) rhs[k] = (rhs[k] as number) - (tmp[k] as number);
    zeroBoundary(rhs);
    for (let k = 0; k < size; k++) aI[k] = isBoundary[k] ? 0 : (a[k] as number);
    const iterations = solve(rhs, aI, aM, bK);
    cgIterations += iterations;
    work += size * (STEP_WORK + CG_ITERATION_WORK * iterations);
    assertWork(o.ctx, work, "the Newmark march of the Q1 finite-element model");
    for (let k = 0; k < size; k++) {
      const ak = (aI[k] as number) + (aB[k] as number);
      a[k] = ak;
      u[k] = (ut[k] as number) + beta * dt2 * ak;
      v[k] = (vt[k] as number) + gammaN * dt * ak;
    }
    for (const idx of boundary) {
      u[idx] = (phi[idx] as number) * rate.T;
      v[idx] = (phi[idx] as number) * rate.dT;
    }
    if (step % checkpointEvery === 0) {
      checkpoint(o.ctx, step / totalSteps, "time-step", { step });
    }
  }
  return {
    field: u,
    steps: totalSteps,
    dt,
    nodeSteps: size * totalSteps,
    work,
    cgIterations,
    courantNumber: p.c * dt * Math.sqrt(1 / (hxMin * hxMin) + 1 / (hyMin * hyMin)),
  };
}

// ───────────────────────────── error measure on a graded tensor mesh ─────────────────────────────

interface AxisSamples {
  base: Int32Array;
  weight: Float64Array;
  k: number;
  mode: Float64Array;
}

/** `q` midpoints of the box axis, 4-point Lagrange weights on the actual node coordinates. */
function axisSamplesGraded(
  nodes: Float64Array,
  q: number,
  lo: number,
  len: number,
  modeCount: number,
  total: number,
): AxisSamples {
  const n = nodes.length;
  const k = Math.min(4, n);
  const base = new Int32Array(q);
  const weight = new Float64Array(q * k);
  const mode = new Float64Array(q);
  for (let s = 0; s < q; s++) {
    const xq = lo + ((s + 0.5) / q) * len;
    let iv = 0;
    let hi = n - 1;
    while (hi - iv > 1) {
      const mid = (iv + hi) >>> 1;
      if ((nodes[mid] as number) <= xq) iv = mid;
      else hi = mid;
    }
    const b = Math.min(Math.max(iv - 1, 0), n - k);
    base[s] = b;
    for (let a = 0; a < k; a++) {
      let w = 1;
      for (let c = 0; c < k; c++) {
        if (c !== a) {
          w *=
            (xq - (nodes[b + c] as number)) / ((nodes[b + a] as number) - (nodes[b + c] as number));
        }
      }
      weight[s * k + a] = w;
    }
    mode[s] = Math.sin((modeCount * Math.PI * xq) / total);
  }
  return { base, weight, k, mode };
}

const MAX_SAMPLES_PER_AXIS = 600;

/**
 * RMS of (u_num − a·φ) over the box on an independent sampling grid (≥ 2 samples per cell and ≥ 8 per
 * half-wavelength), 4-point Lagrange interpolation of the nodal field — the same definition as the
 * finite-difference subtask solver (`boxRmsError`), generalised to graded node sets.
 */
export function boxRmsErrorGraded(
  p: P4Params,
  box: { x0: number; x1: number; y0: number; y1: number },
  xs: Float64Array,
  ys: Float64Array,
  field: Float64Array,
  aLast: number,
): number {
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  const hwx = (p.mode.m * (box.x1 - box.x0)) / p.Lx;
  const hwy = (p.mode.n * (box.y1 - box.y0)) / p.Ly;
  const qx = Math.min(MAX_SAMPLES_PER_AXIS, Math.max(2 * nx + 1, Math.ceil(8 * hwx), 8));
  const qy = Math.min(MAX_SAMPLES_PER_AXIS, Math.max(2 * ny + 1, Math.ceil(8 * hwy), 8));
  const ax = axisSamplesGraded(xs, qx, box.x0, box.x1 - box.x0, p.mode.m, p.Lx);
  const ay = axisSamplesGraded(ys, qy, box.y0, box.y1 - box.y0, p.mode.n, p.Ly);
  const stride = nx + 1;
  let s = 0;
  for (let j = 0; j < qy; j++) {
    const by = ay.base[j] as number;
    for (let i = 0; i < qx; i++) {
      const bx = ax.base[i] as number;
      let u = 0;
      for (let b = 0; b < ay.k; b++) {
        const wy = ay.weight[j * ay.k + b] as number;
        const row = (by + b) * stride + bx;
        let line = 0;
        for (let a = 0; a < ax.k; a++) {
          line += (ax.weight[i * ax.k + a] as number) * (field[row + a] as number);
        }
        u += wy * line;
      }
      const d = u - aLast * (ax.mode[i] as number) * (ay.mode[j] as number);
      s += d * d;
    }
  }
  return Math.sqrt(s / (qx * qy));
}

// ───────────────────────────── adaptive strips ─────────────────────────────

/**
 * Kelly-type gradient-jump indicator of a Q1 field: for every interior edge the jump of the normal
 * derivative [∂ₙu] (linear along the edge, so its L² norm is exact from the two end values) enters
 * η_K² += (h_K^⊥/2)·‖[∂ₙu]‖²_edge for both neighbouring elements; returns the per-strip maxima.
 */
export function stripIndicators(
  xs: Float64Array,
  ys: Float64Array,
  field: Float64Array,
): { etaX: Float64Array; etaY: Float64Array } {
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  const s = nx + 1;
  const eta2 = new Float64Array(nx * ny);
  const f = (i: number, j: number): number => field[j * s + i] as number;
  for (let i = 1; i < nx; i++) {
    const hl = (xs[i] as number) - (xs[i - 1] as number);
    const hr = (xs[i + 1] as number) - (xs[i] as number);
    for (let j = 0; j < ny; j++) {
      const jump = (row: number): number =>
        (f(i + 1, row) - f(i, row)) / hr - (f(i, row) - f(i - 1, row)) / hl;
      const a0 = jump(j);
      const a1 = jump(j + 1);
      const hy = (ys[j + 1] as number) - (ys[j] as number);
      const edge = (hy * (a0 * a0 + a0 * a1 + a1 * a1)) / 3;
      eta2[j * nx + (i - 1)] = (eta2[j * nx + (i - 1)] as number) + (hl / 2) * edge;
      eta2[j * nx + i] = (eta2[j * nx + i] as number) + (hr / 2) * edge;
    }
  }
  for (let j = 1; j < ny; j++) {
    const hd = (ys[j] as number) - (ys[j - 1] as number);
    const hu = (ys[j + 1] as number) - (ys[j] as number);
    for (let i = 0; i < nx; i++) {
      const jump = (col: number): number =>
        (f(col, j + 1) - f(col, j)) / hu - (f(col, j) - f(col, j - 1)) / hd;
      const b0 = jump(i);
      const b1 = jump(i + 1);
      const hx = (xs[i + 1] as number) - (xs[i] as number);
      const edge = (hx * (b0 * b0 + b0 * b1 + b1 * b1)) / 3;
      eta2[(j - 1) * nx + i] = (eta2[(j - 1) * nx + i] as number) + (hd / 2) * edge;
      eta2[j * nx + i] = (eta2[j * nx + i] as number) + (hu / 2) * edge;
    }
  }
  const etaX = new Float64Array(nx);
  const etaY = new Float64Array(ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const e = Math.sqrt(eta2[j * nx + i] as number);
      if (e > (etaX[i] as number)) etaX[i] = e;
      if (e > (etaY[j] as number)) etaY[j] = e;
    }
  }
  return { etaX, etaY };
}

function axisSpec(lo: number, hi: number, cells: number, maxLevel: number): DyadicSpec {
  const dxBase = (hi - lo) / cells;
  return { a: lo, b: hi, baseCells: cells, maxLevel, dxBase, dxFinest: dxBase / 2 ** maxLevel };
}

function refineStrips(
  nodes: Float64Array,
  levels: Int16Array,
  eta: Float64Array,
  spec: DyadicSpec,
): { nodes: Float64Array; levels: Int16Array; refined: number } {
  let max = 0;
  for (let i = 0; i < eta.length; i++) max = Math.max(max, eta[i] as number);
  const actions = Array.from({ length: eta.length }, (_, i) =>
    max > 0 && (eta[i] as number) / max > MARK_FRACTION ? ("refine" as const) : ("keep" as const),
  );
  const r = adaptDyadicMesh(
    { x: nodes, lev: levels },
    new Float64Array(nodes.length),
    actions,
    spec,
  );
  return { nodes: r.mesh.x, levels: r.mesh.lev, refined: r.refined };
}

export interface Q1BoxOptions {
  scheme: Q1Scheme;
  lumped: boolean;
  dtMax: number;
  lastTime: number;
  /** Subtask grid: intervals along x and y. */
  nx: number;
  ny: number;
  adaptive: boolean;
  maxDoublings: number;
  /** Θ.hMin: no strip is bisected below this spacing (the refinement levels are capped per axis). */
  hMin?: number;
  epsilon: number;
  /** RMS_Ω of the reference field (the error normalisation). */
  refRms: number;
  ctx: SolveContext;
}

export interface Q1BoxResult extends NewmarkRun {
  xs: Float64Array;
  ys: Float64Array;
  /** Per accepted refinement: coarse intervals, estimate. */
  trials: Array<{
    nx: number;
    ny: number;
    estimate: number;
    refinedStripsX: number;
    refinedStripsY: number;
  }>;
  /** `null` for the non-adaptive method. */
  converged: boolean | null;
  /** Cost of all trial meshes (node-steps). */
  totalNodeSteps: number;
  /** Work of all completed meshes in budget units (what the budget was charged). */
  totalWork: number;
  totalCgIterations: number;
}

/** FEM on a box: one tensor mesh, or solve → estimate → mark → refine until the estimate ≤ ε. */
export function solveQ1Box(
  p: P4Params,
  box: { x0: number; x1: number; y0: number; y1: number },
  o: Q1BoxOptions,
): Q1BoxResult {
  let xs = linspace(box.x0, box.x1, o.nx + 1);
  let ys = linspace(box.y0, box.y1, o.ny + 1);
  /** One march; `budget` replaces the context's work budget (the part the previous meshes left). */
  const march = (budget?: number): NewmarkRun =>
    newmarkBox(p, xs, ys, {
      scheme: o.scheme,
      lumped: o.lumped,
      dtMax: o.dtMax,
      lastTime: o.lastTime,
      ctx: budget === undefined ? o.ctx : { ...o.ctx, maxNodeSteps: budget },
    });
  let run = march();
  let totalNodeSteps = run.nodeSteps;
  let totalWork = run.work;
  let totalCg = run.cgIterations;
  const trials: Q1BoxResult["trials"] = [];
  let converged: boolean | null = null;
  if (o.adaptive) {
    converged = false;
    // Levels per axis: at most maxDoublings, and the finest strip stays ≥ Θ.hMin.
    const levelsOf = (len: number, cells: number): number =>
      o.hMin === undefined
        ? o.maxDoublings
        : Math.max(0, Math.min(o.maxDoublings, Math.floor(Math.log2(len / cells / o.hMin) + 1e-9)));
    const levelsX = levelsOf(box.x1 - box.x0, o.nx);
    const levelsY = levelsOf(box.y1 - box.y0, o.ny);
    const specX = axisSpec(box.x0, box.x1, o.nx, levelsX);
    const specY = axisSpec(box.y0, box.y1, o.ny, levelsY);
    let levX: Int16Array = new Int16Array(o.nx);
    let levY: Int16Array = new Int16Array(o.ny);
    const rounds = Math.max(levelsX, levelsY);
    for (let d = 0; d < rounds; d++) {
      checkpoint(o.ctx, (d + 1) / (rounds + 1), "refine", { nx: xs.length - 1 });
      const ind = stripIndicators(xs, ys, run.field);
      const rx = refineStrips(xs, levX, ind.etaX, specX);
      const ry = refineStrips(ys, levY, ind.etaY, specY);
      if (rx.refined === 0 && ry.refined === 0) break;
      if (rx.nodes.length * ry.nodes.length * Q1_BYTES_PER_NODE > MAX_TRIAL_BYTES) break;
      // The refinement is bounded by the work budget as well: a trial mesh whose planned work would
      // take the whole run past the limit is not started (the run ends on the finest mesh it could
      // afford, `converged: false`), instead of throwing half way through the refined march.
      if (o.ctx.maxNodeSteps !== undefined) {
        const next = timeStepOf(p, rx.nodes, ry.nodes, o.dtMax, o.lastTime);
        const perStep = o.scheme === "central-difference" ? STEP_WORK : workFactorOf("FEM", 2);
        const planned = rx.nodes.length * ry.nodes.length * next.totalSteps * perStep;
        if (totalWork + planned > o.ctx.maxNodeSteps) break;
      }
      const coarse = { xs, ys, field: run.field };
      const previous = { levX, levY };
      xs = rx.nodes;
      ys = ry.nodes;
      levX = rx.levels;
      levY = ry.levels;
      let fine: NewmarkRun;
      try {
        // The trial gets only what the finished meshes left of the budget; if it still runs out
        // (the actual CG work exceeds the plan), the last completed mesh is the result.
        fine = march(o.ctx.maxNodeSteps === undefined ? undefined : o.ctx.maxNodeSteps - totalWork);
      } catch (e) {
        if (!isWorkBudgetError(e)) throw e;
        xs = coarse.xs;
        ys = coarse.ys;
        levX = previous.levX;
        levY = previous.levY;
        break;
      }
      totalNodeSteps += fine.nodeSteps;
      totalWork += fine.work;
      totalCg += fine.cgIterations;
      // Richardson-type estimate: fine − coarse on the coarse nodes (the old nodes are a subset of
      // the new ones), area-weighted RMS, divided by 2² − 1 = 3 (second-order scheme).
      const mapX = nodeMap(coarse.xs, xs);
      const mapY = nodeMap(coarse.ys, ys);
      const cs = coarse.xs.length;
      const fs = xs.length;
      let acc = 0;
      for (let j = 0; j < coarse.ys.length; j++) {
        const wy = nodeWeight(coarse.ys, j);
        for (let i = 0; i < cs; i++) {
          const dlt =
            (fine.field[(mapY[j] as number) * fs + (mapX[i] as number)] as number) -
            (coarse.field[j * cs + i] as number);
          acc += wy * nodeWeight(coarse.xs, i) * dlt * dlt;
        }
      }
      const area = (box.x1 - box.x0) * (box.y1 - box.y0);
      const estimate = Math.sqrt(acc / area) / 3 / o.refRms;
      trials.push({
        nx: cs - 1,
        ny: coarse.ys.length - 1,
        estimate,
        refinedStripsX: rx.refined,
        refinedStripsY: ry.refined,
      });
      run = fine;
      // Both meshes of a pair that cannot resolve the mode alias to the same wrong field.
      const hwx = (p.mode.m * (box.x1 - box.x0)) / p.Lx;
      const hwy = (p.mode.n * (box.y1 - box.y0)) / p.Ly;
      const resolved =
        Math.min(
          hwx > 0 ? (cs - 1) / hwx : Number.POSITIVE_INFINITY,
          hwy > 0 ? (coarse.ys.length - 1) / hwy : Number.POSITIVE_INFINITY,
        ) >= RESOLVE_POINTS;
      if (estimate <= o.epsilon && resolved) {
        converged = true;
        break;
      }
    }
  }
  return {
    ...run,
    xs,
    ys,
    trials,
    converged,
    totalNodeSteps,
    totalWork,
    totalCgIterations: totalCg,
  };
}

/** Index in `fine` of every node of `coarse` (the fine node set is a superset; exact float matches). */
function nodeMap(coarse: Float64Array, fine: Float64Array): Int32Array {
  const out = new Int32Array(coarse.length);
  let k = 0;
  for (let i = 0; i < coarse.length; i++) {
    while (k < fine.length - 1 && (fine[k] as number) < (coarse[i] as number)) k++;
    out[i] = k;
  }
  return out;
}

/** Trapezoid weight of node i on a 1D node set. */
function nodeWeight(nodes: Float64Array, i: number): number {
  const left = i > 0 ? (nodes[i] as number) - (nodes[i - 1] as number) : 0;
  const right = i < nodes.length - 1 ? (nodes[i + 1] as number) - (nodes[i] as number) : 0;
  return (left + right) / 2;
}
