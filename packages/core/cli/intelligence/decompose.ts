/** `ams decompose <spec>` — multi-level decomposition L1–L5: subdomains + DAG G = (V, E). */
import {
  buildProblemModel,
  ComplexityEstimatorImpl,
  type DecompositionLevel,
  decompose,
  featuresAtStep,
  hReference,
  METHOD_PROFILES,
  type MethodId,
  MethodIdSchema,
  meanLocal,
  methodWeightsFromObjectives,
  scoreMethods,
  selectMethod,
  topologicalOrder,
} from "../../src/index.ts";
import {
  CliError,
  loadComplexityConfig,
  loadResources,
  loadSpec,
  numberFlag,
  parseArgs,
  print,
  round,
} from "./shared.ts";

const TIER_LEVEL = { base: "L3", adaptive: "L4", intelligent: "L5" } as const;

export async function decomposeCmd(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const { spec, fixture } = loadSpec(p);
  const { resources, allowSimulated } = loadResources(p);
  const estimator = new ComplexityEstimatorImpl(loadComplexityConfig(p));
  const model = buildProblemModel(spec, resources);
  const h = hReference(model) * (numberFlag(p, "h-scale") ?? 1);
  const features = featuresAtStep(model, h);
  const complexity = estimator.estimate(features);
  const tier = estimator.tier(complexity);
  const levelFlag = p.flags.get("level");
  if (levelFlag !== undefined && !["L3", "L4", "L5"].includes(levelFlag)) {
    throw new CliError("usage", "--level must be one of L3, L4, L5");
  }
  const level = (levelFlag ?? TIER_LEVEL[tier]) as DecompositionLevel;
  let method: MethodId;
  const methodFlag = p.flags.get("method");
  if (methodFlag !== undefined) {
    const parsed = MethodIdSchema.safeParse(methodFlag);
    if (!parsed.success) throw new CliError("usage", `unknown method: ${methodFlag}`);
    method = parsed.data;
  } else {
    const best = selectMethod(
      scoreMethods(
        {
          problem: spec.problem,
          kernel: model.kernel,
          features,
          local: meanLocal(model),
          weights: methodWeightsFromObjectives(spec.objectives),
        },
        estimator,
      ),
    );
    if (!best) throw new CliError("no_method", `no executable method for ${spec.problem}`, 1);
    method = best.method;
  }
  const windows = numberFlag(p, "windows") ?? 1;
  if (!Number.isInteger(windows) || windows < 1)
    throw new CliError("usage", "--windows must be a positive integer");
  const d = decompose({
    spec,
    model,
    estimator,
    method,
    h,
    level,
    resources,
    complexity,
    windows,
    allowSimulated,
  });
  let acyclic = true;
  let order: string[] = [];
  try {
    order = topologicalOrder(d.graph);
  } catch {
    acyclic = false;
  }
  const hs = d.subdomains.map((s) => s.h);
  print({
    problem: spec.problem,
    ...(fixture ? { fixture } : {}),
    tier: d.tier,
    complexity: round(complexity, 6),
    level: d.level,
    method,
    meshStep: h,
    subtaskCount: d.subtaskCount,
    split: d.split,
    meshNodes: d.meshNodes,
    hRange: { min: Math.min(...hs), max: Math.max(...hs) },
    levels: d.levels,
    subdomains: d.subdomains.map((s) => ({
      id: s.id,
      index: s.index,
      bounds: s.bounds,
      localComplexity: round(s.local, 5),
      h: s.h,
      tau: s.tau ?? null,
      nodes: Math.round(s.nodes),
      method: s.method,
      adaptive: METHOD_PROFILES[s.method].adaptivity > 0,
      cost: round(s.cost, 6),
      color: s.color,
    })),
    graph: d.graph,
    matrix: d.matrix,
    validation: {
      acyclic,
      nodes: d.graph.nodes.length,
      edges: d.graph.edges.length,
      topologicalOrder: order,
    },
  });
  return acyclic ? 0 : 1;
}
