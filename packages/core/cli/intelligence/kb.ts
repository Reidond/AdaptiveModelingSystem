/** `ams kb demo` — seed the in-memory Knowledge Base with adaptive runs and query neighbours. */
import {
  buildProblemModel,
  ComplexityEstimatorImpl,
  createSyntheticSolvers,
  DecisionEngineImpl,
  FIXTURES,
  fixtureSpec,
  InMemoryKnowledgeBase,
  type KnowledgeRecord,
  type ProblemSpec,
  ProblemSpecSchema,
  runAdaptive,
  SolverRegistry,
  type TaskFeatures,
  TaskFeaturesSchema,
} from "../../src/index.ts";
import { candidateView } from "./decide.ts";
import { CliError, loadResources, parseArgs, print, readJson, round } from "./shared.ts";

/** Specs used to seed the KB: every catalog default plus a few variants and the thesis fixture. */
export function seedSpecs(): { label: string; spec: ProblemSpec }[] {
  const mk = (label: string, input: unknown): { label: string; spec: ProblemSpec } => ({
    label,
    spec: ProblemSpecSchema.parse(input),
  });
  return [
    mk("P1 default", { problem: "P1" }),
    mk("P2 default", { problem: "P2" }),
    mk("P3 profile A", { problem: "P3", params: { profile: "A" } }),
    mk("P3 profile C", { problem: "P3", params: { profile: "C" } }),
    mk("P4 default", { problem: "P4" }),
    mk("P5 default", { problem: "P5" }),
    mk("P6 hot spots, mesh 60", {
      problem: "P6",
      params: { mesh: 60, scenario: "hotspots" },
      tolerance: 2e-3,
    }),
    mk("P6 multiphysics", {
      problem: "P6",
      params: { scenario: "multiphysics", mesh: 100 },
      tolerance: 1e-3,
    }),
    { label: "thesis-dashboard-example", spec: fixtureSpec("thesis-dashboard-example") },
  ];
}

export async function seededKnowledgeBase(): Promise<{
  kb: InMemoryKnowledgeBase;
  seeds: { id: string; label: string; spec: ProblemSpec; record: KnowledgeRecord }[];
}> {
  const kb = new InMemoryKnowledgeBase(new ComplexityEstimatorImpl());
  const registry = new SolverRegistry();
  for (const s of createSyntheticSolvers()) registry.register(s);
  const seeds: { id: string; label: string; spec: ProblemSpec; record: KnowledgeRecord }[] = [];
  for (const { label, spec } of seedSpecs()) {
    const before = kb.size();
    const run = await runAdaptive(spec, { solvers: registry, kb });
    if (kb.size() > before && run.kb.stored) {
      const record = kb.all().find((r) => r.id === run.kb.stored);
      if (record) seeds.push({ id: record.id, label, spec, record });
    }
  }
  return { kb, seeds };
}

const view = (r: KnowledgeRecord) => ({
  id: r.id,
  problem: r.problem,
  complexity: round(r.complexity, 4),
  features: r.features,
  method: r.strategy.method,
  level: r.strategy.level,
  h: r.strategy.params.h ?? null,
  error: r.efficiency.error,
  admissible: r.efficiency.admissible,
});

export async function kb(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const sub = p.positional[0];
  if (sub !== "demo")
    throw new CliError("usage", "usage: ams kb demo [--query <features.json|json>] [--k <n>]");
  const k = Number(p.flags.get("k") ?? 3);
  if (!Number.isInteger(k) || k < 1) throw new CliError("usage", "--k must be a positive integer");
  const { kb: base, seeds } = await seededKnowledgeBase();

  // Queries: either the user's features, or every seed's features nudged by +1% (nearest = itself).
  type Q = { label: string; features: TaskFeatures; expected?: string };
  const queries: Q[] = [];
  const q = p.flags.get("query");
  if (q !== undefined) {
    const raw = q.trim().startsWith("{") ? JSON.parse(q) : readJson(q);
    const merged = {
      ...(fixtureSpec("thesis-dashboard-example") &&
        buildProblemModel(fixtureSpec("thesis-dashboard-example")).features),
      ...(raw as object),
    };
    const parsed = TaskFeaturesSchema.safeParse(merged);
    if (!parsed.success)
      throw new CliError("validation_error", "invalid query features", 1, parsed.error.issues);
    queries.push({ label: "user query", features: parsed.data });
  } else {
    for (const s of seeds) {
      const f = s.record.features;
      queries.push({
        label: `${s.label} (+1% nudge)`,
        expected: s.id,
        features: {
          ...f,
          N: f.N * 1.01,
          G: Math.min(1, f.G * 1.01),
          H: Math.min(1, f.H * 1.01),
          nu: Math.min(1, f.nu * 1.01),
        },
      });
    }
  }
  const results = queries.map((qq) => {
    const n = base.query(qq.features, k);
    return {
      label: qq.label,
      features: qq.features,
      ...(qq.expected
        ? { expectedNearest: qq.expected, nearestIsExpected: n[0]?.record.id === qq.expected }
        : {}),
      neighbours: n.map((x) => ({ distance: round(x.distance, 6), ...view(x.record) })),
    };
  });

  // Priors → Decision Engine (explainability: neighbours appear in the report; the KB never decides).
  const { resources } = loadResources(p);
  const registry = new SolverRegistry();
  for (const s of createSyntheticSolvers()) registry.register(s);
  const engine = new DecisionEngineImpl({ resources, solvers: registry });
  const spec = fixtureSpec("thesis-dashboard-example");
  const features = buildProblemModel(spec, resources).features;
  const neighbours = base.query(features, 3, { problem: spec.problem });
  const withPriors = engine.decideWithReport(spec, { neighbours });
  const without = engine.decideWithReport(spec, {});
  print({
    seeded: seeds.map((s) => ({ label: s.label, ...view(s.record) })),
    size: base.size(),
    k,
    queries: results,
    priors: {
      spec: "thesis-dashboard-example",
      neighbours: withPriors.neighbours,
      selectedWithPriors: withPriors.candidates.find((c) => c.selected)?.id ?? null,
      selectedWithout: without.candidates.find((c) => c.selected)?.id ?? null,
      kbCandidates: withPriors.candidates.filter((c) => c.source === "kb").map(candidateView),
      note: "Neighbour strategies enter as candidates and a prior criterion; they still pass χ and compete on Q.",
    },
    fixtures: Object.keys(FIXTURES),
  });
  return 0;
}
