/**
 * `ams train <predictor|ppo|cost|depth-sweep> --profile smoke|full [--seed n] --out <dir>`
 * Runs the same trainers as the Cloudflare TrainingWorkflow, locally in one process, and writes the
 * model JSON (`predictor.json`, `policy.json`, `cost.json`) or the depth-sweep report.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  buildCostDataset,
  buildPredictorDataset,
  costMlpConfig,
  costModel,
  createMlpTrainer,
  createPpo,
  type DataSource,
  type Dataset,
  type DepthRow,
  datasetToJson,
  defaultPpoConfig,
  depthConfig,
  depthRow,
  depthSweepPlan,
  depthSweepReport,
  finalizePpo,
  fitMlp,
  type KnowledgeRecord,
  KnowledgeRecordSchema,
  type MlModelFile,
  ppoIteration,
  predictorMlpConfig,
  predictorModel,
  type TrainKind,
  type TrainProfile,
  trainMlpChunk,
} from "../../src/index.ts";
import { CliError, numberFlag, parseArgs, print } from "../intelligence/shared.ts";

const KINDS: readonly TrainKind[] = ["predictor", "ppo", "cost", "depth-sweep"];

function profileOf(value: string | undefined): TrainProfile {
  if (value === undefined || value === "smoke") return "smoke";
  if (value === "full") return "full";
  throw new CliError("usage", "--profile must be smoke or full");
}

function loadKb(file: string | undefined): KnowledgeRecord[] {
  if (!file) return [];
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  const list = Array.isArray(raw) ? raw : ((raw as { records?: unknown[] }).records ?? []);
  return list.map((r) => KnowledgeRecordSchema.parse(r));
}

export async function train(args: string[]): Promise<number> {
  const p = parseArgs(args);
  const kind = p.positional[0] as TrainKind | undefined;
  if (!kind || !KINDS.includes(kind)) {
    throw new CliError(
      "usage",
      `usage: ams train <${KINDS.join("|")}> --profile smoke|full [--seed n] [--out dir] [--source synthetic|kb|both --kb-file file]`,
    );
  }
  const profile = profileOf(p.flags.get("profile"));
  const seed = numberFlag(p, "seed") ?? 1;
  const out = p.flags.get("out") ?? "ams-models";
  const source = (p.flags.get("source") ?? "synthetic") as DataSource;
  if (!["synthetic", "kb", "both"].includes(source)) {
    throw new CliError("usage", "--source must be synthetic, kb or both");
  }
  mkdirSync(out, { recursive: true });
  const started = performance.now();
  const write = (name: string, value: unknown): string => {
    const file = path.join(out, name);
    writeFileSync(file, `${JSON.stringify(value)}\n`);
    return file;
  };
  let file: string;
  let summary: Record<string, unknown>;
  /** `--dump-dataset file`: also write the training dataset (inputs/targets, `ams-dataset` JSON) for inspection. */
  const dump = (data: Dataset): void => {
    const target = p.flags.get("dump-dataset");
    if (target) writeFileSync(target, `${JSON.stringify(datasetToJson(data))}\n`);
  };

  if (kind === "predictor") {
    const data = await buildPredictorDataset(
      profile,
      seed,
      source,
      loadKb(p.flags.get("kb-file")),
      {
        trace: p.flags.has("dump-dataset"),
      },
    );
    dump(data);
    const state = fitMlp(predictorMlpConfig(profile, seed), data);
    const model = predictorModel(state, data, profile, source);
    file = write("predictor.json", model);
    summary = describe(model);
  } else if (kind === "cost") {
    const data = await buildCostDataset(profile, seed);
    dump(data);
    const state = fitMlp(costMlpConfig(profile, seed), data);
    const model = costModel(state, data, profile);
    file = write("cost.json", model);
    summary = describe(model);
  } else if (kind === "ppo") {
    const cfg = defaultPpoConfig(profile, seed);
    const iterations = numberFlag(p, "iterations");
    if (iterations !== undefined) cfg.iterations = iterations;
    if (p.flags.has("no-warm-start")) cfg.warmStart.enabled = false;
    const state = createPpo(cfg);
    while (!state.done) {
      ppoIteration(state);
      process.stderr.write(
        `ppo iteration ${state.iteration}/${cfg.iterations} return=${(state.curves.trainReturn ?? []).at(-1)?.toFixed(5)}\n`,
      );
    }
    const model = finalizePpo(state, `ppo-${profile}`, profile);
    file = write("policy.json", model);
    summary = describe(model);
  } else {
    const data = await buildPredictorDataset(profile, seed, source, loadKb(p.flags.get("kb-file")));
    const plan = depthSweepPlan(profile);
    const base = predictorMlpConfig(profile, seed);
    const rows: DepthRow[] = [];
    for (const depth of plan.depths) {
      const t0 = performance.now();
      const st = createMlpTrainer(depthConfig(base, plan, depth), data);
      while (!st.done) trainMlpChunk(st, data, 25);
      const ms = performance.now() - t0;
      rows.push(depthRow(st, data, ms > 0 ? ms : null));
    }
    const report = depthSweepReport(profile, seed, data, plan, rows);
    file = write("depth-sweep.json", report);
    summary = {
      kind,
      bestDepth: report.bestDepth,
      samples: report.samples,
      rows: report.rows.length,
    };
  }
  print({
    kind,
    profile,
    seed,
    file,
    elapsedMs: Math.round(performance.now() - started),
    ...summary,
  });
  return 0;
}

function describe(model: MlModelFile): Record<string, unknown> {
  return {
    modelKind: model.kind,
    name: model.name,
    samples: model.training.samples,
    iterations: model.training.iterations,
    bytes: JSON.stringify(model).length,
    metrics: model.training.metrics,
  };
}
