/**
 * PPO policy features and the inference controller (SPEC §5.2, thesis 3.6–3.11, 4.3).
 *
 * The RL task: during time integration of P3, choose per mesh cell one of `refine | keep |
 * coarsen`. State of a cell (all scale-free so the policy is independent of the profile):
 * local gradient / curvature (gradient jump) / flux-jump indicators, the cell's refinement level
 * (current Δx), the local k(x) contrast, neighbour step ratios and neighbour indicators, the local
 * amplitude, and *global* context — time fraction, cost so far, current mesh size and an
 * a-posteriori error estimate. One shared network scores every cell (parameter sharing).
 */
import type { ControlState } from "../control.ts";
import { ThresholdRLController } from "../intelligence/rl.ts";
import type { RLController } from "../modules.ts";
import {
  type CellAction,
  type CellState,
  type DxController,
  HeuristicDxController,
  type MeshState,
} from "../solvers/controller.ts";
import type { Strategy } from "../strategy.ts";
import type { Mlp, MlpWorkspace } from "./mlp.ts";
import { type MlModelFile, parseModelFile, unpackNetwork } from "./model.ts";
import { Rng } from "./rng.ts";

export const POLICY_ACTIONS: readonly CellAction[] = ["refine", "keep", "coarsen"];
export const POLICY_FEATURE_NAMES = [
  "lgGradient",
  "lgJump",
  "lgFlux",
  "lgMaxIndicator",
  "levelFraction",
  "kContrast",
  "dxLeftRatio",
  "dxRightRatio",
  "lgLeftIndicator",
  "lgRightIndicator",
  "amplitude",
  "timeFraction",
  "costSoFar",
  "meshSize",
  "errorEstimate",
  "fractionAtMaxLevel",
] as const;
export const POLICY_FEATURES = POLICY_FEATURE_NAMES.length;
export const POLICY_FEATURE_VERSION = 1;

/** Indicator on a log scale: thresholds η_low = 0.01 and η_th = 0.05 map to 0.5 and ≈0.67. */
const lg = (x: number): number => Math.min(1.1, Math.max(0, (Math.log10(x + 1e-4) + 4) / 4));
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** Per-cell max of the three normalised indicators the heuristic combines. */
function maxIndicator(c: CellState): number {
  return Math.max(c.gradientIndicator, c.jumpIndicator, c.fluxIndicator);
}

/**
 * Feature matrix (n × POLICY_FEATURES, row-major) of all cells of a mesh state. `out` is reused
 * when large enough. Returns the (possibly new) buffer.
 */
export function policyFeatures(state: MeshState, out?: Float64Array): Float64Array {
  const cells = state.cells;
  const n = cells.length;
  const F = POLICY_FEATURES;
  const buf = out && out.length >= n * F ? out : new Float64Array(n * F);
  const maxLevel = Math.max(1, Math.round(Math.log2(state.dxMax / state.dxMin)));
  const length = n > 0 ? (cells[n - 1] as CellState).x1 - (cells[0] as CellState).x0 : 1;
  const n0 = Math.max(1, length / state.dxMax);
  const meanNodes = state.step > 0 ? state.nodeSteps / state.step : state.nodes;
  const costSoFar = clamp(Math.log2(Math.max(1, meanNodes / n0)) / maxLevel, 0, 1.5);
  const meshSize = clamp(Math.log2(Math.max(1, state.nodes / n0)) / maxLevel, 0, 1.5);
  const timeFraction = state.T > 0 ? state.t / state.T : 0;
  let atMax = 0;
  let est = 0;
  const ind = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const c = cells[i] as CellState;
    ind[i] = maxIndicator(c);
    if (c.level >= maxLevel) atMax++;
    est += c.jumpIndicator * (c.dx / state.dxMax);
  }
  // A-posteriori error estimate: length-weighted mean of (curvature indicator × relative cell size).
  const errEstimate = clamp((Math.log10(est / Math.max(1, n) + 1e-5) + 5) / 5, 0, 1.5);
  const fracMax = n > 0 ? atMax / n : 0;
  const uMax = Math.max(state.uMax, 1e-300);
  for (let i = 0; i < n; i++) {
    const c = cells[i] as CellState;
    const o = i * F;
    buf[o] = lg(c.gradientIndicator);
    buf[o + 1] = lg(c.jumpIndicator);
    buf[o + 2] = lg(c.fluxIndicator);
    buf[o + 3] = lg(ind[i] as number);
    buf[o + 4] = c.level / maxLevel;
    buf[o + 5] = clamp(Math.log10(c.kContrast) / 1.5, 0, 2);
    buf[o + 6] = c.dxLeft === null ? 0 : clamp(Math.log2(c.dxLeft / c.dx) / 2, -1, 1);
    buf[o + 7] = c.dxRight === null ? 0 : clamp(Math.log2(c.dxRight / c.dx) / 2, -1, 1);
    buf[o + 8] = i > 0 ? lg(ind[i - 1] as number) : 0;
    buf[o + 9] = i < n - 1 ? lg(ind[i + 1] as number) : 0;
    buf[o + 10] = clamp(Math.abs(c.u) / uMax, 0, 1);
    buf[o + 11] = timeFraction;
    buf[o + 12] = costSoFar;
    buf[o + 13] = meshSize;
    buf[o + 14] = errEstimate;
    buf[o + 15] = fracMax;
  }
  return buf;
}

/** Numerically stable softmax of one row of logits (in place → probabilities). */
export function softmax3(logits: Float64Array, off: number, out: Float64Array): void {
  const a = logits[off] as number;
  const b = logits[off + 1] as number;
  const c = logits[off + 2] as number;
  const m = Math.max(a, b, c);
  const ea = Math.exp(a - m);
  const eb = Math.exp(b - m);
  const ec = Math.exp(c - m);
  const s = ea + eb + ec;
  out[0] = ea / s;
  out[1] = eb / s;
  out[2] = ec / s;
}

/**
 * Inference controller: greedy (default) or sampled actions from the actor network. Missing or
 * invalid policy → the heuristic controller with a recorded warning (SPEC §5.4).
 */
export class PPOPolicyController implements DxController, RLController {
  readonly id: string;
  readonly warning: string | undefined;
  private readonly actor: Mlp | null;
  private readonly fallbackDx = new HeuristicDxController(["gradient", "jump", "flux"]);
  private readonly fallbackRl = new ThresholdRLController();
  private readonly rng: Rng | null;
  /**
   * Residual mode (M3e): the heuristic acts, and the policy overrides it on a cell only when it is
   * confident — its top action differs from the heuristic's and beats the heuristic's action by at
   * least this probability margin. `0`/`undefined` = the plain policy.
   */
  readonly residualMargin: number;
  private buf: Float64Array = new Float64Array(0);
  private logits: Float64Array = new Float64Array(0);
  private ws: MlpWorkspace | null = null;
  /** Mesh geometry the policy was trained on (`coarseNodes` base cells, `levels` refinements). */
  private readonly trainedOn: { coarseNodes: number; levels: number } | null;
  /** Decisions delegated to the heuristic because the mesh geometry is outside the trained range. */
  outOfRangeCalls = 0;

  constructor(
    model: MlModelFile | null,
    opts: {
      stochastic?: boolean;
      seed?: number;
      warning?: string;
      /** Overrides `preprocessing.extra.residualMargin` of the model file. */
      residualMargin?: number;
    } = {},
  ) {
    let actor: Mlp | null = null;
    let warning = opts.warning;
    if (model) {
      try {
        const net = model.networks.actor;
        if (!net) throw new Error("no actor network");
        if (net.sizes[0] !== POLICY_FEATURES || net.sizes[net.sizes.length - 1] !== 3) {
          throw new Error(`unexpected actor layout ${JSON.stringify(net.sizes)}`);
        }
        actor = unpackNetwork(net);
      } catch (e) {
        warning = `invalid policy: ${(e as Error).message}; using heuristic fallback`;
      }
    }
    this.actor = actor;
    const env = model?.preprocessing.extra.env as
      | { coarseNodes?: number; levels?: number }
      | undefined;
    this.trainedOn =
      env && typeof env.coarseNodes === "number" && typeof env.levels === "number"
        ? { coarseNodes: env.coarseNodes, levels: env.levels }
        : null;
    this.warning = warning;
    this.id = actor && model ? `ppo:${model.name}` : "heuristic(fallback)";
    this.rng = opts.stochastic ? new Rng(opts.seed ?? 1) : null;
    const fromFile = model?.preprocessing.extra.residualMargin;
    const margin = opts.residualMargin ?? (typeof fromFile === "number" ? fromFile : 0);
    this.residualMargin = Number.isFinite(margin) && margin > 0 ? margin : 0;
  }

  /** Loads from untrusted JSON; never throws. */
  static fromJson(
    input: unknown,
    opts: { stochastic?: boolean; seed?: number; residualMargin?: number } = {},
  ): PPOPolicyController {
    const parsed = parseModelFile(input, "rl-policy");
    if (!parsed.ok) {
      return new PPOPolicyController(null, {
        ...opts,
        warning: `${parsed.error}; using heuristic fallback`,
      });
    }
    return new PPOPolicyController(parsed.model, opts);
  }

  get active(): boolean {
    return this.actor !== null;
  }

  decide(state: MeshState): readonly CellAction[] {
    const actor = this.actor;
    if (!actor) return this.fallbackDx.decide(state);
    const n = state.cells.length;
    if (this.outOfRange(state)) {
      this.outOfRangeCalls++;
      return this.fallbackDx.decide(state);
    }
    this.buf = policyFeatures(state, this.buf);
    if (this.logits.length < n * 3) this.logits = new Float64Array(n * 3);
    const cap = 2 ** Math.ceil(Math.log2(Math.max(8, n)));
    if (!this.ws || this.ws.batch < cap) this.ws = actor.createWorkspace(cap);
    const out = actor.forwardWs(this.ws, this.buf, n);
    const actions: CellAction[] = new Array(n);
    const p = new Float64Array(3);
    if (this.residualMargin > 0 && !this.rng) {
      const base = this.fallbackDx.decide(state);
      for (let i = 0; i < n; i++) {
        softmax3(out, i * 3, p);
        let top = 0;
        for (let k = 1; k < 3; k++) if ((p[k] as number) > (p[top] as number)) top = k;
        const h = POLICY_ACTIONS.indexOf(base[i] as CellAction);
        actions[i] =
          top !== h && (p[top] as number) - (p[h] as number) >= this.residualMargin
            ? (POLICY_ACTIONS[top] as CellAction)
            : (base[i] as CellAction);
      }
      return actions;
    }
    for (let i = 0; i < n; i++) {
      let k = 0;
      if (this.rng) {
        softmax3(out, i * 3, p);
        const u = this.rng.next();
        k = u < (p[0] as number) ? 0 : u < (p[0] as number) + (p[1] as number) ? 1 : 2;
      } else {
        const a = out[i * 3] as number;
        const b = out[i * 3 + 1] as number;
        const c = out[i * 3 + 2] as number;
        k = a >= b && a >= c ? 0 : b >= c ? 1 : 2;
      }
      actions[i] = POLICY_ACTIONS[k] as CellAction;
    }
    return actions;
  }

  /**
   * The policy only knows the mesh geometry it was trained on (256 base cells, 3 levels in the
   * shipped models): on a very different base mesh (e.g. a coarse sub-domain base, measured error
   * 0.78 vs 0.027 for the heuristic) it under-refines, so those states go to the heuristic.
   */
  private outOfRange(state: MeshState): boolean {
    const t = this.trainedOn;
    if (!t || state.cells.length === 0) return false;
    const first = state.cells[0] as CellState;
    const last = state.cells[state.cells.length - 1] as CellState;
    const baseCells = (last.x1 - first.x0) / state.dxMax;
    const levels = Math.round(Math.log2(state.dxMax / state.dxMin));
    return baseCells < t.coarseNodes / 2 || baseCells > t.coarseNodes * 2 || levels !== t.levels;
  }

  /**
   * Decision-Engine-level proposal (the thesis' `RLController.select_strategy`): when the error
   * criterion fails for an adaptive strategy, allow the policy one more refinement level
   * (Δx_min / 2). Otherwise the threshold fallback applies. The Decision Engine still runs χ.
   */
  selectStrategy(state: ControlState): Strategy | null {
    const s = state.strategy;
    const e = state.efficiency;
    if (
      this.actor &&
      s &&
      e &&
      !e.admissible &&
      !e.criteria.error &&
      s.method === "AdaptiveFDM" &&
      s.params.hMin !== undefined
    ) {
      return { ...s, params: { ...s.params, hMin: s.params.hMin / 2 }, source: "rl" };
    }
    return this.fallbackRl.selectStrategy(state);
  }
}
