/** POST /api/analyze and POST /api/decide — Problem Analyzer, Complexity Estimator, Decision Engine. */
import {
  type CandidateEvaluation,
  ComplexityEstimatorImpl,
  DecisionEngineImpl,
  ProblemAnalyzerImpl,
  validateProblemSpec,
} from "@ams/core";
import { Hono } from "hono";
import { z } from "zod";
import { createRegistry } from "../../shared/registry.ts";
import { D1KnowledgeBase } from "../kb/d1-kb.ts";
import { type Ctx, errorResponse, readBody } from "../lib/http.ts";
import { checkSpecLimits, LIMITS } from "../lib/limits.ts";
import { rateLimit } from "../lib/ratelimit.ts";
import { resourcesFor } from "../lib/resources.ts";

const round = (x: number, digits = 6): number => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};

const TIER_STRATEGY = {
  base: "uniform discretization, sequential execution, classic method, no local adaptation",
  adaptive:
    "local mesh refinement, adaptive time step, more accurate method, local decomposition (L4)",
  intelligent:
    "full multi-level decomposition (L5), parallel execution, subtask→resource distribution, automatic method choice, dynamic resource management",
} as const;

const Common = {
  execution: z.enum(["edge", "browser"]).default("edge"),
  solver: z.enum(["real", "demo"]).default("real"),
  browserWorkers: z.number().int().min(1).max(LIMITS.maxBrowserWorkers).optional(),
};
const Raw = z.record(z.string(), z.unknown());

/** Execution/solver options of the analysis come from the query string (`?execution=browser&workers=8&solver=demo`). */
function queryOptions(c: Ctx): z.output<typeof Query> {
  const q = c.req.query();
  const parsed = Query.safeParse({
    execution: q.execution,
    solver: q.solver,
    browserWorkers: q.workers === undefined ? undefined : Number(q.workers),
  });
  return parsed.success ? parsed.data : Query.parse({});
}
const Query = z.object({ ...Common });
const DecideBody = z.object({
  spec: z.unknown(),
  weights: z
    .object({
      alpha: z.number().min(0).optional(),
      beta: z.number().min(0).optional(),
      gamma: z.number().min(0).optional(),
    })
    .optional(),
  top: z.number().int().min(1).max(200).optional(),
  ...Common,
});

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

export const analyze = new Hono<{ Bindings: Env }>().post("/", rateLimit("compute"), async (c) => {
  const body = await readBody(c, Raw);
  if (!body.ok) return body.response;
  // Accept a bare ProblemSpec or `{ "spec": ProblemSpec }`.
  const raw = body.value;
  const input = "spec" in raw && !("problem" in raw) ? raw.spec : raw;
  const opts = queryOptions(c);
  const checked = validateProblemSpec(input);
  if (!checked.valid) {
    return errorResponse(
      c,
      400,
      "validation_error",
      `${checked.issues.length} validation issue(s)`,
      checked.issues,
    );
  }
  const spec = checked.spec;
  const limits = checkSpecLimits(spec);
  if (limits.length) {
    return errorResponse(
      c,
      422,
      "limit_exceeded",
      "Problem exceeds the public size limits",
      limits,
    );
  }
  const resources = resourcesFor(opts.execution, opts.browserWorkers);
  const analysis = new ProblemAnalyzerImpl(resources).analyze(spec);
  const estimator = new ComplexityEstimatorImpl();
  const b = estimator.breakdown(analysis.features);
  const solvers = createRegistry(opts.solver);
  const engine = new DecisionEngineImpl({ estimator, resources, solvers });
  const report = engine.decideWithReport(spec, {});
  const kb = new D1KnowledgeBase(c.env.DB);
  const neighbours = await kb.query(analysis.features, 3, { problem: spec.problem });
  const d = report.decomposition;
  return c.json({
    problem: spec.problem,
    title: spec.title ?? null,
    tolerance: spec.tolerance,
    timeBudgetMs: spec.timeBudgetMs,
    features: analysis.features,
    featureSources: analysis.model.provenance,
    domain: analysis.domain,
    discretization: analysis.discretization,
    timeDependent: analysis.model.timeDependent,
    kernel: analysis.model.kernel,
    complexity: {
      value: round(b.complexity),
      raw: round(b.raw),
      normalized: b.normalized,
      contributions: b.contributions,
      formula: "C(X) = clamp(w1·N~ + w2·G~ + w3·H~ + w4·nu~ − w5·R~)",
    },
    tier: b.tier,
    strategy: TIER_STRATEGY[b.tier],
    thresholds: estimator.config.thresholds,
    /** Resource inventory R of this execution mode; unavailable resources are reported, never faked. */
    resources: resources.map((r) => ({
      id: r.id,
      kind: r.kind,
      capacity: r.capacity,
      available: r.available,
      simulated: r.simulated,
      note:
        r.kind === "browser-gpu"
          ? "unavailable: WebGPU kernels are not implemented"
          : r.simulated
            ? "simulated (virtual cluster, scaling studies only)"
            : r.available
              ? undefined
              : "not used in this execution mode",
    })),
    executable: report.decision !== null,
    reason:
      report.decision === null
        ? `${spec.problem} has no executable ${opts.solver} solver (use solver "demo" for a simulated preview)`
        : undefined,
    selected: report.decision
      ? {
          method: report.decision.strategy.method,
          level: report.decision.strategy.level,
          h: report.decision.strategy.params.h ?? null,
          source: report.decision.strategy.source,
        }
      : null,
    complexityMatrix: d?.matrix ?? null,
    decomposition: d
      ? {
          level: d.level,
          split: d.split,
          subtasks: d.subtaskCount,
          meshNodes: d.meshNodes,
          levels: d.levels,
          subdomains: d.subdomains.map((s) => ({
            id: s.id,
            bounds: s.bounds,
            local: round(s.local),
            h: s.h,
            tau: s.tau ?? null,
            method: s.method,
            nodes: s.nodes,
            cost: round(s.cost, 4),
            color: s.color,
          })),
          graph: { nodes: d.graph.nodes.length, edges: d.graph.edges.length },
        }
      : null,
    neighbours: neighbours.map((n) => ({
      id: n.record.id,
      distance: round(n.distance),
      problem: n.record.problem,
      complexity: round(n.record.complexity),
      method: n.record.strategy.method,
      level: n.record.strategy.level,
      error: n.record.efficiency.error,
      timeMs: n.record.efficiency.timeMs,
      admissible: n.record.efficiency.admissible,
    })),
  });
});

export const decide = new Hono<{ Bindings: Env }>().post("/", rateLimit("compute"), async (c) => {
  const body = await readBody(c, DecideBody);
  if (!body.ok) return body.response;
  const checked = validateProblemSpec(body.value.spec);
  if (!checked.valid) {
    return errorResponse(
      c,
      400,
      "validation_error",
      `${checked.issues.length} validation issue(s)`,
      checked.issues,
    );
  }
  const spec = checked.spec;
  const limits = checkSpecLimits(spec);
  if (limits.length) {
    return errorResponse(
      c,
      422,
      "limit_exceeded",
      "Problem exceeds the public size limits",
      limits,
    );
  }
  const resources = resourcesFor(body.value.execution, body.value.browserWorkers);
  const engine = new DecisionEngineImpl({
    estimator: new ComplexityEstimatorImpl(),
    resources,
    solvers: createRegistry(body.value.solver),
  });
  const kb = new D1KnowledgeBase(c.env.DB);
  const features = new ProblemAnalyzerImpl(resources).analyze(spec).features;
  const neighbours = await kb.query(features, 3, { problem: spec.problem });
  const report = engine.decideWithReport(spec, {
    ...(body.value.weights ? { weights: body.value.weights } : {}),
    neighbours,
  });
  const selected = report.candidates.find((x) => x.selected);
  const candidates = report.candidates.map(candidateView);
  const top = body.value.top;
  return c.json({
    problem: spec.problem,
    tier: report.tier,
    complexity: round(report.complexity),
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
    neighbours: report.neighbours,
    /** S* with its score and rationale, and U = Γ(S*, R) (the execution plan). */
    selected: selected ? candidateView(selected) : null,
    strategy: report.decision?.strategy ?? null,
    decision: report.decision
      ? {
          score: report.decision.score ?? null,
          rationale: report.decision.rationale,
          plan: report.decision.plan,
        }
      : null,
    decomposition: report.decomposition
      ? {
          level: report.decomposition.level,
          split: report.decomposition.split,
          subtasks: report.decomposition.subtaskCount,
          meshNodes: report.decomposition.meshNodes,
        }
      : null,
    candidates: top === undefined ? candidates : candidates.slice(0, top),
    candidatesTotal: candidates.length,
  });
});
