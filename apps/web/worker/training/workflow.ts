/**
 * TrainingWorkflow — trains the ML Predictor, the PPO Δx policy, the scheduler cost model and the
 * depth sweep **on Cloudflare** with the TypeScript trainers of `@ams/core` (no Python):
 *
 *   generate data (fan-out of solver-run batches) → merge (+ knowledge-base records) →
 *   train in chunks (each step well below the Worker CPU limit, state checkpointed in R2) →
 *   evaluate → register (R2 `models/{kind}/{version}.json` + D1 `models` row, optionally active).
 *
 * Params: `{ model: predictor|ppo|cost|depth-sweep|all, profile: smoke|full, seed, source:
 * synthetic|kb|both, activate }`. Every step's output is a key or a small summary (a step result is
 * limited to 1 MiB); all state lives in R2 under `training/{runId}/…`, so a retried step is idempotent.
 */
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import {
  assembleHeldOut,
  concatDatasets,
  costMlpConfig,
  costModel,
  costPlan,
  createMlpTrainer,
  createPpo,
  type DaggerBatch,
  type DaggerBatchJson,
  type DataSource,
  type Dataset,
  type DatasetJson,
  type DepthRow,
  daggerBatchFromJson,
  daggerBatchToJson,
  daggerSeeds,
  datasetFromJson,
  datasetToJson,
  defaultPpoConfig,
  depthConfig,
  depthRow,
  depthSweepPlan,
  depthSweepReport,
  deserializeMlpTrainer,
  deserializePpo,
  epochsPerChunk,
  finalizePpo,
  fitStudent,
  type HeldOutRow,
  heldOutCount,
  iterationSeeds,
  type KnowledgeRecord,
  KnowledgeRecordSchema,
  knowledgeRecordsToDataset,
  type MlModelFile,
  type MlpTrainerState,
  mergeBatches,
  mergeDagger,
  type PpoState,
  ppoUpdate,
  predictorMlpConfig,
  predictorModel,
  predictorPlan,
  type RolloutBatchJson,
  recordCheckpoint,
  recordIteration,
  residualCandidates,
  rolloutBatchFromJson,
  selectResidual,
  serializeMlpTrainer,
  serializePpo,
  splitSize,
  startPpo,
  type TaskScore,
  type TrainProfile,
  teacherMixOf,
  trainMlpChunk,
  warmStart,
} from "@ams/core";
import {
  JOB_PATH,
  type JobResult,
  type PpoEvalData,
  runTrainingJob,
  type TrainingJob,
} from "./jobs.ts";
import {
  cardOf,
  getJson,
  putJson,
  type RegistryKind,
  registerModel,
  runPrefix,
  writeProgress,
} from "./store.ts";

export type TrainModelParam = "predictor" | "ppo" | "cost" | "depth-sweep" | "all";

export interface TrainingParams {
  model: TrainModelParam;
  profile: TrainProfile;
  seed: number;
  source: DataSource;
  /**
   * Make the new versions the active ones when they are registered (default true). A learned Δx policy
   * is activated only if it beat the heuristic on the held-out confirm split (`metrics.beatsHeuristic`).
   */
  activate: boolean;
  /** PPO: tasks of the confirm split scored for that gate (default per profile; 0 = never activated). */
  confirmTasks?: number;
}

const STEP = {
  retries: { limit: 2, delay: "5 seconds", backoff: "constant" },
  timeout: "15 minutes",
} as const;

/** Batches generated concurrently per wave. */
const FANOUT = 6;

interface RegisteredRef {
  id: string;
  kind: string;
  version: string;
}

export class TrainingWorkflow extends WorkflowEntrypoint<Env, TrainingParams> {
  override async run(
    event: WorkflowEvent<TrainingParams>,
    step: WorkflowStep,
  ): Promise<{ models: RegisteredRef[]; dispatch: { self: number; inline: number } }> {
    const env = this.env;
    const runId = event.instanceId;
    const p = event.payload;
    const base = runPrefix(runId);
    const stamp = new Date(event.timestamp).toISOString().replace(/[-:]/g, "").slice(0, 15);
    // The run id is unique, so two runs can never share a version (and thus never a blob key).
    const version = (kind: string): string => `${p.profile}-${stamp}-${runId}-${kind}`;
    const models: RegisteredRef[] = [];
    /** How fan-out jobs ran (own invocation vs inline fallback), tallied from step results. */
    const via = { self: 0, inline: 0 };
    const stage = (
      name: string,
      detail?: Record<string, unknown>,
      curves?: Record<string, number[]>,
    ) =>
      writeProgress(env, runId, {
        stage: name,
        ...(detail ? { detail } : {}),
        ...(curves ? { curves } : {}),
        models,
      });

    /** Registers a model; must run inside a step (its result is what survives a replay). */
    const register = async (
      kind: RegistryKind,
      file: unknown,
      name: string,
      card: Record<string, unknown>,
      metrics: Record<string, number>,
      curves: Record<string, number[]> | null,
    ): Promise<RegisteredRef> => {
      const row = await registerModel(env, {
        runId,
        kind,
        file,
        name,
        version: version(kind),
        card,
        metrics,
        curves,
        activate: p.activate,
      });
      return { id: row.id, kind: row.kind, version: row.version };
    };

    /**
     * Runs a fan-out job in its own Worker invocation (separate CPU budget, may run on another
     * isolate concurrently); falls back to in-process execution when the Worker's own entrypoint is
     * not callable (e.g. an older runtime).
     */
    const dispatch = async (job: TrainingJob): Promise<JobResult> => {
      const self = (
        this.ctx as unknown as { exports?: { default?: { fetch(r: Request): Promise<Response> } } }
      ).exports?.default;
      if (!self || !env.ADMIN_TOKEN) return runTrainingJob(env, job);
      const res = await self.fetch(
        new Request(`https://ams.internal${JOB_PATH}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${env.ADMIN_TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(job),
        }),
      );
      if (!res.ok)
        throw new Error(`job ${job.type} failed: HTTP ${res.status} ${await res.text()}`);
      return { ...((await res.json()) as JobResult), via: "self" };
    };

    const kinds: TrainModelParam[] =
      p.model === "all" ? ["predictor", "cost", "ppo", "depth-sweep"] : [p.model];
    let predictorDatasetKey: string | undefined;

    /** Generates (fan-out), merges and stores the predictor dataset once per run. */
    const predictorDataset = async (): Promise<string> => {
      if (predictorDatasetKey) return predictorDatasetKey;
      const plan = predictorPlan(p.profile);
      const keys: string[] = [];
      if (p.source !== "kb") {
        for (let w = 0; w < plan.batches; w += FANOUT) {
          const wave = Array.from({ length: Math.min(FANOUT, plan.batches - w) }, (_, i) => w + i);
          const done = await Promise.all(
            wave.map((b) =>
              step.do(`data:predictor:${b}`, STEP, () =>
                dispatch({
                  type: "predictor-data",
                  key: `${base}/predictor/data-${b}.json`,
                  seed: p.seed,
                  batch: b,
                  perBatch: plan.perBatch,
                }),
              ),
            ),
          );
          keys.push(...done.map((d) => d.key));
          for (const d of done) via[d.via]++;
          await stage("data:predictor", { batches: keys.length, of: plan.batches });
        }
      }
      const merged = await step.do("data:predictor:merge", STEP, async () => {
        const parts: Dataset[] = [];
        for (const k of keys) parts.push(datasetFromJson(await getJson<DatasetJson>(env, k)));
        if (p.source !== "synthetic") {
          const kb = await loadKbRecords(env);
          const fromKb = knowledgeRecordsToDataset(kb);
          if (fromKb.n > 0) parts.push(fromKb);
        }
        if (parts.length === 0)
          throw new Error("no training samples (source=kb needs knowledge-base records)");
        const data = concatDatasets(parts);
        const key = `${base}/predictor/dataset.json`;
        await putJson(env, key, datasetToJson(data));
        return { key, n: data.n };
      });
      predictorDatasetKey = merged.key;
      return merged.key;
    };

    /** Chunked MLP training; returns the final trainer state (loaded back from R2). */
    const trainMlp = async (
      label: string,
      datasetKey: string,
      cfg: ReturnType<typeof predictorMlpConfig>,
      chunkEpochs: number,
    ): Promise<{ stateKey: string }> => {
      const dir = `${base}/${label}`;
      await step.do(`train:${label}:init`, STEP, async () => {
        const data = datasetFromJson(await getJson<DatasetJson>(env, datasetKey));
        await putJson(env, `${dir}/state-0.json`, serializeMlpTrainer(createMlpTrainer(cfg, data)));
        return { ok: true };
      });
      let i = 0;
      const maxChunks = Math.ceil(cfg.maxEpochs / chunkEpochs) + 1;
      while (i < maxChunks) {
        const idx = i;
        const r = await step.do(`train:${label}:${idx}`, STEP, async () => {
          const data = datasetFromJson(await getJson<DatasetJson>(env, datasetKey));
          const state = deserializeMlpTrainer(await getJson(env, `${dir}/state-${idx}.json`));
          trainMlpChunk(state, data, chunkEpochs);
          await putJson(env, `${dir}/state-${idx + 1}.json`, serializeMlpTrainer(state));
          return { epoch: state.epoch, done: state.done, bestVal: state.bestVal };
        });
        i++;
        await stage(`train:${label}`, { chunk: i, epoch: r.epoch, bestVal: r.bestVal });
        if (r.done) break;
      }
      return { stateKey: `${dir}/state-${i}.json` };
    };
    const loadFinal = async (
      datasetKey: string,
      stateKey: string,
    ): Promise<{ state: MlpTrainerState; data: Dataset }> => ({
      data: datasetFromJson(await getJson<DatasetJson>(env, datasetKey)),
      state: deserializeMlpTrainer(await getJson(env, stateKey)),
    });

    for (const kind of kinds) {
      if (kind === "predictor") {
        const key = await predictorDataset();
        const cfg = predictorMlpConfig(p.profile, p.seed);
        const chunk = epochsPerChunk(p.profile, cfg.hidden.length, cfg.hidden[0] ?? 32, 4000);
        const { stateKey } = await trainMlp("predictor", key, cfg, chunk);
        const ref = await step.do("register:predictor", STEP, async () => {
          const { state, data } = await loadFinal(key, stateKey);
          const model = predictorModel(state, data, p.profile, p.source);
          return register(
            "mlp-predictor",
            model,
            model.name,
            cardOf(model),
            model.training.metrics,
            model.training.curves,
          );
        });
        models.push(ref);
      } else if (kind === "cost") {
        const plan = costPlan(p.profile);
        const keys: string[] = [];
        for (let w = 0; w < plan.batches; w += FANOUT) {
          const wave = Array.from({ length: Math.min(FANOUT, plan.batches - w) }, (_, i) => w + i);
          const done = await Promise.all(
            wave.map((b) =>
              step.do(`data:cost:${b}`, STEP, () =>
                dispatch({
                  type: "cost-data",
                  key: `${base}/cost/data-${b}.json`,
                  seed: p.seed,
                  batch: b,
                  perBatch: plan.perBatch,
                }),
              ),
            ),
          );
          keys.push(...done.map((d) => d.key));
          for (const d of done) via[d.via]++;
        }
        const merged = await step.do("data:cost:merge", STEP, async () => {
          const parts: Dataset[] = [];
          for (const k of keys) parts.push(datasetFromJson(await getJson<DatasetJson>(env, k)));
          const data = concatDatasets(parts);
          const key = `${base}/cost/dataset.json`;
          await putJson(env, key, datasetToJson(data));
          return { key, n: data.n };
        });
        const cfg = costMlpConfig(p.profile, p.seed);
        const chunk = epochsPerChunk(p.profile, cfg.hidden.length, cfg.hidden[0] ?? 16, merged.n);
        const { stateKey } = await trainMlp("cost", merged.key, cfg, chunk);
        const ref = await step.do("register:cost", STEP, async () => {
          const { state, data } = await loadFinal(merged.key, stateKey);
          const model = costModel(state, data, p.profile);
          return register(
            "scheduler-cost",
            model,
            model.name,
            cardOf(model),
            model.training.metrics,
            model.training.curves,
          );
        });
        models.push(ref);
      } else if (kind === "depth-sweep") {
        const key = await predictorDataset();
        const plan = depthSweepPlan(p.profile);
        const baseCfg = predictorMlpConfig(p.profile, p.seed);
        const rows: DepthRow[] = [];
        for (const depth of plan.depths) {
          const cfg = depthConfig(baseCfg, plan, depth);
          const chunk = epochsPerChunk(p.profile, depth, plan.width, 4000);
          const { stateKey } = await trainMlp(`sweep-${depth}`, key, cfg, chunk);
          // The Workers clock does not advance during CPU work: training time is reported as MACs.
          const row = await step.do(`sweep-${depth}:eval`, STEP, async () => {
            const { state, data } = await loadFinal(key, stateKey);
            return JSON.stringify(depthRow(state, data, null));
          });
          rows.push(JSON.parse(row) as DepthRow);
          await stage("depth-sweep", { depth, of: plan.depths.length });
        }
        const ref = await step.do("register:depth-sweep", STEP, async () => {
          const data = datasetFromJson(await getJson<DatasetJson>(env, key));
          const report = depthSweepReport(p.profile, p.seed, data, plan, rows);
          const metrics: Record<string, number> = {
            bestDepth: report.bestDepth,
            samples: report.samples,
          };
          return register(
            "depth-sweep",
            report,
            `depth-sweep-${p.profile}`,
            { rows: report.rows.length, width: report.width, notes: report.notes },
            metrics,
            {
              testLoss: report.rows.map((r) => r.testLoss),
            },
          );
        });
        models.push(ref);
      } else if (kind === "ppo") {
        const cfg = defaultPpoConfig(p.profile, p.seed);
        if (p.confirmTasks !== undefined) cfg.confirmTasks = p.confirmTasks;
        const dir = `${base}/ppo`;
        // The trainer state lives in R2 as `state-{n}.json`; every mutating step reads n and writes n+1.
        // `sv` advances in workflow code only (deterministic on replay), never inside a step.
        let sv = 0;
        const sk = (n: number): string => `${dir}/state-${n}.json`;
        const mutate = async <T>(name: string, fn: (s: PpoState) => T | Promise<T>): Promise<T> => {
          const from = sv;
          sv += 1;
          const to = sv;
          // The callbacks return plain JSON (numbers, strings, arrays, plain objects) by construction.
          const run = async () => {
            const s = deserializePpo(await getJson(env, sk(from)));
            const out = await fn(s);
            await putJson(env, sk(to), serializePpo(s));
            return out;
          };
          return (await step.do(name, STEP, run as unknown as () => Promise<never>)) as T;
        };
        /** Held-out scores of `count` tasks of `split`, computed by up to 4 parallel jobs. */
        const evalFan = async (
          name: string,
          what: "actor" | "best" | "heuristic",
          split: "validation" | "test" | "confirm",
          count: number,
          margin: number,
        ): Promise<PpoEvalData> => {
          const groups = Math.max(1, Math.min(4, count));
          const per = Math.ceil(count / groups);
          const statePath = sk(sv);
          const parts = await Promise.all(
            Array.from({ length: groups }, (_, g) => {
              const indices = Array.from({ length: count }, (_, i) => i).slice(
                g * per,
                (g + 1) * per,
              );
              return step.do(`${name}:${g}`, STEP, async () => {
                if (indices.length === 0)
                  return { via: "inline" as const, data: [] as PpoEvalData };
                const r = await dispatch({
                  type: "ppo-eval",
                  statePath,
                  what,
                  split,
                  indices,
                  margin,
                });
                const data = (r.data ?? []) as PpoEvalData;
                // A missing or non-finite score must fail the step (and be retried), never count as a value.
                if (data.length !== indices.length || !data.every(validScore)) {
                  throw new Error(
                    `${name}: incomplete or non-finite scores for tasks ${indices.join(",")}`,
                  );
                }
                return { via: r.via, data };
              });
            }),
          );
          for (const part of parts) via[part.via]++;
          return parts.flatMap((part) => part.data).sort((x, y) => x.index - y.index);
        };
        /** The validation reward of a scored task; throws if it is missing or not a finite number. */
        const rewardOf = (r: PpoEvalData[number]): number => {
          const v = r.validation?.reward;
          if (typeof v !== "number" || !Number.isFinite(v)) {
            throw new Error(`task ${r.index}: missing or non-finite validation reward`);
          }
          return v;
        };
        const mean = (v: readonly number[]): number =>
          v.length === 0 ? 0 : v.reduce((a, b) => a + b, 0) / v.length;
        const nVal = Math.min(cfg.validation.tasks, splitSize("validation"));
        const validating = nVal > 0;
        const checkpoint = async (stageName: "bc" | "dagger" | "ppo", iteration: number) => {
          if (!validating) return;
          const rows = await evalFan(
            `ppo:ckpt:${stageName}:${iteration}`,
            "actor",
            "validation",
            nVal,
            0,
          );
          const rec = await mutate(`ppo:ckpt:${stageName}:${iteration}:record`, (s) =>
            recordCheckpoint(s, s.actor, stageName, iteration, rows.map(rewardOf)),
          );
          await stage("ppo:checkpoint", {
            stage: stageName,
            iteration,
            valReward: rec.reward,
            valDelta: rec.delta,
          });
        };

        await step.do("ppo:init", STEP, async () => {
          await putJson(env, sk(0), serializePpo(createPpo(cfg)));
          return { validationTasks: cfg.validation.tasks, teacher: cfg.teacher.enabled };
        });
        // Checkpoint 0: the behaviour-cloned start (≈ the heuristic).
        const bc = await mutate("ppo:bc", (s) => {
          if (cfg.warmStart.enabled) warmStart(s);
          return { bcAccuracy: s.curves.bcAccuracy?.[0] ?? null };
        });
        await stage("ppo:bc", bc);
        if (validating) {
          const rows = await evalFan("ppo:val:heuristic", "heuristic", "validation", nVal, 0);
          await mutate("ppo:val:heuristic:record", (s) => {
            s.valHeuristic = rows.map(rewardOf);
          });
        }
        await checkpoint("bc", 0);

        // Privileged-oracle teacher → DAgger rounds (the student sees only the production features).
        if (cfg.teacher.enabled) {
          for (let round = 0; round < cfg.teacher.rounds; round++) {
            const seeds = daggerSeeds(cfg, round);
            const groups = Math.max(1, Math.min(4, seeds.length));
            const per = Math.ceil(seeds.length / groups);
            const statePath = sk(sv);
            const parts = await Promise.all(
              Array.from({ length: groups }, (_, g) =>
                step.do(`ppo:dagger:${round}:collect:${g}`, STEP, async () => {
                  const taskSeeds = seeds.slice(g * per, (g + 1) * per);
                  if (taskSeeds.length === 0) return { key: "", m: 0, via: "inline" as const };
                  const r = await dispatch({
                    type: "dagger-collect",
                    key: `${dir}/dagger-r${round}-g${g}.json`,
                    statePath,
                    round,
                    taskSeeds,
                    mix: teacherMixOf(cfg, round),
                  });
                  return { key: r.key, m: r.n, via: r.via };
                }),
              ),
            );
            for (const part of parts) via[part.via]++;
            const aggKey = (r: number): string => `${dir}/dagger-agg-${r}.json`;
            const merged = await step.do(`ppo:dagger:${round}:merge`, STEP, async () => {
              const batches: DaggerBatch[] = [];
              if (round > 0) {
                batches.push(
                  daggerBatchFromJson(await getJson<DaggerBatchJson>(env, aggKey(round - 1))),
                );
              }
              for (const part of parts) {
                if (part.m > 0) {
                  batches.push(daggerBatchFromJson(await getJson<DaggerBatchJson>(env, part.key)));
                }
              }
              const all = mergeDagger(batches);
              await putJson(env, aggKey(round), daggerBatchToJson(all));
              return { cells: all.m, classCounts: all.classCounts };
            });
            // One step for the whole fit, with one Adam over all epochs — the computation `ams train ppo`
            // runs (≈ 99k rows × 15 epochs of a 1.7k-parameter MLP: seconds of CPU, far below `cpuMs`).
            const accuracy = await mutate(`ppo:dagger:${round}:fit`, async (s) =>
              fitStudent(
                s,
                daggerBatchFromJson(await getJson<DaggerBatchJson>(env, aggKey(round))),
              ),
            );
            await stage("ppo:dagger", {
              round: round + 1,
              of: cfg.teacher.rounds,
              cells: merged.cells,
              accuracy,
            });
            await checkpoint("dagger", round + 1);
          }
        }

        // KL-regularised PPO, starting from (and anchored to) the best checkpoint so far.
        await mutate("ppo:start", (s) => {
          startPpo(s);
        });
        const groups = Math.min(4, cfg.tasksPerIteration);
        for (let it = 0; it < cfg.iterations; it++) {
          const statePath = sk(sv);
          const seedsAll = await step.do(`ppo:${it}:plan`, STEP, async () => {
            const s = deserializePpo(await getJson(env, statePath));
            return iterationSeeds(s);
          });
          const per = Math.ceil(seedsAll.length / groups);
          const parts = await Promise.all(
            Array.from({ length: groups }, (_, g) =>
              step.do(`ppo:${it}:rollout:${g}`, STEP, async () => {
                const r = await dispatch({
                  type: "ppo-rollout",
                  key: `${dir}/it-${it}-g${g}.json`,
                  statePath,
                  taskSeeds: seedsAll.slice(g * per, (g + 1) * per),
                });
                return { key: r.key, m: r.n, via: r.via };
              }),
            ),
          );
          for (const part of parts) via[part.via]++;
          const upd = await mutate(`ppo:${it}:update`, async (s) => {
            const batches = [];
            for (const part of parts) {
              if (part.m > 0)
                batches.push(rolloutBatchFromJson(await getJson<RolloutBatchJson>(env, part.key)));
            }
            const merged = mergeBatches(batches);
            const u = ppoUpdate(s, merged, s.iteration < cfg.criticWarmupIterations);
            recordIteration(s, merged, u);
            return {
              iteration: s.iteration,
              trainReturn: s.curves.trainReturn?.at(-1) ?? null,
              entropy: u.entropy ?? null,
              cellDecisions: s.cellDecisions,
              curves: s.curves,
            };
          });
          await stage(
            "ppo",
            {
              iteration: upd.iteration,
              of: cfg.iterations,
              trainReturn: upd.trainReturn,
              entropy: upd.entropy,
              cellDecisions: upd.cellDecisions,
            },
            upd.curves,
          );
          if (upd.iteration % cfg.validation.every === 0 || upd.iteration === cfg.iterations) {
            await checkpoint("ppo", upd.iteration);
          }
        }

        // Residual margin on the validation split, then the held-out test and confirm splits (each touched once).
        const evaluated: Array<{ margin: number; reward: number }> = [];
        if (validating) {
          for (const margin of residualCandidates(cfg)) {
            const rows = await evalFan(
              `ppo:residual:${margin}`,
              "best",
              "validation",
              nVal,
              margin,
            );
            evaluated.push({ margin, reward: mean(rows.map(rewardOf)) });
          }
        }
        const sel = await mutate("ppo:select", (s) => selectResidual(s, evaluated));
        const heldRows = async (split: "test" | "confirm"): Promise<HeldOutRow[]> => {
          const count = heldOutCount(cfg, split);
          if (count === 0) return [];
          const rows = await evalFan(`ppo:${split}`, "best", split, count, sel.margin);
          return rows.flatMap((r) => (r.held ? [r.held] : []));
        };
        const testRows = await heldRows("test");
        const confirmRows = await heldRows("confirm");
        const ref = await step.do("register:ppo", STEP, async () => {
          const s = deserializePpo(await getJson(env, sk(sv)));
          assembleHeldOut(s, testRows, sel, confirmRows);
          const model: MlModelFile = finalizePpo(s, `ppo-${p.profile}`, p.profile);
          return register(
            "rl-policy",
            model,
            model.name,
            cardOf(model),
            model.training.metrics,
            model.training.curves,
          );
        });
        models.push(ref);
      }
    }
    await stage("done", { dispatch: via });
    return { models, dispatch: via };
  }
}

/** A task score from a `ppo-eval` job: the scores asked for are present and every reward is finite. */
function validScore(e: PpoEvalData[number]): boolean {
  const ok = (t: TaskScore | undefined): boolean =>
    t !== undefined && Number.isFinite(t.reward) && Number.isFinite(t.rewardTimeAvg);
  if (e.validation) return ok(e.validation);
  return e.held !== undefined && ok(e.held.policy) && ok(e.held.heuristic) && ok(e.held.coarse);
}

/**
 * Knowledge-base records usable as measurements: real-solver runs only. Demo / simulated runs hold
 * modelled numbers and must not train the predictor — excluded through the linked run row, and
 * through the record's own `result.simulated` flag (records without a linked run are used only
 * when they say `simulated: false` themselves).
 */
async function loadKbRecords(env: Env): Promise<KnowledgeRecord[]> {
  const { results } = await env.DB.prepare(
    `SELECT k.id, k.problem, k.features, k.complexity, k.strategy, k.result, k.efficiency, k.created_at,
            r.id AS run_row, r.solver AS run_solver, r.simulated AS run_simulated
       FROM kb_records k LEFT JOIN runs r ON r.id = k.run_id
      ORDER BY k.created_at DESC LIMIT 20000`,
  ).all<{
    id: string;
    problem: string;
    features: string;
    complexity: number;
    strategy: string;
    result: string;
    efficiency: string;
    created_at: number;
    run_row: string | null;
    run_solver: string | null;
    run_simulated: number | null;
  }>();
  const out: KnowledgeRecord[] = [];
  for (const r of results) {
    if (r.run_solver === "demo" || r.run_simulated === 1) continue;
    const parsed = KnowledgeRecordSchema.safeParse({
      id: r.id,
      problem: r.problem,
      createdAt: r.created_at,
      features: JSON.parse(r.features),
      complexity: r.complexity,
      strategy: JSON.parse(r.strategy),
      result: JSON.parse(r.result),
      efficiency: JSON.parse(r.efficiency),
    });
    if (!parsed.success) continue;
    const flag = parsed.data.result.simulated;
    if (flag === true || (r.run_row === null && flag !== false)) continue;
    out.push(parsed.data);
  }
  return out;
}
