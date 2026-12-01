/** `ams scaling <scenario> --p 1,2,4,8,16,32` — virtual-cluster study of the three scheduling modes. */
import {
  type CostModel,
  HeuristicCostModel,
  MLCostModel,
  SCENARIO_KINDS,
  type ScenarioKind,
  type SchedMode,
  scalingStudy,
  THESIS_TABLE_4_5,
} from "../../src/index.ts";
import { resolveModel } from "../ml/models.ts";
import {
  CliError,
  listFlag,
  numberFlag,
  numberListFlag,
  parseArgs,
  print,
  round,
} from "./shared.ts";

const ALIASES: Record<string, ScenarioKind> = {
  hotspots: "hotspots",
  "hot-spots": "hotspots",
  "complex-domains": "hotspots",
  a: "hotspots",
  multilayer: "multilayer",
  layers: "multilayer",
  b: "multilayer",
  multiphysics: "multiphysics",
  c: "multiphysics",
};
const MODES: readonly SchedMode[] = ["static", "dynamic", "dynamic-ml"];

export async function scaling(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const name = p.positional[0];
  const kind = name ? ALIASES[name] : undefined;
  if (!kind)
    throw new CliError(
      "usage",
      `usage: ams scaling <${SCENARIO_KINDS.join("|")}> --p 1,2,4,8,16,32`,
    );
  const procs = numberListFlag(p, "p") ?? [1, 2, 4, 8, 16, 32];
  if (procs.some((x) => !Number.isInteger(x) || x < 1))
    throw new CliError("usage", "--p must list positive integers");
  const modes = (listFlag(p, "modes") ?? listFlag(p, "mode") ?? [...MODES]) as SchedMode[];
  if (modes.some((m) => !MODES.includes(m)))
    throw new CliError("usage", `--modes must be a subset of ${MODES.join(",")}`);
  // `--cost-model heuristic` (default) | `ml` (bundled smoke model) | <model file>: the `dynamic-ml` mode's predictor.
  const cmFlag = p.flags.get("cost-model") ?? "heuristic";
  let costModel: CostModel = new HeuristicCostModel();
  let costModelInfo: Record<string, unknown> = { name: costModel.name, source: "heuristic" };
  if (cmFlag !== "heuristic") {
    const resolved = resolveModel("scheduler-cost", cmFlag === "ml" ? undefined : cmFlag);
    const ml = MLCostModel.fromJson(resolved.json);
    costModel = ml;
    const warning = resolved.warning ?? ml.warning;
    costModelInfo = {
      name: ml.name,
      source: resolved.source,
      active: ml.active,
      ...(warning ? { warning } : {}),
    };
  }
  const study = scalingStudy(
    kind,
    procs,
    modes,
    {
      seed: numberFlag(p, "seed"),
      subtasks: numberFlag(p, "subtasks"),
      layers: numberFlag(p, "layers"),
      contrast: numberFlag(p, "contrast"),
      hotspotRefinement: numberFlag(p, "refinement"),
      stages: numberFlag(p, "stages"),
    },
    { costModel },
  );
  const rows = study.rows.map((r) => ({
    mode: r.mode,
    p: r.p,
    time: round(r.time, 4),
    speedup: round(r.speedup, 4),
    efficiency: round(r.efficiency, 4),
    loadBalance: round(r.loadBalance, 4),
    commImbalance: round(r.commImbalance, 4),
    commTime: round(r.commTime, 4),
    utilization: round(r.utilization, 4),
    simulated: true,
  }));
  const ref = THESIS_TABLE_4_5;
  const at16 = rows.filter((r) => r.p === ref.p);
  print({
    scenario: study.scenario,
    label: study.label,
    simulated: true,
    note: "All numbers are produced by the virtual-cluster discrete-event simulation (times in simulated seconds).",
    costModel: costModelInfo,
    params: study.params,
    tasks: study.tasks,
    edges: study.edges,
    sequentialTime: round(study.sequentialTime, 4),
    rows,
    comparison: at16.length
      ? {
          table: ref.table,
          p: ref.p,
          reference: ref.label,
          rows: at16.map((r) => ({
            mode: r.mode,
            computed: { time: r.time, speedup: r.speedup, efficiency: r.efficiency },
            reportedInThesis: ref.rows[kind][r.mode],
          })),
        }
      : null,
  });
  return 0;
}
