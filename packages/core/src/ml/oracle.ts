/**
 * Privileged teachers for the P3 Δx policy (M3e).
 *
 * During training the environment owns the reference solution (4096-cell run, observed at every
 * re-mesh time). {@link OracleDxController} uses it — information the production controller never
 * has — to decide where the mesh must be fine: it **refines** a cell where the true local error
 * against the reference is high and **coarsens** a sibling pair where it is negligible. The student
 * (the policy of `policy.ts`, which sees only the production features) is distilled from it with
 * DAgger (`dagger.ts`); the oracle itself is never shipped.
 *
 * Two privileged signals, both as a squared error relative to ‖u_ref‖² (so a threshold is a fraction
 * of the squared relative L2 error budget, independent of the profile and of time):
 *  - `err`: the error of the *current* numerical solution on the cell, against the reference at the
 *    same time — "the true local error";
 *  - `rep`: the interpolation error of the *next* reference snapshot on the cell (how well a
 *    piecewise-linear cell of this size can represent the solution it is about to carry) — a
 *    look-ahead that anticipates what the next interval needs rather than what the last one cost.
 * `both` takes the larger.
 */
import {
  type CellAction,
  type CellState,
  type DxController,
  HeuristicDxController,
  type MeshState,
} from "../solvers/controller.ts";
import type { EnvConfig, Reference } from "./ppo-env.ts";

export interface OracleConfig {
  signal: "rep" | "err" | "both";
  /** Refine a cell whose squared error share exceeds this fraction of ‖u_ref‖². */
  refineTol: number;
  /** Coarsen a sibling pair when the merged cell's error is below `refineTol / coarsenRatio`. */
  coarsenRatio: number;
  /** Snapshots ahead of the decision time used by the `rep` signal (0 = now, 1 = next re-mesh time). */
  lookahead: number;
}

export const DEFAULT_ORACLE: OracleConfig = {
  signal: "rep",
  refineTol: 1e-9,
  coarsenRatio: 64,
  lookahead: 1,
};

export function resolveOracle(patch: Partial<OracleConfig> = {}): OracleConfig {
  return { ...DEFAULT_ORACLE, ...patch };
}

export const oracleId = (c: OracleConfig): string =>
  `oracle[${c.signal},tol=${c.refineTol.toExponential(1)},ratio=${c.coarsenRatio},look=${c.lookahead}]`;

/** Σ_j (u_j − linear interpolant between nodes a and b)² over j ∈ [a, b]. */
function interpolationError(u: Float64Array, a: number, b: number): number {
  const ua = u[a] as number;
  const ub = u[b] as number;
  const span = b - a;
  let s = 0;
  for (let j = a + 1; j < b; j++) {
    const d = (u[j] as number) - (ua + ((ub - ua) * (j - a)) / span);
    s += d * d;
  }
  return s;
}

export class OracleDxController implements DxController {
  readonly id: string;
  private rep: Float64Array = new Float64Array(0);
  private err: Float64Array = new Float64Array(0);

  constructor(
    private readonly ref: Reference,
    private readonly env: EnvConfig,
    readonly config: OracleConfig = DEFAULT_ORACLE,
  ) {
    this.id = oracleId(config);
  }

  /** The teacher's action for every cell of `state` (the state must carry `nodeX`/`nodeU`). */
  decide(state: MeshState): CellAction[] {
    const { ref, config: cfg } = this;
    const cells = state.cells;
    const n = cells.length;
    const out: CellAction[] = new Array(n).fill("keep");
    const nodeU = state.nodeU;
    if (n === 0 || !nodeU) return out;
    // Snapshot k holds the reference at the (k+1)-th re-mesh time; index −1 is the initial condition,
    // which the initial adaptation at t = 0 needs. The look-ahead is applied before clamping.
    const nSnap = ref.u.length;
    const at = Math.round(state.t / (this.env.remeshEvery * ref.dt)) - 1;
    const now = Math.max(-1, Math.min(nSnap - 1, at));
    const next = Math.max(-1, Math.min(nSnap - 1, at + cfg.lookahead));
    const h = (ref.x[1] as number) - (ref.x[0] as number);
    const x0 = ref.x[0] as number;
    const idx = (x: number): number => Math.round((x - x0) / h);

    const useRep = cfg.signal !== "err";
    const useErr = cfg.signal !== "rep";
    if (this.rep.length < n) {
      this.rep = new Float64Array(n);
      this.err = new Float64Array(n);
    }
    const rep = this.rep;
    const err = this.err;
    const uNext = (next < 0 ? ref.u0 : ref.u[next]) as Float64Array;
    const uNow = (now < 0 ? ref.u0 : ref.u[now]) as Float64Array;
    const normNext = Math.max(next < 0 ? ref.norm2_0 : (ref.norm2[next] as number), 1e-300);
    const normNow = Math.max(now < 0 ? ref.norm2_0 : (ref.norm2[now] as number), 1e-300);
    for (let i = 0; i < n; i++) {
      const c = cells[i] as CellState;
      const a = idx(c.x0);
      const b = idx(c.x1);
      if (useRep) rep[i] = interpolationError(uNext, a, b) / normNext;
      if (useErr) {
        const ua = nodeU[i] as number;
        const ub = nodeU[i + 1] as number;
        const span = Math.max(1, b - a);
        let s = 0;
        for (let j = a; j <= b; j++) {
          const e = ua + ((ub - ua) * (j - a)) / span - (uNow[j] as number);
          s += e * e;
        }
        err[i] = s / normNow;
      }
    }
    const measure = (i: number): number =>
      cfg.signal === "rep"
        ? (rep[i] as number)
        : cfg.signal === "err"
          ? (err[i] as number)
          : Math.max(rep[i] as number, err[i] as number);

    const coarsenTol = cfg.refineTol / cfg.coarsenRatio;
    for (let i = 0; i < n; i++) {
      const c = cells[i] as CellState;
      if (measure(i) > cfg.refineTol) {
        out[i] = "refine";
        continue;
      }
      if (c.level <= 0) continue;
      // Sibling: dyadic cells of one parent are aligned on 2·dx from the domain start.
      const m = Math.round((c.x0 - (cells[0] as CellState).x0) / c.dx);
      const sib = m % 2 === 0 ? i + 1 : i - 1;
      const s = cells[sib];
      if (!s || Math.abs(s.dx - c.dx) > 1e-12 * Math.max(c.dx, 1e-300)) continue;
      let parent: number;
      if (cfg.signal === "err") {
        parent = (err[i] as number) + (err[sib] as number);
      } else {
        const lo = Math.min(i, sib);
        const hi = Math.max(i, sib);
        const pa = idx((cells[lo] as CellState).x0);
        const pb = idx((cells[hi] as CellState).x1);
        parent = interpolationError(uNext, pa, pb) / normNext;
        if (cfg.signal === "both")
          parent = Math.max(parent, (err[i] as number) + (err[sib] as number));
      }
      if (parent < coarsenTol && measure(sib) <= cfg.refineTol) out[i] = "coarsen";
    }
    return out;
  }
}

/**
 * The heuristic with different split / merge thresholds (η_th, η_low) — a diagnostic baseline: how
 * much of any learned gain is just a better pair of thresholds.
 */
export class ThresholdHeuristicController implements DxController {
  readonly id: string;
  private readonly inner = new HeuristicDxController(["gradient", "jump", "flux"]);

  constructor(
    private readonly split: number,
    private readonly merge: number,
  ) {
    this.id = `heuristic[split=${split},merge=${merge}]`;
  }

  decide(state: MeshState): readonly CellAction[] {
    return this.inner.decide({
      ...state,
      splitThreshold: this.split,
      mergeThreshold: this.merge,
    });
  }
}
