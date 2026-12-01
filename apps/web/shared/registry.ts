/**
 * Solver registry of a run — shared by the Worker (edge execution) and the browser Web Worker
 * pool, so both execute exactly the same numerical code. The registry itself lives in
 * `@ams/core` (`createRegistry`): real M2a solvers by default, the labelled synthetic demo on request.
 */
import {
  createRegistry as createCoreRegistry,
  type FailurePlan,
  type SolverRegistry,
} from "@ams/core";
import type { SolverMode } from "./api.ts";

export function createRegistry(mode: SolverMode, failures: FailurePlan = {}): SolverRegistry {
  return createCoreRegistry(mode === "demo" ? { mode, failures } : { mode });
}
