/**
 * Per-subtask numerical solvers (M3a): `solveSubtask(spec, request)` solves ONE subdomain of P1–P5
 * with real numerics (see `common.ts` for the decomposition scheme and the error normalisation).
 */
import type { ModelResult } from "../../control.ts";
import type { ProblemSpec } from "../../problems.ts";
import { SolverInputError } from "../runtime.ts";
import type { SubtaskRequest } from "./common.ts";
import { solveFemSubtask } from "./fem.ts";
import { solveP1Subtask } from "./p1.ts";
import { solveP2Subtask } from "./p2.ts";
import { solveP3Subtask } from "./p3.ts";
import { solveP4Subtask } from "./p4.ts";
import { solveP5Subtask } from "./p5.ts";

export type { ReferenceKind, SubtaskRequest } from "./common.ts";

/** Solves the subdomain `request.subtask` of `spec` with `request.method` (synchronous, deterministic). */
export function solveSubtask(spec: ProblemSpec, request: SubtaskRequest): ModelResult {
  // FEM / AdaptiveFEM (M2c): finite elements behind the same contract and error definitions.
  if (request.method === "FEM" || request.method === "AdaptiveFEM") {
    return solveFemSubtask(spec, request);
  }
  switch (spec.problem) {
    case "P1":
      return solveP1Subtask(spec, request);
    case "P2":
      return solveP2Subtask(spec, request);
    case "P3":
      return solveP3Subtask(spec, request);
    case "P4":
      return solveP4Subtask(spec, request);
    case "P5":
      return solveP5Subtask(spec, request);
    default:
      throw new SolverInputError(
        `problem ${spec.problem} has no real subtask solver (P1–P5 only; P6 is the virtual cluster)`,
      );
  }
}
