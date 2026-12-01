/** `ams decide <spec> [--weights a,b,g]` — Decision Engine with the full candidate list. */
import {
  buildProblemModel,
  type CandidateEvaluation,
  ComplexityEstimatorImpl,
  createRegistry,
  DecisionEngineImpl,
  hReference,
} from "../../src/index.ts";
import {
  CliError,
  loadComplexityConfig,
  loadObjectives,
  loadResources,
  loadSpec,
  numberFlag,
  parseArgs,
  print,
  round,
  solverMode,
} from "./shared.ts";

export function candidateView(c: CandidateEvaluation): Record<string, unknown> {
  return {
    id: c.id,
    selected: c.selected,
    admissible: c.admissible,
    source: c.source,
    method: c.strategy.method,
    h: c.strategy.params.h ?? null,
    tau: c.strategy.params.tau ?? null,
    level: c.strategy.level,
    resources: c.strategy.resources.map((r) => ({
      id: r.id,
      units: r.capacity,
      available: r.available,
    })),
    forecast: {
      error: c.forecast.error,
      timeMs: round(c.forecast.timeMs, 3),
      memoryMB: round(c.forecast.memoryMB, 4),
      nodes: Math.round(c.forecast.nodes ?? 0),
      source: c.forecast.source,
    },
    requiredUnits: c.requiredUnits,
    effectiveUnits: round(c.effectiveUnits, 3),
    subtasks: c.subtasks,
    criteria: {
      accuracy: round(c.criteria.accuracy, 4),
      time: round(c.criteria.time, 4),
      resources: round(c.criteria.resources, 4),
      method: round(c.criteria.method, 4),
      prior: round(c.criteria.prior, 4),
    },
    Q: round(c.Q, 5),
    rejections: c.rejections,
  };
}

export async function decide(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const { spec, fixture } = loadSpec(p);
  const { resources, allowSimulated } = loadResources(p);
  const estimator = new ComplexityEstimatorImpl(loadComplexityConfig(p));
  // The explanation covers every problem (P6 included): `demo` registers all methods, `real` only
  // what the numerical solvers can run.
  const solvers = createRegistry({ mode: solverMode(p, "demo") });
  const engine = new DecisionEngineImpl({ estimator, resources, solvers, allowSimulated });
  const mult = numberFlag(p, "h-scale");
  const model = buildProblemModel(spec, resources);
  const report = engine.decideWithReport(spec, {
    weights: loadObjectives(p),
    meshStep: mult === undefined ? undefined : hReference(model) * mult,
  });
  const top = numberFlag(p, "top");
  if (top !== undefined && (!Number.isInteger(top) || top < 1))
    throw new CliError("usage", "--top must be a positive integer");
  const candidates = report.candidates.map(candidateView);
  const selected = report.candidates.find((c) => c.selected);
  print({
    problem: spec.problem,
    ...(fixture ? { fixture } : {}),
    tier: report.tier,
    complexity: round(report.complexity, 6),
    objectives: report.objectives,
    criteriaWeights: report.weights,
    counts: report.counts,
    relaxed: report.relaxed,
    rl: report.rl,
    methodScores: report.methodScores.map((m) => ({
      ...m,
      A: round(m.A, 4),
      T: round(m.T, 4),
      R: round(m.R, 4),
      S: round(m.S, 4),
      F: round(m.F, 5),
    })),
    selected: selected
      ? {
          ...candidateView(selected),
          rationale: report.decision?.rationale ?? [],
          plan: report.decision
            ? {
                mode: report.decision.plan.mode,
                makespan: report.decision.plan.makespan,
                assignments: report.decision.plan.assignments.length,
              }
            : null,
          decomposition: report.decomposition
            ? {
                level: report.decomposition.level,
                split: report.decomposition.split,
                subtasks: report.decomposition.subtaskCount,
                meshNodes: report.decomposition.meshNodes,
                methodMix: report.decomposition.subdomains.reduce<Record<string, number>>(
                  (acc, s) => {
                    acc[s.method] = (acc[s.method] ?? 0) + 1;
                    return acc;
                  },
                  {},
                ),
              }
            : null,
        }
      : null,
    candidates: top === undefined ? candidates : candidates.slice(0, top),
    candidatesShown: top === undefined ? candidates.length : Math.min(top, candidates.length),
  });
  return selected ? 0 : 1;
}
