import {
  createSyntheticSolvers,
  type FailurePlan,
  solvers as realSolvers,
  SolverRegistry,
} from "@ams/core";
import type { SolverMode } from "../../shared/api.ts";

/** Solver registry of a run: real M2a solvers by default, the labelled synthetic demo on request. */
export function createRegistry(mode: SolverMode, failures: FailurePlan = {}): SolverRegistry {
  const registry = new SolverRegistry();
  if (mode === "demo") {
    for (const s of createSyntheticSolvers(failures)) registry.register(s);
  } else {
    for (const s of realSolvers) registry.register(s);
  }
  return registry;
}
