/**
 * The ONE place that builds the solver registry of the adaptive loop.
 *
 *  - `real` (default): the M2a numerical solvers behind the per-subtask interface
 *    (`solvers/real.ts`) — real numerics, measured wall times, `simulated: false`;
 *  - `demo`: the closed-form `SyntheticSolver`s (every method on every problem including P6, with
 *    optional failure injection) — a clearly labelled stand-in for demos and loop-logic tests.
 */
import { createRealSolvers } from "../solvers/real.ts";
import { SolverRegistry } from "./solver-registry.ts";
import { createSyntheticSolvers, type FailurePlan } from "./synthetic-solver.ts";

export type SolverMode = "real" | "demo";

export interface RegistryOptions {
  /** Default `real`. */
  mode?: SolverMode;
  /** Failure injection (`demo` only; the real solvers do not fail on purpose). */
  failures?: FailurePlan;
}

/** Registry of the real solvers (FDM, AdaptiveFDM, FDTD, TMM); P6 has no executable method. */
export function createRealRegistry(): SolverRegistry {
  const registry = new SolverRegistry();
  for (const solver of createRealSolvers()) registry.register(solver);
  return registry;
}

/** Registry of the synthetic demo solvers. */
export function createDemoRegistry(failures: FailurePlan = {}): SolverRegistry {
  const registry = new SolverRegistry();
  for (const solver of createSyntheticSolvers(failures)) registry.register(solver);
  return registry;
}

/** `createRegistry()` → real solvers; `createRegistry({ mode: "demo" })` → the synthetic ones. */
export function createRegistry(options: RegistryOptions = {}): SolverRegistry {
  const mode = options.mode ?? "real";
  if (mode === "demo") return createDemoRegistry(options.failures);
  if (options.failures) throw new Error("failure injection is only available in demo mode");
  return createRealRegistry();
}
