/**
 * Active-model loader: the Worker uses the **active** registry version of each model kind (R2
 * blob, validated), caches it in memory and re-reads it when the active version changes; when no
 * R2 version is active (fresh deploy) or the blob is invalid it falls back to the bundled smoke
 * model, and the core wrappers fall back to the heuristics. Never throws.
 *
 * Integration points for the run platform (M3a):
 *   const { predictor, policy, costModel } = await loadActiveModels(env);
 *   new DecisionEngineImpl({ …, predictor, rl: policy });            // Decision Engine
 *   solveProblem(spec, { variant: "adaptive", controller: policy }); // P3 adaptive Δx
 *   new HeuristicScheduler({ mode: "dynamic-ml", costModel });       // Scheduler
 */
import {
  BUNDLED_MODELS,
  MLCostModel,
  MLPredictorModel,
  type ModelKind,
  PPOPolicyController,
  parseModelFile,
} from "@ams/core";
import { activeRow, getModelRow } from "./store.ts";

type Kind = "mlp-predictor" | "rl-policy" | "scheduler-cost";

export interface ActiveInfo {
  kind: Kind;
  /** Registry model id, or `bundled:{kind}`. */
  id: string;
  version: string;
  source: "r2" | "bundled";
  warning?: string;
}

interface Entry {
  info: ActiveInfo;
  json: unknown;
  instance: MLPredictorModel | PPOPolicyController | MLCostModel;
}

const BUNDLED_JSON: Record<Kind, unknown> = {
  "mlp-predictor": BUNDLED_MODELS.predictor,
  "rl-policy": BUNDLED_MODELS.policy,
  "scheduler-cost": BUNDLED_MODELS.cost,
};

/** In-memory cache per isolate; the active version is re-checked in D1 at most every few seconds. */
const cache = new Map<Kind, { entry: Entry; checkedAt: number }>();
const RECHECK_MS = 3000;

function build(kind: Kind, json: unknown): Entry["instance"] {
  if (kind === "mlp-predictor") return MLPredictorModel.fromJson(json).predictor;
  if (kind === "rl-policy") return PPOPolicyController.fromJson(json);
  return MLCostModel.fromJson(json);
}

async function resolve(env: Env, kind: Kind): Promise<Entry> {
  try {
    const row = await activeRow(env, kind).catch(() => null);
    if (!row?.blobKey) return bundled(kind);
    const hit = cache.get(kind);
    if (hit && hit.entry.info.version === row.version && hit.entry.info.source === "r2") {
      return hit.entry;
    }
    const obj = await env.BLOBS.get(row.blobKey);
    if (!obj) {
      return bundled(kind, `active model blob ${row.blobKey} is missing; using the bundled model`);
    }
    const json = await obj.json(); // malformed JSON rejects → caught below
    const parsed = parseModelFile(json, kind as ModelKind);
    if (!parsed.ok) {
      return bundled(
        kind,
        `active model ${row.id} is invalid (${parsed.error}); using the bundled model`,
      );
    }
    return {
      info: { kind, id: row.id, version: row.version, source: "r2" },
      json,
      instance: build(kind, json),
    };
  } catch (e) {
    // One unreadable blob must not take down the other kinds (or /api/models/predict).
    return bundled(
      kind,
      `cannot load the active ${kind} model (${(e as Error).message}); using the bundled model`,
    );
  }
}

function bundled(kind: Kind, warning?: string): Entry {
  const hit = cache.get(kind);
  if (hit && hit.entry.info.source === "bundled" && hit.entry.info.warning === warning)
    return hit.entry;
  const json = BUNDLED_JSON[kind];
  return {
    info: {
      kind,
      id: `bundled:${kind}`,
      version: "bundled",
      source: "bundled",
      ...(warning ? { warning } : {}),
    },
    json,
    instance: build(kind, json),
  };
}

async function entryFor(env: Env, kind: Kind): Promise<Entry> {
  const hit = cache.get(kind);
  const now = Date.now();
  if (hit && now - hit.checkedAt < RECHECK_MS) return hit.entry;
  const entry = await resolve(env, kind);
  cache.set(kind, { entry, checkedAt: now });
  return entry;
}

export interface ActiveModels {
  predictor: MLPredictorModel;
  policy: PPOPolicyController;
  costModel: MLCostModel;
  info: { predictor: ActiveInfo; policy: ActiveInfo; cost: ActiveInfo };
  /** Raw JSON of the policy (what the edge subtasks rebuild their Δx controller from). */
  policyJson: unknown;
}

export async function loadActiveModels(env: Env): Promise<ActiveModels> {
  const [p, r, c] = await Promise.all([
    entryFor(env, "mlp-predictor"),
    entryFor(env, "rl-policy"),
    entryFor(env, "scheduler-cost"),
  ]);
  return {
    predictor: p.instance as MLPredictorModel,
    policy: r.instance as PPOPolicyController,
    costModel: c.instance as MLCostModel,
    info: { predictor: p.info, policy: r.info, cost: c.info },
    policyJson: r.json,
  };
}

/** Registry ids (or `bundled:{kind}`) of the models a run uses; stored so a resumed run keeps its models. */
export type ModelRefs = { predictor: string; policy: string; cost: string };

const KIND_OF: Record<keyof ModelRefs, Kind> = {
  predictor: "mlp-predictor",
  policy: "rl-policy",
  cost: "scheduler-cost",
};

async function loadById(env: Env, kind: Kind, id: string): Promise<Entry> {
  try {
    if (id.startsWith("bundled:")) return bundled(kind);
    const row = await getModelRow(env, id);
    if (!row?.blobKey || row.kind !== kind || row.status !== "ready") {
      return bundled(kind, `model ${id} is unavailable; using the bundled model`);
    }
    const obj = await env.BLOBS.get(row.blobKey);
    if (!obj) return bundled(kind, `model blob ${row.blobKey} is missing; using the bundled model`);
    const json = await obj.json();
    const parsed = parseModelFile(json, kind as ModelKind);
    if (!parsed.ok)
      return bundled(kind, `model ${id} is invalid (${parsed.error}); using the bundled model`);
    return {
      info: { kind, id: row.id, version: row.version, source: "r2" },
      json,
      instance: build(kind, json),
    };
  } catch (e) {
    return bundled(
      kind,
      `cannot load model ${id} (${(e as Error).message}); using the bundled model`,
    );
  }
}

/** The active models, or exactly the versions in `refs` (resuming a run keeps its models). */
export async function loadModels(env: Env, refs?: ModelRefs): Promise<ActiveModels> {
  if (!refs) return loadActiveModels(env);
  const [p, r, c] = await Promise.all([
    loadById(env, KIND_OF.predictor, refs.predictor),
    loadById(env, KIND_OF.policy, refs.policy),
    loadById(env, KIND_OF.cost, refs.cost),
  ]);
  return {
    predictor: p.instance as MLPredictorModel,
    policy: r.instance as PPOPolicyController,
    costModel: c.instance as MLCostModel,
    info: { predictor: p.info, policy: r.info, cost: c.info },
    policyJson: r.json,
  };
}

/** Raw JSON of the active model of a kind (for downloads / the browser). */
export async function activeModelJson(
  env: Env,
  kind: Kind,
): Promise<{ info: ActiveInfo; json: unknown }> {
  const e = await entryFor(env, kind);
  return { info: e.info, json: e.json };
}

/** Drops the in-memory cache (after activation in this isolate). */
export function invalidateActiveModels(): void {
  cache.clear();
}
