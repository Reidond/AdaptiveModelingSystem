/**
 * `ams experiment <t4.1|t4.2|t4.3|t4.4|t4.6|optics> [--summary] [--repeat <n>]`
 *
 * Recomputes a thesis experiment and prints table-shaped JSON (`tables[].columns/rows`), each row
 * carrying a `reportedInThesis` object for reference. `--summary` omits bulky arrays (spectra).
 */
import {
  BUNDLED_MODELS,
  depthSweepExperiment,
  EXPERIMENT_IDS,
  isExperimentId,
  PPOPolicyController,
  runExperiment,
} from "../../src/index.ts";
import { resolveModel } from "../ml/models.ts";
import {
  checkKnownFlags,
  FlagError,
  invalidInput,
  parseArgs,
  print,
  usageError,
} from "./shared.ts";

export async function runExperimentCommand(argv: string[]): Promise<number> {
  let args: ReturnType<typeof parseArgs>;
  try {
    args = parseArgs(argv, ["repeat", "controller", "model"]);
    checkKnownFlags(args, ["repeat", "summary", "controller", "model"]);
  } catch (e) {
    if (e instanceof FlagError) return usageError("usage", e.message);
    throw e;
  }
  const id = args.positional[0];
  if (!id || args.positional.length > 1) {
    return usageError(
      "usage",
      `usage: ams experiment <${EXPERIMENT_IDS.join("|")}|depth-sweep> [--summary] [--controller heuristic|rl] [--model file]`,
    );
  }
  if (id === "depth-sweep") {
    const model = args.flags.get("model");
    const resolved =
      model === undefined || model === true
        ? { json: BUNDLED_MODELS.depthSweep, source: "bundled" as const }
        : resolveModel("mlp-predictor", model);
    const report =
      resolved.json && (resolved.json as { kind?: string }).kind === "depth-sweep"
        ? (resolved.json as Parameters<typeof depthSweepExperiment>[0])
        : null;
    print(
      depthSweepExperiment(report, {
        source: resolved.source,
        ...(resolved.source === "file" ? { path: model as string } : {}),
        ...(report === null ? { warning: resolved.warning ?? "not a depth-sweep report" } : {}),
      }),
    );
    return 0;
  }
  if (!isExperimentId(id)) {
    return invalidInput(
      "unknown_experiment",
      `unknown experiment '${id}'; available: ${EXPERIMENT_IDS.join(", ")}`,
    );
  }
  const repeatRaw = args.flags.get("repeat");
  const repeat = typeof repeatRaw === "string" ? Number(repeatRaw) : undefined;
  if (repeat !== undefined && !(Number.isInteger(repeat) && repeat >= 1 && repeat <= 100)) {
    return usageError("usage", "--repeat must be an integer in 1..100");
  }
  const controllerFlag = args.flags.get("controller") ?? "heuristic";
  if (controllerFlag !== "heuristic" && controllerFlag !== "rl") {
    return usageError("usage", "--controller must be heuristic or rl");
  }
  let policy: PPOPolicyController | undefined;
  let policyInfo: Record<string, unknown> | undefined;
  if (controllerFlag === "rl") {
    const modelFlag = args.flags.get("model");
    const resolved = resolveModel(
      "rl-policy",
      typeof modelFlag === "string" ? modelFlag : undefined,
    );
    policy = PPOPolicyController.fromJson(resolved.json);
    const warning = resolved.warning ?? policy.warning;
    policyInfo = {
      requested: "rl",
      id: policy.id,
      active: policy.active,
      source: resolved.source,
      path: resolved.path ?? null,
      ...(warning ? { warning } : {}),
    };
  }
  const result = await runExperiment(
    id,
    { now: () => performance.now() },
    {
      summary: args.flags.get("summary") === true,
      ...(repeat ? { repeat } : {}),
      ...(policy
        ? { controller: policy, controllerLabel: `Adaptive (RL policy: ${policy.id})` }
        : {}),
    },
  );
  if (policyInfo) result.extras = { ...result.extras, controller: policyInfo };
  print(result);
  return 0;
}
