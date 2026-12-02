/**
 * Single source of truth for turning a (task, partial strategy) request into the exact pair
 * `(Strategy S, features X)` the ML Predictor sees — used by the dataset generator, `ams predict`
 * and `POST /api/models/predict`, so training and inference cannot drift apart. It mirrors the
 * Decision Engine's StrategyGenerator convention (decision.ts):
 *
 *  - the nominal mesh step is `h` (explicit), else `hMax` for an adaptive strategy, else
 *    `h_ref · hMult` (default ×4);
 *  - τ is always supplied: the given one, else `model.tau(h)`;
 *  - X is `featuresAtStep(model, h)` (N of the mesh with step h) with the accuracy target set.
 */
import { z } from "zod";
import { MethodIdSchema, type TaskFeatures } from "../domain.ts";
import { featuresAtStep, hReference, type ProblemModel } from "../intelligence/analyzer.ts";
import { DecompositionLevelSchema, type Resource, type Strategy } from "../strategy.ts";

/** One edge-CPU unit: the sequential single-unit run the predictor forecasts. */
export const SEQUENTIAL_UNIT: Resource[] = [
  {
    id: "edge-cpu",
    kind: "edge-cpu",
    capacity: 1,
    relativeSpeed: 1,
    available: true,
    simulated: false,
  },
];

export const StrategyRequestSchema = z
  .object({
    method: MethodIdSchema,
    /** Nominal mesh step. */
    h: z.number().positive(),
    /** Nominal step as a multiple of the problem's reference step (default 4). */
    hMult: z.number().positive(),
    tau: z.number().positive(),
    hMin: z.number().positive(),
    hMax: z.number().positive(),
    epsilon: z.number().positive(),
    level: DecompositionLevelSchema,
  })
  .partial()
  .strict();
export type StrategyRequest = z.infer<typeof StrategyRequestSchema>;

export interface ResolvedStrategy {
  strategy: Strategy;
  features: TaskFeatures;
}

/** `tolerance` is the accuracy target ε of the task (X.accuracyTarget and Θ.ε default). */
export function resolveStrategy(
  model: ProblemModel,
  tolerance: number,
  req: StrategyRequest = {},
): ResolvedStrategy {
  const method = req.method ?? "FDM";
  const adaptive = method === "AdaptiveFDM" || method === "AdaptiveFEM";
  const h =
    req.h ?? (adaptive && req.hMax !== undefined ? req.hMax : hReference(model) * (req.hMult ?? 4));
  const tau = req.tau ?? model.tau(h);
  const strategy: Strategy = {
    method,
    params: {
      h,
      ...(tau === undefined ? {} : { tau }),
      ...(req.hMin === undefined ? {} : { hMin: req.hMin }),
      ...(req.hMax === undefined ? {} : { hMax: req.hMax }),
      epsilon: req.epsilon ?? tolerance,
      r: 1,
    },
    level: req.level ?? "L3",
    resources: SEQUENTIAL_UNIT,
    source: "ml",
  };
  return { strategy, features: { ...featuresAtStep(model, h), accuracyTarget: tolerance } };
}
