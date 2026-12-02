/**
 * The real solvers behind the adaptive loop (M3a): one `Solver` per executable method of P1–P5.
 *
 *  - with `ctx.subtask` they solve only that subdomain (one-way domain decomposition with reference
 *    interface data, `subtask/common.ts`) and report `scalars.error` — the subtask's share of the
 *    global relative L2 error (a fraction) — plus area, nodes, steps, node-steps and memory;
 *  - without it they run the whole problem exactly like `fdmSolver` / `adaptiveFdmSolver` /
 *    `tmmSolver` (all existing scalars unchanged) and additionally fill `scalars.error`, so the loop
 *    can use them directly.
 *
 * Methods: `FDM` and `AdaptiveFDM` serve P1–P4, `FEM` and `AdaptiveFEM` (M2c, `subtask/fem.ts`)
 * serve P1–P4, `FDTD` (the explicit leapfrog) serves P4 — the catalog lists it for the wave problem,
 * so the method selector can pick it — and `TMM` serves P5.
 * P6 (virtual cluster) is not solvable by M2a and is deliberately absent.
 */
import type { ModelResult } from "../control.ts";
import type { MethodId, MethodParams } from "../domain.ts";
import type { SubtaskSolveContext } from "../intelligence/solver-registry.ts";
import type { SolveContext, Solver } from "../modules.ts";
import type { ProblemId, ProblemSpec } from "../problems.ts";
import type { Subtask } from "../strategy.ts";
import { adaptiveFdmSolver, fdmSolver, tmmSolver } from "./index.ts";
import { P3_FINAL_SERIES } from "./p3.ts";
import { analyticAmplitudeP4 } from "./p4.ts";
import { SolverInputError } from "./runtime.ts";
import type { ReferenceKind } from "./subtask/common.ts";
import { solveSubtask } from "./subtask/index.ts";
import { relativeErrorsP1 } from "./subtask/p1.ts";
import { relativeErrorP2 } from "./subtask/p2.ts";
import { referenceP3, relativeErrorP3 } from "./subtask/p3.ts";
import { boxRmsError, referenceRmsP4 } from "./subtask/p4.ts";
import { referenceP5, spectrumMeanSquare } from "./subtask/p5.ts";

export type { ReferenceKind, SubtaskRequest } from "./subtask/index.ts";
export { solveSubtask } from "./subtask/index.ts";

const REFERENCE_OF: Record<"P1" | "P2" | "P3" | "P4" | "P5", ReferenceKind> = {
  P1: "analytic",
  P2: "spectral",
  P3: "fine-grid",
  P4: "analytic",
  P5: "dense-scan",
};

/** Relative L2 error (fraction) of a whole-problem result against the problem's reference. */
function wholeProblemError(spec: ProblemSpec, result: ModelResult, ctx: SolveContext): number {
  switch (spec.problem) {
    case "P1": {
      // Same definition as the subtasks: midpoint quadrature over the whole domain.
      const prefix = "numeric (t=";
      const snapshots = result.series
        .filter((s) => s.name.startsWith(prefix))
        .map((s) => ({
          t: Number(s.name.slice(prefix.length, -1)),
          x: Float64Array.from(s.x),
          u: Float64Array.from(s.y),
        }));
      const [a, b] = spec.params.domain;
      return relativeErrorsP1(spec.params, a, b, snapshots).error;
    }
    case "P2": {
      const numeric = result.series.find((s) => s.name.startsWith("numeric (t="));
      if (!numeric) throw new Error("P2 result without the numeric profile");
      const [a, b] = spec.params.domain;
      return relativeErrorP2(
        spec.params,
        a,
        b,
        Float64Array.from(numeric.x),
        Float64Array.from(numeric.y),
      ).error;
    }
    case "P3": {
      const ref = referenceP3(spec, ctx);
      const cur = result.series.find((s) => s.name === P3_FINAL_SERIES);
      if (!cur) throw new Error("P3 result without the final profile u(x,T)");
      return relativeErrorP3(
        ref,
        spec.params.length,
        0,
        spec.params.length,
        Float64Array.from(cur.x),
        Float64Array.from(cur.y),
      ).error;
    }
    case "P4": {
      const p = spec.params;
      const field = result.fields.find((f) => f.name === "u(x,y,T)");
      const [sx, sy] = field?.shape ?? [];
      if (!field?.data || sx === undefined || sy === undefined) return 0;
      const nx = sx - 1;
      const ny = sy - 1;
      const aLast = analyticAmplitudeP4(p, Math.max(...p.times));
      const rms = boxRmsError(
        p,
        { x0: 0, x1: p.Lx, y0: 0, y1: p.Ly },
        { nx, ny, hx: p.Lx / nx, hy: p.Ly / ny, field: Float64Array.from(field.data) },
        aLast,
      );
      return rms / referenceRmsP4(aLast);
    }
    case "P5": {
      const t = result.series.find((s) => s.name === "T(λ)");
      const r = result.series.find((s) => s.name === "R(λ)");
      if (!t || !r) throw new Error("P5 result without the T(λ) / R(λ) spectra");
      const ref = referenceP5(spec.params);
      const { meanSquare } = spectrumMeanSquare(
        ref.scan,
        { lambda: t.x, T: t.y, R: r.y },
        0,
        ref.scan.lambda.length - 1,
      );
      return Math.sqrt(meanSquare / ref.meanSquare);
    }
    default:
      throw new SolverInputError(`problem ${spec.problem} has no real solver (P1–P5 only)`);
  }
}

/** A real numerical solver of one method (see the module comment). */
export class RealSolver implements Solver {
  constructor(
    readonly method: MethodId,
    readonly problems: readonly ProblemId[],
  ) {}

  async solve(
    spec: ProblemSpec,
    params: MethodParams,
    ctx: SubtaskSolveContext,
  ): Promise<ModelResult> {
    if (!this.problems.includes(spec.problem)) {
      throw new SolverInputError(`${this.method} has no real solver for ${spec.problem}`);
    }
    if (ctx.subtask) {
      return finiteErrorOrThrow(
        solveSubtask(spec, { method: this.method, params, subtask: ctx.subtask, ctx }),
        spec,
      );
    }
    if (this.method === "FEM" || this.method === "AdaptiveFEM") {
      // The finite-element solvers have no separate whole-problem variants: the whole problem is
      // one subtask covering Ω (the same numerics, error definition and scalars).
      const whole: Subtask = {
        id: "whole",
        method: this.method,
        params,
        cost: 0,
        parallelizable: true,
      };
      const result = solveSubtask(spec, { method: this.method, params, subtask: whole, ctx });
      return finiteErrorOrThrow({ ...result, meta: { ...result.meta, subtask: null } }, spec);
    }
    const delegate =
      this.method === "AdaptiveFDM"
        ? adaptiveFdmSolver
        : this.method === "TMM"
          ? tmmSolver
          : fdmSolver;
    const result = await delegate.solve(spec, params, ctx);
    const reference = REFERENCE_OF[spec.problem as keyof typeof REFERENCE_OF];
    return finiteErrorOrThrow(
      {
        ...result,
        method: this.method,
        scalars: { ...result.scalars, error: wholeProblemError(spec, result, ctx) },
        meta: { ...result.meta, subtask: null, solver: "real", reference },
      },
      spec,
    );
  }
}

/**
 * The error of a result must be a finite number. NaN/∞ means the numerics broke down (overflow or
 * NaN from extreme coefficients, an under-resolved or degenerate reference) — reporting it as a
 * result (or as error 0) would let the loop converge on garbage, so it is a solver error and takes
 * the loop's normal error handling (retry, block the method, decide again).
 */
function finiteErrorOrThrow(result: ModelResult, spec: ProblemSpec): ModelResult {
  const error = result.scalars.error;
  if (typeof error !== "number" || !Number.isFinite(error)) {
    throw new SolverInputError(
      `${spec.problem}: the solution or its reference is not finite (error = ${String(error)}) — check the coefficients of the problem`,
    );
  }
  return result;
}

/** FDM, AdaptiveFDM, FEM, AdaptiveFEM, FDTD and TMM with real numerics (P6 has none). */
export function createRealSolvers(): Solver[] {
  return [
    new RealSolver("FDM", ["P1", "P2", "P3", "P4"]),
    new RealSolver("AdaptiveFDM", ["P1", "P2", "P3", "P4"]),
    new RealSolver("FEM", ["P1", "P2", "P3", "P4"]),
    new RealSolver("AdaptiveFEM", ["P1", "P2", "P3", "P4"]),
    new RealSolver("FDTD", ["P4"]),
    new RealSolver("TMM", ["P5"]),
  ];
}
