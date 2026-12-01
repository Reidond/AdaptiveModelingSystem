/**
 * Δx controller interface — the seam where the RL Controller plugs into the solvers.
 *
 * During time integration of the 1D diffusion problems (P1–P3) the solver periodically exposes the
 * state of the mesh to a {@link DxController}, which answers with one {@link CellAction} per cell:
 * `refine` (split the cell in two halves), `keep`, or `coarsen` (merge with its sibling, which only
 * happens when the sibling also asks for it). The solver then enforces the hard constraints
 * (Δx_min / Δx_max, 2:1 grading, sibling alignment), so a policy can never break the mesh.
 *
 * The heuristic controller below (gradient / gradient-jump / flux-jump indicator with the
 * thesis' split/merge thresholds η_th, η_low) is the deterministic fallback of SPEC §5.4; the PPO
 * policy of M3b implements the same interface from `CellState` features and the global `MeshState`.
 */

export type CellAction = "refine" | "keep" | "coarsen";

/** Local state of one mesh cell `[x0, x1]` (the interval between two neighbouring nodes). */
export interface CellState {
  /** Cell index, 0-based from the left boundary. */
  index: number;
  x0: number;
  x1: number;
  /** Cell size Δx = x1 − x0. */
  dx: number;
  /** Refinement level (0 = base cell of size Δx_max; cell size = Δx_base / 2^level). */
  level: number;
  /** Mean of the end-node values. */
  u: number;
  /** Cell gradient (u₁ − u₀)/Δx. */
  gradient: number;
  /** Cell flux q = k·gradient (k = effective conductivity of the cell). */
  flux: number;
  /** Effective (harmonic-mean) conductivity of the cell. */
  k: number;
  /** |Δgradient| across the cell's left / right end node (0 at the domain boundary). */
  gradientJumpLeft: number;
  gradientJumpRight: number;
  /** |Δflux| across the cell's left / right end node (0 at the domain boundary). */
  fluxJumpLeft: number;
  fluxJumpRight: number;
  /** Local material contrast max(k/k_nb, k_nb/k) ≥ 1 over the neighbouring cells. */
  kContrast: number;
  /** Neighbour cell sizes (null at the boundary). */
  dxLeft: number | null;
  dxRight: number | null;
  /** Normalised gradient indicator |g_i| / max|g|. */
  gradientIndicator: number;
  /** Normalised gradient-jump indicator (relative gradient change at the end nodes). */
  jumpIndicator: number;
  /** Normalised flux-jump indicator (relative flux change at the end nodes). */
  fluxIndicator: number;
  /** Default heuristic indicator η_i used by {@link HeuristicDxController}. */
  indicator: number;
}

/** Global state handed to the controller together with the per-cell states. */
export interface MeshState {
  /** Current time and horizon. */
  t: number;
  T: number;
  /** Time step counter. */
  step: number;
  /** Mesh bounds Δx_min / Δx_max and the thresholds the heuristic uses. */
  dxMin: number;
  dxMax: number;
  splitThreshold: number;
  mergeThreshold: number;
  /** Number of nodes and cumulative cost so far (Σ nodes over time steps — "node-steps"). */
  nodes: number;
  nodeSteps: number;
  /** Global normalisation scales: max|u|, max|gradient|, max|flux|. */
  uMax: number;
  gradientMax: number;
  fluxMax: number;
  cells: readonly CellState[];
  /**
   * Node coordinates and node values of the mesh at decision time (live engine arrays, valid only
   * during `decide`; optional so that hand-built states stay valid). The RL environment (M3b) uses
   * them to measure the error of the solution against a reference between re-meshes.
   */
  nodeX?: Float64Array;
  nodeU?: Float64Array;
}

export interface DxController {
  /** Stable identifier (`"heuristic"`, `"ppo-v1"`, …) reported in result metadata. */
  readonly id: string;
  /** One action per cell of `state.cells`, in order. */
  decide(state: MeshState): readonly CellAction[];
}

/**
 * Which indicator components the heuristic combines (documented in `docs/DEVIATIONS.md`):
 * - `gradient`  — γ_i = |g_i| / max|g|;
 * - `jump`      — κ_i = max(|g_i − g_{i−1}|, |g_{i+1} − g_i|) / max|g|  (local curvature);
 * - `flux`      — φ_i = max(|q_i − q_{i−1}|, |q_{i+1} − q_i|) / max|q|  (flux jump).
 */
export type IndicatorKind = "gradient" | "jump" | "flux";

/** η_i = max of the selected normalised indicators; split if η_i > η_th, coarsen if η_i < η_low. */
export class HeuristicDxController implements DxController {
  readonly id = "heuristic";

  constructor(private readonly kinds: readonly IndicatorKind[] = ["gradient", "jump"]) {}

  decide(state: MeshState): CellAction[] {
    const { cells, splitThreshold, mergeThreshold } = state;
    const out: CellAction[] = new Array(cells.length);
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i] as CellState;
      let eta = 0;
      for (const kind of this.kinds) {
        const v =
          kind === "gradient"
            ? c.gradientIndicator
            : kind === "jump"
              ? c.jumpIndicator
              : c.fluxIndicator;
        if (v > eta) eta = v;
      }
      out[i] = eta > splitThreshold ? "refine" : eta < mergeThreshold ? "coarsen" : "keep";
    }
    return out;
  }
}
