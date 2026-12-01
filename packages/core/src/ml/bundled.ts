/**
 * Smoke-trained models bundled with the code, so a fresh deploy (and the CLI) works before the full
 * training run. They are produced by `ams train <kind> --profile smoke --out src/ml/bundled` (see
 * `docs/ML.md`); the model registry prefers active R2 versions over these. Each file is < 1 MB.
 */
import cost from "./bundled/cost.json";
import depthSweep from "./bundled/depth-sweep.json";
import policy from "./bundled/policy.json";
import predictor from "./bundled/predictor.json";

export const BUNDLED_MODELS = {
  predictor: predictor as unknown,
  policy: policy as unknown,
  cost: cost as unknown,
  depthSweep: depthSweep as unknown,
} as const;
