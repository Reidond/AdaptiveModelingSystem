/**
 * Scheduler cost model (SPEC §5.3, "dynamic + ML"): a small MLP regressor of the correction ratio
 * `runtime / heuristic-estimate` of a subtask, used as `estimate(subtask) = subtask.cost · ratio`
 * by the `dynamic-ml` scheduler mode. Missing or invalid model → the heuristic complexity-based
 * cost model with a warning (never a crash).
 */
import { type CostModel, HeuristicCostModel } from "../scheduler/cost-model.ts";
import type { Subtask } from "../strategy.ts";
import { COST_INPUT_NAMES, costInputs } from "./datasets.ts";
import type { Mlp } from "./mlp.ts";
import { type MlModelFile, parseModelFile, unpackNetwork } from "./model.ts";

/** The learned log₁₀ ratio is clamped to ±this value (a factor 100): guards extrapolation. */
const MAX_LOG_RATIO = 2;

export class MLCostModel implements CostModel {
  readonly name: string;
  readonly warning: string | undefined;
  private readonly net: Mlp | null;
  private readonly fallback = new HeuristicCostModel();
  private readonly scratch: Float64Array[];
  private readonly out = new Float64Array(1);

  constructor(
    private readonly model: MlModelFile | null,
    warning?: string,
  ) {
    let net: Mlp | null = null;
    let w = warning;
    if (model) {
      try {
        const spec = model.networks.main;
        const inputs = model.preprocessing.inputs;
        if (
          !spec ||
          !inputs ||
          spec.sizes[0] !== COST_INPUT_NAMES.length ||
          !model.preprocessing.outputs
        ) {
          throw new Error("unexpected cost-model layout");
        }
        net = unpackNetwork(spec);
      } catch (e) {
        w = `invalid cost model: ${(e as Error).message}; using heuristic fallback`;
      }
    }
    this.net = net;
    this.warning = w;
    this.name = net && model ? `ml-cost:${model.name}` : this.fallback.name;
    this.scratch = net ? net.scratch() : [];
  }

  /** Loads from untrusted JSON; never throws. */
  static fromJson(input: unknown): MLCostModel {
    const parsed = parseModelFile(input, "scheduler-cost");
    if (!parsed.ok) return new MLCostModel(null, `${parsed.error}; using heuristic fallback`);
    return new MLCostModel(parsed.model);
  }

  get active(): boolean {
    return this.net !== null;
  }

  estimate(subtask: Subtask): number {
    const net = this.net;
    const pre = this.model?.preprocessing;
    if (!net || !pre?.inputs || !pre.outputs) return this.fallback.estimate(subtask);
    const x = costInputs(subtask);
    for (let i = 0; i < x.length; i++) {
      x[i] = ((x[i] as number) - (pre.inputs.mean[i] as number)) / (pre.inputs.std[i] as number);
    }
    net.forwardOne(x, this.out, this.scratch);
    const logRatio =
      (this.out[0] as number) * (pre.outputs.std[0] as number) + (pre.outputs.mean[0] as number);
    if (!Number.isFinite(logRatio)) return this.fallback.estimate(subtask);
    return subtask.cost * 10 ** Math.max(-MAX_LOG_RATIO, Math.min(MAX_LOG_RATIO, logRatio));
  }
}
