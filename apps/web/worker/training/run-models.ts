/**
 * Learned models of one run (M3b ↔ M3a): the Decision Engine's `MLPredictor`, the scheduler's
 * `dynamic-ml` cost model and — only when a policy version is *explicitly* active in the registry
 * and the run is a real-solver P3 run on the edge — the PPO Δx controller of the P3 adaptive
 * subtasks. The heuristic stays the default controller (the policy does not beat it, docs/ML.md).
 *
 * The chosen versions are returned as `refs` so the coordinator can persist them: a resumed run
 * loads exactly the same versions. `labels` (`kind@version` | `heuristic`) are recorded on every
 * iteration row and on the KB record. Never throws: any failure degrades to the heuristics.
 */
import type { CostModel, MLPredictor } from "@ams/core";
import { type ModelRefs, loadModels } from "./active-models.ts";

export interface RunModels {
  ml?: MLPredictor;
  costModel?: CostModel;
  /** Policy JSON to hand to the edge subtasks; absent → heuristic Δx controller. */
  policyJson?: unknown;
  refs?: ModelRefs;
  labels: Record<string, string>;
}

export async function runModels(
  env: Env,
  opts: { problem: string; execution: string; solver: string; refs?: ModelRefs },
): Promise<RunModels> {
  try {
    const m = await loadModels(env, opts.refs);
    const label = (active: boolean, info: { kind: string; version: string }): string =>
      active ? `${info.kind}@${info.version}` : "heuristic";
    const usePolicy =
      opts.problem === "P3" &&
      opts.execution === "edge" &&
      opts.solver === "real" &&
      m.info.policy.source === "r2" &&
      m.policy.active;
    return {
      ml: m.predictor,
      costModel: m.costModel,
      ...(usePolicy ? { policyJson: m.policyJson } : {}),
      refs: { predictor: m.info.predictor.id, policy: m.info.policy.id, cost: m.info.cost.id },
      labels: {
        predictor: label(m.predictor.active, m.info.predictor),
        costModel: label(m.costModel.active, m.info.cost),
        controller: usePolicy ? label(true, m.info.policy) : "heuristic",
      },
    };
  } catch {
    return { labels: { predictor: "heuristic", costModel: "heuristic", controller: "heuristic" } };
  }
}
