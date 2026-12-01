/**
 * Solver registry of a run — shared by the Worker (edge execution) and the browser Web Worker
 * pool, so both execute exactly the same numerical code.
 */
import {
  createSyntheticSolvers,
  type FailurePlan,
  solvers as realSolvers,
  SolverRegistry,
} from "@ams/core";
import type { SolverMode } from "./api.ts";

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
