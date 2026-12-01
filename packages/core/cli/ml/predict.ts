/**
 * `ams predict <spec|--fixture name> [--strategy json|@file] [--model file]` — ML Predictor forecast
 * Y = f_ML(X') of (time, error, memory, nodes) for a task and a strategy; the heuristic forecast is
 * printed next to it. A missing or invalid model falls back to the heuristic (with a warning).
 */
import { readFileSync } from "node:fs";
import {
  buildProblemModel,
  HeuristicMLPredictor,
  MLPredictorModel,
  resolveStrategy,
  type StrategyRequest,
  StrategyRequestSchema,
} from "../../src/index.ts";
import { CliError, loadSpec, parseArgs, print } from "../intelligence/shared.ts";
import { resolveModel } from "./models.ts";

function readStrategy(value: string | undefined): StrategyRequest {
  if (value === undefined) return {};
  try {
    const text = value.startsWith("@") ? readFileSync(value.slice(1), "utf8") : value;
    const parsed = StrategyRequestSchema.safeParse(JSON.parse(text));
    if (!parsed.success) {
      throw new CliError(
        "validation_error",
        `--strategy: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`,
        1,
      );
    }
    return parsed.data;
  } catch (e) {
    if (e instanceof CliError) throw e;
    throw new CliError("invalid_json", `--strategy: ${(e as Error).message}`, 1);
  }
}

export async function predict(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const { spec } = loadSpec(p);
  const input = readStrategy(p.flags.get("strategy"));
  const model = buildProblemModel(spec);
  // The same (strategy, features) construction as dataset generation and POST /api/models/predict.
  const { strategy, features } = resolveStrategy(model, spec.tolerance, input);
  const resolved = resolveModel("mlp-predictor", p.flags.get("model"));
  const { predictor, warning } = MLPredictorModel.fromJson(resolved.json);
  const warnings = [resolved.warning, warning ?? predictor.warning].filter(
    (w): w is string => w !== undefined,
  );
  const forecast = predictor.predict(features, strategy);
  print({
    problem: spec.problem,
    strategy,
    features,
    model: {
      source: resolved.source,
      path: resolved.path ?? null,
      name: predictor.modelName,
      active: predictor.active,
    },
    forecast,
    heuristicForecast: new HeuristicMLPredictor().predict(features, strategy),
    warnings,
  });
  return 0;
}
