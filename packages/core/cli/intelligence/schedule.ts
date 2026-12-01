/** `ams schedule <spec|graph> --mode <static|dynamic|dynamic-ml> --p <n>` — Π = Schedule(G, S*, R). */
import {
  buildProblemModel,
  ComplexityEstimatorImpl,
  decompose,
  expandUnits,
  featuresAtStep,
  HeuristicScheduler,
  hReference,
  meanLocal,
  methodWeightsFromObjectives,
  planFromResult,
  type SchedMode,
  scoreMethods,
  selectMethod,
  summarizeSchedule,
  type TaskGraph,
  TaskGraphSchema,
  validatePlan,
  virtualUnits,
} from "../../src/index.ts";
import {
  CliError,
  loadComplexityConfig,
  loadResources,
  loadSpec,
  numberFlag,
  parseArgs,
  print,
  readJson,
  round,
} from "./shared.ts";

const MODES: readonly SchedMode[] = ["static", "dynamic", "dynamic-ml"];

export async function schedule(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const mode = (p.flags.get("mode") ?? "dynamic") as SchedMode;
  if (!MODES.includes(mode))
    throw new CliError("usage", `--mode must be one of ${MODES.join(", ")}`);
  const procs = numberFlag(p, "p");
  if (procs !== undefined && (!Number.isInteger(procs) || procs < 1))
    throw new CliError("usage", "--p must be a positive integer");
  const arg = p.positional[0];
  const fixture = p.flags.get("fixture");
  if (!arg && !fixture)
    throw new CliError("usage", "usage: ams schedule <spec|graph> --mode <mode> --p <n>");
  const { resources } = loadResources(p);

  let graph: TaskGraph;
  let source: Record<string, unknown>;
  const raw = arg && !fixture ? readJson(arg) : undefined;
  const looksLikeGraph =
    raw !== undefined &&
    typeof raw === "object" &&
    raw !== null &&
    "nodes" in raw &&
    "edges" in raw;
  if (looksLikeGraph) {
    const parsed = TaskGraphSchema.safeParse(raw);
    if (!parsed.success) {
      throw new CliError(
        "validation_error",
        "invalid task graph",
        1,
        parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      );
    }
    graph = parsed.data;
    source = { kind: "graph", nodes: graph.nodes.length, edges: graph.edges.length };
  } else {
    // Spec (or fixture): decompose at the tier's level, then schedule the resulting DAG.
    const { spec, fixture: fx } = loadSpec(p);
    const estimator = new ComplexityEstimatorImpl(loadComplexityConfig(p));
    const model = buildProblemModel(spec, resources);
    const h = hReference(model);
    const complexity = estimator.estimate(featuresAtStep(model, h));
    const tier = estimator.tier(complexity);
    const best = selectMethod(
      scoreMethods(
        {
          problem: spec.problem,
          kernel: model.kernel,
          features: featuresAtStep(model, h),
          local: meanLocal(model),
          weights: methodWeightsFromObjectives(spec.objectives),
        },
        estimator,
      ),
    );
    if (!best) throw new CliError("no_method", `no executable method for ${spec.problem}`, 1);
    const level = tier === "base" ? "L3" : tier === "adaptive" ? "L4" : "L5";
    const d = decompose({
      spec,
      model,
      estimator,
      method: best.method,
      h,
      level,
      resources,
      complexity,
    });
    graph = d.graph;
    source = {
      kind: "spec",
      problem: spec.problem,
      ...(fx ? { fixture: fx } : {}),
      tier,
      level,
      method: best.method,
      subtasks: d.subtaskCount,
    };
  }
  const simulated = procs !== undefined;
  const units = simulated
    ? virtualUnits(procs)
    : expandUnits(
        resources.filter((r) => !r.simulated),
        { includeSimulated: false },
      );
  const scheduler = new HeuristicScheduler({ mode });
  const result = scheduler.run(graph, units);
  const plan = planFromResult(result, mode);
  const stats = summarizeSchedule(result, graph);
  const validation = validatePlan(plan, graph);
  let rebalanced: Record<string, unknown> | undefined;
  if (p.flags.has("rebalance")) {
    const after = scheduler.rebalance(plan, graph, {}, units);
    rebalanced = {
      makespanBefore: plan.makespan,
      makespanAfter: after.makespan,
      validation: validatePlan(after, graph),
      plan: after,
    };
  }
  print({
    source,
    mode,
    processors: units.length,
    units: units.map((u) => ({ id: u.id, kind: u.kind, speed: u.speed })),
    simulated,
    plan,
    stats: {
      makespan: round(stats.makespan, 6),
      sequentialTime: round(stats.sequentialTime, 6),
      speedup: round(stats.speedup, 4),
      efficiency: round(stats.efficiency, 4),
      loadBalance: round(stats.loadBalance, 4),
      utilizationSpread: round(stats.utilizationSpread, 4),
      commTime: round(stats.commTime, 6),
      perUnit: stats.perUnit.map((u) => ({
        ...u,
        busy: round(u.busy, 6),
        utilization: round(u.utilization, 4),
      })),
      perResource: stats.perResource,
    },
    validation,
    ...(rebalanced ? { rebalance: rebalanced } : {}),
  });
  return validation.valid ? 0 : 1;
}
