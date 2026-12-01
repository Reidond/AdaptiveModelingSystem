/** `ams run <spec>` — adaptive loop (decide → decompose → execute → monitor → correct) with SyntheticSolver. */
import {
  createSyntheticSolvers,
  type MethodId,
  MethodIdSchema,
  runAdaptive,
  SolverRegistry,
  ThresholdRLController,
} from "../../src/index.ts";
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
} from "./shared.ts";

function rlFlag(value: string | undefined): ThresholdRLController | undefined {
  if (value === undefined) return undefined;
  if (value !== "threshold")
    throw new CliError("usage", "--rl must be `threshold` (the heuristic fallback controller)");
  return new ThresholdRLController();
}

export async function run(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const { spec, fixture } = loadSpec(p);
  const { resources, allowSimulated } = loadResources(p);
  const maxIterations = numberFlag(p, "max-iterations") ?? 8;
  if (!Number.isInteger(maxIterations) || maxIterations < 1)
    throw new CliError("usage", "--max-iterations must be a positive integer");
  const failMethods = (listFlag(p, "fail-methods") ?? []).map((m) => {
    const r = MethodIdSchema.safeParse(m);
    if (!r.success) throw new CliError("usage", `unknown method in --fail-methods: ${m}`);
    return r.data as MethodId;
  });
  const registry = new SolverRegistry();
  for (const s of createSyntheticSolvers({
    iterations: numberListFlag(p, "inject-failure"),
    methods: failMethods,
  })) {
    registry.register(s);
  }
  const kb = p.flags.has("kb") ? (await seededKnowledgeBase()).kb : undefined;
  const result = await runAdaptive(spec, {
    solvers: registry,
    resources,
    allowSimulated,
    maxIterations,
    weights: loadObjectives(p),
    kb,
    probe: !p.flags.has("no-probe"),
    rl: rlFlag(p.flags.get("rl")),
  });
  print({
    ...(fixture ? { fixture } : {}),
    note: "Synthetic solver and simulated resource timing: the loop is real, the numerical results are modelled (real solvers arrive in M3).",
    ...result,
  });
  return result.status === "converged" ? 0 : 1;
}
