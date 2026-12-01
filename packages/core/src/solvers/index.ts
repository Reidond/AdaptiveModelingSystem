/**
 * Numerical solvers P1–P5 (M2a): `Solver` implementations, the variant orchestrator
 * {@link solveProblem}, and the Δx controller interface.
 */

import type { ModelResult } from "../control.ts";
import type { MethodParams } from "../domain.ts";
import type { SolveContext, Solver } from "../modules.ts";
import type { ProblemId, ProblemSpec, ProblemSpecOf } from "../problems.ts";
import type { DxController } from "./controller.ts";
import { runP1 } from "./p1.ts";
import { runP2 } from "./p2.ts";
import { compareP3, type P3Overrides, runP3 } from "./p3.ts";
import { runP4 } from "./p4.ts";
import { runP5 } from "./p5.ts";
import { SolverInputError } from "./runtime.ts";
import { type RunOverrides, VARIANTS, type Variant } from "./types.ts";

export {
  type CellAction,
  type CellState,
  type DxController,
  HeuristicDxController,
  type IndicatorKind,
  type MeshState,
} from "./controller.ts";
export { SolveAbortedError, SolverInputError } from "./runtime.ts";
export { VARIANTS, type Variant } from "./types.ts";

/** Problems the M2a solvers can execute. */
export const SOLVABLE_PROBLEMS = [
  "P1",
  "P2",
  "P3",
  "P4",
  "P5",
] as const satisfies readonly ProblemId[];

/** Variants each problem understands. */
export const PROBLEM_VARIANTS: Record<(typeof SOLVABLE_PROBLEMS)[number], readonly Variant[]> = {
  P1: ["reference", "uniform", "adaptive"],
  P2: ["reference", "uniform", "coarse", "adaptive"],
  P3: ["reference", "uniform", "coarse", "adaptive"],
  P4: ["reference", "uniform", "coarse", "adaptive"],
  P5: ["reference", "uniform", "adaptive"],
};

export interface SolveOptions {
  /** Which variant to run; default `adaptive` (P5: `adaptiveSampling ? adaptive : uniform`). */
  variant?: Variant;
  /** P3: also run the reference and add L2/max error and speedup scalars (default true). */
  compare?: boolean;
  /** P3: custom Δx controller (e.g. the RL policy). */
  controller?: DxController;
  overrides?: RunOverrides;
}

export interface SolveOutput {
  problem: ProblemId;
  variant: Variant;
  result: ModelResult;
}

export function defaultVariant(spec: ProblemSpec): Variant {
  if (spec.problem === "P5") return spec.params.adaptiveSampling ? "adaptive" : "uniform";
  return "adaptive";
}

/** Runs one problem variant. Throws `SolverInputError` for unsupported combinations. */
export async function solveProblem(
  spec: ProblemSpec,
  options: SolveOptions = {},
  ctx: SolveContext = {},
): Promise<SolveOutput> {
  const variant = options.variant ?? defaultVariant(spec);
  if (!VARIANTS.includes(variant)) throw new SolverInputError(`unknown variant '${variant}'`);
  const overrides = options.overrides ?? {};
  let result: ModelResult;
  switch (spec.problem) {
    case "P1":
      checkVariant("P1", variant);
      result = runP1(spec, variant, ctx, overrides);
      break;
    case "P2":
      checkVariant("P2", variant);
      result = runP2(spec, variant, ctx, overrides);
      break;
    case "P3": {
      checkVariant("P3", variant);
      const o: P3Overrides = options.controller
        ? { ...overrides, controller: options.controller }
        : overrides;
      result = runP3(spec, variant, ctx, o);
      if (variant !== "reference" && options.compare !== false) {
        const reference = runP3(spec, "reference", ctx);
        const c = compareP3(reference, result);
        result.scalars.l2ErrorPercent = c.l2Percent;
        result.scalars.maxErrorPercent = c.maxPercent;
        result.scalars.speedup = c.speedup;
        result.scalars.costRatio = c.costRatio;
        result.scalars.referenceWallTimeMs = reference.wallTimeMs;
        result.meta.comparedTo = "reference";
      }
      break;
    }
    case "P4":
      checkVariant("P4", variant);
      result = runP4(spec, variant, ctx, overrides);
      break;
    case "P5":
      checkVariant("P5", variant);
      result = runP5(spec, variant, ctx, overrides);
      break;
    default:
      throw new SolverInputError(
        `problem ${spec.problem} is not implemented by the M2a solvers (P1–P5)`,
      );
  }
  return { problem: spec.problem, variant, result };
}

function checkVariant(problem: keyof typeof PROBLEM_VARIANTS, variant: Variant): void {
  if (!PROBLEM_VARIANTS[problem].includes(variant)) {
    throw new SolverInputError(
      `variant '${variant}' is not defined for ${problem} (use ${PROBLEM_VARIANTS[problem].join("|")})`,
    );
  }
}

// ───────────────────────────── Solver interface adapters ─────────────────────────────

function overridesOf(params: MethodParams): RunOverrides {
  const o: RunOverrides = {};
  if (params.h !== undefined) o.h = params.h;
  if (params.tau !== undefined) o.tau = params.tau;
  if (params.hMin !== undefined) o.hMin = params.hMin;
  if (params.hMax !== undefined) o.hMax = params.hMax;
  if (params.scheme !== undefined) o.scheme = params.scheme;
  if (params.epsilon !== undefined) o.epsilon = params.epsilon;
  return o;
}

/** Uniform-grid finite differences (FDM). The `uniform` variant of P1–P4; Θ.h / Θ.τ override the grid. */
export const fdmSolver: Solver = {
  method: "FDM",
  problems: ["P1", "P2", "P3", "P4"],
  async solve(spec, params, ctx) {
    const { result } = await solveProblem(
      spec,
      { variant: "uniform", compare: false, overrides: overridesOf(params) },
      ctx,
    );
    return result;
  },
};

/** Adaptive finite differences (AdaptiveFDM): dyadic mesh refinement (P1–P3) / grid selection (P4). */
export const adaptiveFdmSolver: Solver = {
  method: "AdaptiveFDM",
  problems: ["P1", "P2", "P3", "P4"],
  async solve(spec, params, ctx) {
    const { result } = await solveProblem(
      spec,
      { variant: "adaptive", compare: false, overrides: overridesOf(params) },
      ctx,
    );
    return result;
  },
};

/** Transfer-matrix method for P5; the sampling mode follows `params.adaptiveSampling`. */
export const tmmSolver: Solver = {
  method: "TMM",
  problems: ["P5"],
  async solve(spec, params, ctx) {
    const { result } = await solveProblem(spec, { overrides: overridesOf(params) }, ctx);
    return result;
  },
};

export const solvers: readonly Solver[] = [fdmSolver, adaptiveFdmSolver, tmmSolver];

export type { ProblemSpecOf };
