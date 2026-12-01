/**
 * SyntheticSolver — a clearly labelled stand-in for the real solvers (M2a, wired in by M3) so the
 * adaptive loop can be exercised end to end. It is NOT a numerical method: error and time follow
 * closed-form laws that respond plausibly to the method, h, τ and the decomposition:
 *
 *   error_i = A_m · roughness_i · (h_eff,i / L)^p            (⊕ a small τ term)
 *   roughness_i = (0.3 + 1.7·ℓ_i)·(1 + 1.5·ν_i + H_i)         ℓ_i: local complexity indicator
 *   AdaptiveFDM refines internally by ρ_i = 1 + 3·ℓ_i: h_eff = h/ρ, nodes ×ρᵈ, steps ×ρ^stepExp
 *   time_i  = nodes_eff · steps_eff · c_m · (1 + 0.6·ν_i) · jitter   [ms on one edge-cpu unit]
 *
 * The laws are deliberately *not* the ones the heuristic ML predictor uses, so forecast and
 * "measurement" differ and the feedback loop has something to correct. Every result is tagged
 * `meta.synthetic = true`, `simulated = true`.
 */
import type { ModelResult } from "../control.ts";
import type { MethodId, MethodParams } from "../domain.ts";
import type { Solver } from "../modules.ts";
import type { ProblemId, ProblemSpec } from "../problems.ts";
import { buildProblemModel, hReference, type ProblemModel } from "./analyzer.ts";
import { METHOD_PROFILES } from "./methods.ts";
import { clamp, hashString, mulberry32 } from "./prng.ts";
import type { SubtaskSolveContext } from "./solver-registry.ts";

/** Failure injection for error-handling tests (never used unless requested). */
export interface FailurePlan {
  /** Fail the first attempt of the first subtask in these iterations (transient). */
  iterations?: number[];
  /** Always fail these methods (persistent) → the loop must route around them. */
  methods?: MethodId[];
}

const ERROR_CONST: Record<string, number> = { FDM: 12, AdaptiveFDM: 12, FDTD: 10, TMM: 2 };
const ALL_PROBLEMS: readonly ProblemId[] = ["P1", "P2", "P3", "P4", "P5", "P6"];

const modelCache = new WeakMap<ProblemSpec, ProblemModel>();
function modelFor(spec: ProblemSpec): ProblemModel {
  let m = modelCache.get(spec);
  if (!m) {
    m = buildProblemModel(spec);
    modelCache.set(spec, m);
  }
  return m;
}

export class SyntheticSolver implements Solver {
  readonly problems: readonly ProblemId[] = ALL_PROBLEMS;
  readonly synthetic = true;

  constructor(
    readonly method: MethodId,
    private readonly failures: FailurePlan = {},
  ) {}

  async solve(
    spec: ProblemSpec,
    params: MethodParams,
    ctx: SubtaskSolveContext,
  ): Promise<ModelResult> {
    const model = modelFor(spec);
    const d = model.domain.dimension;
    const subtask = ctx.subtask;
    if (this.failures.methods?.includes(this.method)) {
      throw new Error(`synthetic ${this.method} solver failure (injected, persistent)`);
    }
    const firstTask =
      subtask === undefined ||
      subtask.id === "S-0" ||
      subtask.id.startsWith("S-0-") ||
      subtask.id === "S-0@0";
    if (
      this.failures.iterations?.includes(ctx.iteration ?? -1) &&
      (ctx.attempt ?? 0) === 0 &&
      firstTask
    ) {
      throw new Error(
        `synthetic ${this.method} solver failure (injected, iteration ${ctx.iteration})`,
      );
    }
    const bounds = subtask?.subdomain ?? model.domain.bounds;
    const h = params.h ?? subtask?.params.h ?? hReference(model);
    const profile = METHOD_PROFILES[this.method];
    const adaptive = profile.adaptivity > 0;
    const lengths = bounds.map(([lo, hi]) => hi - lo);
    const L = Math.min(...model.domain.bounds.map(([lo, hi]) => hi - lo));
    const p = profile.order;
    const A = ERROR_CONST[this.method] ?? 10;
    const tau = params.tau ?? subtask?.params.tau ?? model.tau(h);
    const T = model.horizon > 0 ? model.horizon : 1;
    // Sample the local indicator over the subdomain (5 points per axis): a coarse subdomain that
    // contains a hot spot is dominated by it, a fine one resolves it.
    const per = 5;
    let err2 = 0;
    let work = 0;
    let ellMean = 0;
    let errTime2 = 0;
    let samples = 0;
    const idx = new Array<number>(d).fill(0);
    const visit = (axis: number): void => {
      if (axis === d) {
        const u = bounds.map(([lo, hi], a2) => {
          const [dlo, dhi] = model.domain.bounds[a2] ?? [0, 1];
          return (lo + (((idx[a2] ?? 0) + 0.5) / per) * (hi - lo) - dlo) / (dhi - dlo);
        });
        const ell = clamp(model.field(u));
        const H = clamp(model.features.H * (0.5 + ell));
        const nu = clamp(model.features.nu * (0.5 + ell));
        const rough = (0.3 + 1.7 * ell) * (1 + 1.5 * nu + H);
        const rho = adaptive ? 1 + 1.2 * ell : 1;
        err2 += (A * rough * (h / rho / L) ** p) ** 2;
        errTime2 += tau === undefined ? 0 : (5 * rough * (tau / T) ** 2) ** 2;
        work += rho ** (d + profile.stepExponent) * (1 + 0.6 * nu);
        ellMean += ell;
        samples++;
        return;
      }
      for (let i = 0; i < per; i++) {
        idx[axis] = i;
        visit(axis + 1);
      }
    };
    visit(0);
    const eSpace = Math.sqrt(err2 / samples);
    const eTime = Math.sqrt(errTime2 / samples);
    const error = Math.max(1e-12, Math.hypot(eSpace, eTime));
    const baseNodes =
      lengths.reduce((n, len) => n * (Math.floor(len / h + 1e-9) + 1), 1) * model.nodeFactor;
    const baseSteps =
      model.timeDependent && tau !== undefined ? Math.max(1, model.horizon / tau) : 1;
    const workFactor = work / samples;
    const nodes = baseNodes * (adaptive ? workFactor ** (d / (d + profile.stepExponent)) : 1);
    const steps =
      baseSteps *
      (adaptive ? workFactor ** (profile.stepExponent / (d + profile.stepExponent)) : 1);
    const rand = mulberry32(
      hashString(`${subtask?.id ?? "whole"}:${ctx.iteration ?? 0}:${this.method}`),
    );
    const jitter = 0.95 + 0.1 * rand();
    const wallTimeMs =
      baseNodes * baseSteps * workFactor * profile.nodeStepMs * jitter +
      0.0005 * Math.sqrt(baseNodes);
    const ell = ellMean / samples;
    const volume = lengths.reduce(
      (v, len, a2) =>
        v * (len / ((model.domain.bounds[a2]?.[1] ?? 1) - (model.domain.bounds[a2]?.[0] ?? 0))),
      1,
    );
    return {
      problem: spec.problem,
      method: this.method,
      scalars: {
        error,
        errorSpace: eSpace,
        errorTime: eTime,
        nodes,
        steps,
        memoryMB: (nodes * profile.bytesPerNode) / 1e6,
        area: volume,
        localComplexity: ell,
      },
      series: [],
      fields: [],
      wallTimeMs,
      simulated: true,
      meta: { synthetic: true, solver: "SyntheticSolver", subtask: subtask?.id ?? null },
    };
  }
}

/** One SyntheticSolver per executable method (they stand in for the M2a solvers). */
export function createSyntheticSolvers(failures: FailurePlan = {}): SyntheticSolver[] {
  return (["FDM", "AdaptiveFDM", "FDTD", "TMM"] as const).map(
    (m) => new SyntheticSolver(m, failures),
  );
}
