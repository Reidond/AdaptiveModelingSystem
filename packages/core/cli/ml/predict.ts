/**
 * `ams predict <spec|--fixture name> [--strategy json|@file] [--model file]` — ML Predictor forecast
 * Y = f_ML(X') of (time, error, memory, nodes) for a task and a strategy; the heuristic forecast is
 * printed next to it. A missing or invalid model falls back to the heuristic (with a warning).
 */
import { readFileSync } from "node:fs";
import {
  buildProblemModel,
  defaultResources,
  featuresAtStep,
  HeuristicMLPredictor,
  hReference,
  MLPredictorModel,
  type Strategy,
} from "../../src/index.ts";
import { CliError, loadSpec, parseArgs, print } from "../intelligence/shared.ts";
import { resolveModel } from "./models.ts";

interface StrategyInput {
  method?: "FDM" | "AdaptiveFDM" | "FDTD";
  h?: number;
  hMult?: number;
  tau?: number;
  hMin?: number;
  hMax?: number;
  epsilon?: number;
  level?: Strategy["level"];
}

function readStrategy(value: string | undefined): StrategyInput {
  if (value === undefined) return {};
  try {
    const text = value.startsWith("@") ? readFileSync(value.slice(1), "utf8") : value;
    return JSON.parse(text) as StrategyInput;
  } catch (e) {
    throw new CliError("invalid_json", `--strategy: ${(e as Error).message}`, 1);
  }
}

export async function predict(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const { spec } = loadSpec(p);
  const input = readStrategy(p.flags.get("strategy"));
  const model = buildProblemModel(spec);
  const href = hReference(model);
  const h = input.h ?? href * (input.hMult ?? 4);
  const method = input.method ?? "FDM";
  const tau = input.tau ?? model.tau(h);
  const resources = defaultResources();
  const strategy: Strategy = {
    method,
    params: {
      h,
      ...(tau === undefined ? {} : { tau }),
      ...(input.hMin === undefined ? {} : { hMin: input.hMin }),
      ...(input.hMax === undefined ? {} : { hMax: input.hMax }),
      epsilon: input.epsilon ?? spec.tolerance,
      r: 1,
    },
    level: input.level ?? "L3",
    resources: resources.filter((r) => r.id === "edge-cpu").map((r) => ({ ...r, capacity: 1 })),
    source: "ml",
  };
  const features = { ...featuresAtStep(model, h), accuracyTarget: spec.tolerance };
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
