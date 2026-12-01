/**
 * Solver registry used by the adaptive loop. Real solvers (M2a) and the `SyntheticSolver` (this
 * milestone) register through the same `Solver` interface; the Decision Engine only chooses among
 * methods that have a registered solver for the problem (SPEC §3.3 "executable-only").
 */
import type { MethodId } from "../domain.ts";
import type { SolveContext, Solver } from "../modules.ts";
import type { ProblemId } from "../problems.ts";
import type { Subtask } from "../strategy.ts";

/** Solve context for one subtask run; plain solvers ignore the extras. */
export interface SubtaskSolveContext extends SolveContext {
  /** The subtask (subdomain, h, τ) being executed; absent → the whole problem is one subtask. */
  subtask?: Subtask;
  /** Adaptation iteration (0-based) and retry attempt (0-based). */
  iteration?: number;
  attempt?: number;
}

export class SolverRegistry {
  private readonly solvers: Solver[] = [];

  register(solver: Solver): this {
    this.solvers.push(solver);
    return this;
  }

  get(method: MethodId, problem: ProblemId): Solver | undefined {
    return this.solvers.find((s) => s.method === method && s.problems.includes(problem));
  }

  has(method: MethodId, problem: ProblemId): boolean {
    return this.get(method, problem) !== undefined;
  }

  list(): readonly Solver[] {
    return this.solvers;
  }

  /** Predicate for `MethodContext.isExecutable` / ConstraintChecker. */
  executable(): (method: MethodId, problem: ProblemId) => boolean {
    return (m, p) => this.has(m, p);
  }
}
