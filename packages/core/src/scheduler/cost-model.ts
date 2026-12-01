/**
 * Cost models for the Scheduler. `dynamic` mode only knows a cheap nominal size proxy;
 * `dynamic-ml` asks a `CostModel` (SPEC §5.3) — the hook M3b replaces by a trained regressor.
 */
import type { Subtask } from "../strategy.ts";

export interface CostModel {
  readonly name: string;
  /** Predicted runtime of a subtask on one unit of speed 1 (same unit as `Subtask.cost`). */
  estimate(subtask: Subtask): number;
}

/** Nominal size proxy (memory footprint): ignores nonlinearity, contrast and refinement effects. */
export class NominalCostModel implements CostModel {
  readonly name = "nominal-size";
  estimate(subtask: Subtask): number {
    return subtask.memoryMB !== undefined && subtask.memoryMB > 0 ? subtask.memoryMB : subtask.cost;
  }
}

/**
 * Heuristic stand-in for the ML cost predictor: the decomposition's complexity-based estimate
 * stored in `Subtask.cost` (it already folds in the complexity-matrix factors).
 */
export class HeuristicCostModel implements CostModel {
  readonly name = "heuristic-complexity";
  estimate(subtask: Subtask): number {
    return subtask.cost;
  }
}
