/**
 * R2 / D1 helpers of the training pipeline (M3b). Everything the TrainingWorkflow hands from one
 * step to the next lives in R2 under `training/{runId}/…`; Workflow step outputs only carry keys
 * and small summaries (a step result is limited to 1 MiB).
 */
import type { MlModelFile, ModelKind } from "@ams/core";

export async function putJson(env: Env, key: string, value: unknown): Promise<void> {
  await env.BLOBS.put(key, JSON.stringify(value), {
    httpMetadata: { contentType: "application/json" },
  });
}

export async function getJson<T>(env: Env, key: string): Promise<T> {
  const obj = await env.BLOBS.get(key);
  if (!obj) throw new Error(`R2 object not found: ${key}`);
  return (await obj.json()) as T;
}

export async function getJsonOrNull<T>(env: Env, key: string): Promise<T | null> {
  const obj = await env.BLOBS.get(key);
  return obj ? ((await obj.json()) as T) : null;
}

export const runPrefix = (runId: string): string => `training/${runId}`;

export interface Progress {
  runId: string;
  stage: string;
  detail?: Record<string, unknown>;
  /** Curves collected so far (PPO). */
  curves?: Record<string, number[]>;
  models: Array<{ id: string; kind: string; version: string }>;
  updatedAt: number;
}

export async function writeProgress(
  env: Env,
  runId: string,
  p: Omit<Progress, "runId" | "updatedAt">,
): Promise<void> {
  await putJson(env, `${runPrefix(runId)}/progress.json`, { runId, updatedAt: Date.now(), ...p });
}

// ───────────────────────────── registry ─────────────────────────────

export const REGISTRY_KINDS = [
  "mlp-predictor",
  "rl-policy",
  "scheduler-cost",
  "depth-sweep",
] as const;
export type RegistryKind = (typeof REGISTRY_KINDS)[number];

export interface ModelRow {
  id: string;
  kind: string;
  name: string;
  version: string;
  blobKey: string | null;
  card: Record<string, unknown> | null;
  metrics: Record<string, number> | null;
  curves: Record<string, number[]> | null;
  active: boolean;
  status: string;
  trainingRunId: string | null;
  createdAt: number;
}

interface RawRow {
  id: string;
  kind: string;
  name: string;
  version: string;
  blob_key: string | null;
  card: string | null;
  metrics: string | null;
  curves: string | null;
  active: number;
  status: string;
  training_run_id: string | null;
  created_at: number;
}

const parse = <T>(s: string | null): T | null => (s === null ? null : (JSON.parse(s) as T));

export function rowOf(r: RawRow): ModelRow {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    version: r.version,
    blobKey: r.blob_key,
    card: parse(r.card),
    metrics: parse(r.metrics),
    curves: parse(r.curves),
    active: r.active === 1,
    status: r.status,
    trainingRunId: r.training_run_id,
    createdAt: r.created_at,
  };
}

const COLUMNS =
  "id, kind, name, version, blob_key, card, metrics, curves, active, status, training_run_id, created_at";

export async function listModels(env: Env, kind?: string): Promise<ModelRow[]> {
  const stmt = kind
    ? env.DB.prepare(`SELECT ${COLUMNS} FROM models WHERE kind = ? ORDER BY created_at DESC`).bind(
        kind,
      )
    : env.DB.prepare(`SELECT ${COLUMNS} FROM models ORDER BY created_at DESC`);
  const { results } = await stmt.all<RawRow>();
  return results.map(rowOf);
}

export async function getModelRow(env: Env, id: string): Promise<ModelRow | null> {
  const r = await env.DB.prepare(`SELECT ${COLUMNS} FROM models WHERE id = ?`)
    .bind(id)
    .first<RawRow>();
  return r ? rowOf(r) : null;
}

export async function activeRow(env: Env, kind: string): Promise<ModelRow | null> {
  const r = await env.DB.prepare(
    `SELECT ${COLUMNS} FROM models WHERE kind = ? AND active = 1 AND status = 'ready' ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(kind)
    .first<RawRow>();
  return r ? rowOf(r) : null;
}

/**
 * Why a model may not be activated (without `force`), or null. A learned Δx policy runs P3 subtasks
 * only if it beat the heuristic with a 95 % CI on the untouched `confirm` split (`metrics.beatsHeuristic`,
 * computed by the training Workflow); a policy without that metric — e.g. one trained before M3e — does not.
 */
export function activationRefusal(
  kind: string,
  metrics: Record<string, number> | null | undefined,
): string | null {
  if (kind !== "rl-policy") return null;
  if (metrics?.beatsHeuristic === 1) return null;
  return metrics && "beatsHeuristic" in metrics
    ? "this policy did not beat the heuristic with a 95 % CI on the held-out confirm split (metrics.beatsHeuristic = 0)"
    : "this policy has no held-out comparison with the heuristic (metrics.beatsHeuristic is missing)";
}

/** Makes `id` the single active model of its kind (no gate: see {@link activationRefusal}). */
export async function activateModel(env: Env, id: string): Promise<ModelRow | null> {
  const row = await getModelRow(env, id);
  if (row?.status !== "ready") return null;
  await env.DB.batch([
    env.DB.prepare("UPDATE models SET active = 0 WHERE kind = ?").bind(row.kind),
    env.DB.prepare("UPDATE models SET active = 1 WHERE id = ?").bind(id),
  ]);
  return { ...row, active: true };
}

export interface RegisterInput {
  runId: string;
  kind: RegistryKind;
  /** Model file (or the depth-sweep report). */
  file: unknown;
  name: string;
  version: string;
  card: Record<string, unknown>;
  metrics: Record<string, number>;
  curves: Record<string, number[]> | null;
  activate: boolean;
}

/** Idempotent (id = `{runId}-{kind}`): writes the blob to R2 and the registry row to D1. */
export async function registerModel(env: Env, input: RegisterInput): Promise<ModelRow> {
  const id = `${input.runId}-${input.kind}`;
  const blobKey = `models/${input.kind}/${input.version}.json`;
  // A blob is only ever rewritten by the run that owns it (a retried step); another run's weights are never replaced.
  const owner = (await env.BLOBS.head(blobKey))?.customMetadata?.runId;
  if (owner !== undefined && owner !== input.runId) {
    throw new Error(`model blob ${blobKey} already belongs to run ${owner}`);
  }
  await env.BLOBS.put(blobKey, JSON.stringify(input.file), {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { runId: input.runId },
  });
  const createdAt = Date.now();
  await env.DB.prepare(
    `INSERT OR REPLACE INTO models (id, kind, name, version, blob_key, card, metrics, curves, active, status, training_run_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'ready', ?, ?)`,
  )
    .bind(
      id,
      input.kind,
      input.name,
      input.version,
      blobKey,
      JSON.stringify(input.card),
      JSON.stringify(input.metrics),
      input.curves ? JSON.stringify(input.curves) : null,
      input.runId,
      createdAt,
    )
    .run();
  // A policy that did not beat the heuristic is registered (ready) but never activated automatically.
  if (input.activate && activationRefusal(input.kind, input.metrics) === null) {
    await activateModel(env, id);
  }
  const row = await getModelRow(env, id);
  if (!row) throw new Error("model row missing after insert");
  return row;
}

export function cardOf(model: MlModelFile): Record<string, unknown> {
  return {
    format: model.format,
    version: model.version,
    kind: model.kind,
    networks: Object.fromEntries(
      Object.entries(model.networks).map(([k, n]) => [
        k,
        { sizes: n.sizes, activation: n.activation, weights: n.count },
      ]),
    ),
    samples: model.training.samples,
    iterations: model.training.iterations,
    profile: model.training.profile,
    source: model.training.source,
    seed: model.training.seed,
    hyperparameters: model.training.hyperparameters,
    notes: model.training.notes,
  };
}

export const KIND_OF_MODEL: Record<string, ModelKind> = {
  predictor: "mlp-predictor",
  ppo: "rl-policy",
  cost: "scheduler-cost",
};
