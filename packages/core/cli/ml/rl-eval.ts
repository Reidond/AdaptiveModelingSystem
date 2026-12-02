/**
 * `ams rl-eval` — the held-out evaluation harness of the P3 Δx controllers (M3e).
 *
 *   ams rl-eval [--split validation|test|confirm] [--tasks n] [--model a.json,b.json] [--margins 0.3,0.6]
 *               [--oracle <json|list>] [--tuned-heuristic "0.05:0.01,0.08:0.02"] [--per-task] [--out file]
 *
 * Runs the heuristic (always), every `--model` policy (plus a residual variant per `--margins`
 * value), every `--oracle` configuration (privileged teacher, uses the reference) and every
 * `--tuned-heuristic` threshold pair on the fixed held-out task set, and prints one JSON report:
 * mean ± 95 % CI of reward, L2 error and node-step ratio per controller, and the paired difference
 * to the heuristic (mean, CI, win rate). Nothing is trained here.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  type ControllerEntry,
  evaluateEntries,
  heldOutTasks,
  type OracleConfig,
  OracleDxController,
  oracleId,
  PPOPolicyController,
  PRODUCTION_ENV,
  prepareTasks,
  resolveOracle,
  splitSize,
  type TaskSplit,
  ThresholdHeuristicController,
} from "../../src/index.ts";
import {
  CliError,
  listFlag,
  numberFlag,
  numberListFlag,
  parseArgs,
  print,
} from "../intelligence/shared.ts";

function parseJson(text: string, flag: string): unknown {
  const raw = text.startsWith("@") ? readFileSync(text.slice(1), "utf8") : text;
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new CliError("usage", `--${flag}: invalid JSON (${(e as Error).message})`);
  }
}

export async function rlEval(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const split = (p.flags.get("split") ?? "test") as TaskSplit;
  if (split !== "validation" && split !== "test" && split !== "confirm") {
    throw new CliError("usage", "--split must be validation, test or confirm");
  }
  const count = numberFlag(p, "tasks");
  if (count !== undefined && (!Number.isInteger(count) || count < 1)) {
    throw new CliError("usage", "--tasks must be a positive integer");
  }
  const env = PRODUCTION_ENV;
  const entries: ControllerEntry[] = [];
  const warnings: Record<string, string> = {};

  const margins = numberListFlag(p, "margins") ?? [];
  for (const file of listFlag(p, "model") ?? []) {
    let json: unknown = null;
    try {
      json = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      json = null;
    }
    // As shipped (the model file's own residual margin, if any), then each `--margins` override.
    for (const margin of [undefined, ...margins]) {
      const policy = policyFor(json, margin);
      const m = policy.residualMargin;
      const id = m > 0 ? `${policy.id}+residual(${m})` : policy.id;
      if (policy.warning) warnings[id] = policy.warning;
      entries.push({
        id: `${file}${margin === undefined ? "" : `#residual${margin}`}`,
        label: id,
        make: () => policyFor(json, margin),
      });
    }
  }

  const oracleFlag = p.flags.get("oracle");
  if (oracleFlag !== undefined) {
    const parsed = parseJson(oracleFlag, "oracle");
    const list = (Array.isArray(parsed) ? parsed : [parsed]) as Array<Partial<OracleConfig>>;
    for (const patch of list) {
      const cfg = resolveOracle(patch);
      entries.push({
        id: oracleId(cfg),
        label: "Privileged oracle (uses the reference solution)",
        make: (pt) => new OracleDxController(pt.ref, pt.env, cfg),
      });
    }
  }

  const tuned = listFlag(p, "tuned-heuristic") ?? [];
  for (const pair of tuned) {
    const [a, b] = pair.split(":").map(Number);
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      throw new CliError("usage", '--tuned-heuristic expects "split:merge" pairs, e.g. 0.08:0.02');
    }
    const c = new ThresholdHeuristicController(a as number, b as number);
    entries.push({ id: c.id, label: "Heuristic with other thresholds", make: () => c });
  }

  const tasks = heldOutTasks(split, count);
  const started = performance.now();
  const prepared = prepareTasks(tasks, env);
  const report = evaluateEntries(prepared, entries, {
    split,
    perTask: p.flags.has("per-task"),
    onProgress: (done, total, id) => process.stderr.write(`rl-eval ${done}/${total} ${id}\n`),
  });
  const out = {
    ...report,
    splitSize: splitSize(split),
    warnings,
    elapsedMs: Math.round(performance.now() - started),
  };
  const file = p.flags.get("out");
  if (file) writeFileSync(file, `${JSON.stringify(out)}\n`);
  print(out);
  return 0;
}

function policyFor(json: unknown, margin: number | undefined): PPOPolicyController {
  return PPOPolicyController.fromJson(json, margin === undefined ? {} : { residualMargin: margin });
}
