/**
 * `ams run <spec>` — adaptive loop (decide → decompose → execute → monitor → correct).
 *
 * `--solver real` (default): every subtask is solved by the real numerical solvers on its own
 * subdomain (one-way domain decomposition with reference interface data); the subtask durations
 * are measured wall times. `--solver demo`: the closed-form synthetic solvers (needed for P6, which
 * the real solvers cannot execute, and for failure injection).
 */
import {
  createRegistry,
  type MethodId,
  MethodIdSchema,
  MLCostModel,
  MLPredictorModel,
  PPOPolicyController,
  runAdaptive,
  type SolverMode,
  ThresholdRLController,
} from "../../src/index.ts";
import { resolveModel } from "../ml/models.ts";
import { seededKnowledgeBase } from "./kb.ts";
import {
  CliError,
  listFlag,
  loadObjectives,
  loadResources,
  loadSpec,
  numberFlag,
  numberListFlag,
  parseArgs,
  print,
  solverMode,
} from "./shared.ts";

function rlFlag(value: string | undefined): ThresholdRLController | undefined {
  if (value === undefined) return undefined;
  if (value !== "threshold")
    throw new CliError("usage", "--rl must be `threshold` (the heuristic fallback controller)");
  return new ThresholdRLController();
}

const NOTES: Record<SolverMode, string> = {
  real: "Real numerical solvers: each subtask is solved on its own subdomain (one-way domain decomposition, Dirichlet interface data from the reference solution) and the error is its measured share of the global relative L2 error. Subtask durations are measured wall times; the iteration time is their makespan on the assigned units, computed by the scheduler (a plan, not a parallel run).",
  demo: "Demo mode: synthetic solver and simulated resource timing — the loop is real, the numerical results are modelled by closed-form laws. Use the default `--solver real` for numerical results.",
};

export async function run(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const { spec, fixture } = loadSpec(p);
  const { resources, allowSimulated } = loadResources(p);
  const mode = solverMode(p);
  const maxIterations = numberFlag(p, "max-iterations") ?? 8;
  if (!Number.isInteger(maxIterations) || maxIterations < 1)
    throw new CliError("usage", "--max-iterations must be a positive integer");
  const failMethods = (listFlag(p, "fail-methods") ?? []).map((m) => {
    const r = MethodIdSchema.safeParse(m);
    if (!r.success) throw new CliError("usage", `unknown method in --fail-methods: ${m}`);
    return r.data as MethodId;
  });
  const injected = numberListFlag(p, "inject-failure");
  if (mode === "real" && (injected !== undefined || failMethods.length > 0))
    throw new CliError(
      "usage",
      "--inject-failure / --fail-methods need `--solver demo` (the real solvers do not fail on purpose)",
    );
  const registry = createRegistry({
    mode,
    ...(mode === "demo" ? { failures: { iterations: injected, methods: failMethods } } : {}),
  });
  if (!registry.list().some((s) => s.problems.includes(spec.problem)))
    throw new CliError(
      "no_executable_solver",
      `${spec.problem} has no executable solver; use --solver demo or \`ams scaling\``,
    );
  const kb = p.flags.has("kb") ? (await seededKnowledgeBase()).kb : undefined;
  // `--work-budget n`: refuse strategies whose planned subtask work (nodes × T/τ) exceeds n
  // node-steps (iteration total 4n) and stop solvers that would overshoot it. Default: unbounded.
  const workBudget = numberFlag(p, "work-budget");
  if (workBudget !== undefined && !(workBudget > 0))
    throw new CliError("usage", "--work-budget must be a positive number of node-steps");
  // Learned models (M3b): `--predictor|--cost-model|--policy <file|bundled>`; default = the heuristics.
  const modelFlag = (name: string, kind: "mlp-predictor" | "scheduler-cost" | "rl-policy") => {
    const v = p.flags.get(name);
    return v === undefined ? undefined : resolveModel(kind, v === "bundled" ? undefined : v);
  };
  const predictorSrc = modelFlag("predictor", "mlp-predictor");
  const costSrc = modelFlag("cost-model", "scheduler-cost");
  const policySrc = modelFlag("policy", "rl-policy");
  const predictor = predictorSrc && MLPredictorModel.fromJson(predictorSrc.json).predictor;
  const costModel = costSrc && MLCostModel.fromJson(costSrc.json);
  const policy = policySrc && PPOPolicyController.fromJson(policySrc.json);
  const models: Record<string, string> = {
    predictor: predictor?.active ? `mlp-predictor@${predictor.modelName}` : "heuristic",
    costModel: costModel?.active ? costModel.name : "heuristic",
    controller: policy?.active ? policy.id : "heuristic",
  };
  const warnings = [
    predictorSrc?.warning,
    predictor?.warning,
    costSrc?.warning,
    costModel?.warning,
    policySrc?.warning,
    policy?.warning,
  ].filter((w): w is string => w !== undefined);
  const result = await runAdaptive(spec, {
    solvers: registry,
    ...(predictor?.active ? { ml: predictor } : {}),
    ...(costModel?.active ? { costModel } : {}),
    ...(policy?.active ? { dxController: policy } : {}),
    models,
    resources,
    allowSimulated,
    maxIterations,
    ...(workBudget === undefined
      ? {}
      : { workBudget: { subtaskNodeSteps: workBudget, iterationNodeSteps: 4 * workBudget } }),
    weights: loadObjectives(p),
    kb,
    probe: !p.flags.has("no-probe"),
    rl: rlFlag(p.flags.get("rl")),
  });
  // The numbers are simulated in demo mode, or when virtual resources took part in the schedule.
  const usedSimulatedResource = result.trace.some((row) =>
    row.resources.some((u) => resources.find((r) => r.id === u.id)?.simulated === true),
  );
  print({
    ...(fixture ? { fixture } : {}),
    note: NOTES[mode],
    solverMode: mode,
    ...result,
    models,
    ...(warnings.length ? { warnings } : {}),
    simulated: mode === "demo" || usedSimulatedResource,
  });
  return result.status === "converged" ? 0 : 1;
}
