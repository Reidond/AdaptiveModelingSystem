/**
 * Model registry and training API (M3b):
 *   GET  /api/models                 registry (R2/D1 versions + bundled smoke models)
 *   GET  /api/models/active          active model per kind (R2 version or bundled)
 *   GET  /api/models/:id             metrics, curves, card
 *   POST /api/models/:id/activate    (admin) make a version the active one
 *   POST /api/models/train           (admin) start a TrainingWorkflow run
 *   POST /api/models/predict         ML Predictor forecast with the active model
 *   GET  /api/training/:runId        Workflow status + progress
 * Admin endpoints need `Authorization: Bearer <ADMIN_TOKEN>`; public users cannot start training.
 */
import {
  BUNDLED_MODELS,
  buildProblemModel,
  HeuristicMLPredictor,
  resolveStrategy,
  StrategyRequestSchema,
  validateProblemSpec,
} from "@ams/core";
import { Hono } from "hono";
import { z } from "zod";
import { errorBody } from "../errors.ts";
import {
  activeModelJson,
  invalidateActiveModels,
  loadActiveModels,
} from "../training/active-models.ts";
import { runTrainingJob, type TrainingJob } from "../training/jobs.ts";
import {
  activateModel,
  activationRefusal,
  activeRow,
  getJsonOrNull,
  getModelRow,
  listModels,
  type ModelRow,
  type Progress,
  runPrefix,
} from "../training/store.ts";
import type { TrainingParams } from "../training/workflow.ts";

type App = { Bindings: Env };

/** Constant-time comparison of two strings (hash both, compare bytes). */
async function safeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= (x[i] as number) ^ (y[i] as number);
  return diff === 0;
}

/** `null` when authorised, else the error response. */
async function adminError(c: {
  env: Env;
  req: { header(name: string): string | undefined };
  json: (b: unknown, s: 401 | 503) => Response;
}): Promise<Response | null> {
  const token = c.env.ADMIN_TOKEN;
  if (!token)
    return c.json(
      errorBody("admin_disabled", "ADMIN_TOKEN is not configured on this deployment"),
      503,
    );
  const header = c.req.header("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!given || !(await safeEqual(given, token))) {
    return c.json(errorBody("unauthorized", "Admin token required (Authorization: Bearer …)"), 401);
  }
  return null;
}

const TrainBody = z.object({
  model: z.enum(["predictor", "ppo", "cost", "depth-sweep", "all"]).default("all"),
  profile: z.enum(["smoke", "full"]).default("smoke"),
  seed: z
    .number()
    .int()
    .min(0)
    .max(2 ** 31)
    .default(1),
  source: z.enum(["synthetic", "kb", "both"]).default("synthetic"),
  /** Activate the registered models; a Δx policy only if it beat the heuristic on the confirm split. */
  activate: z.boolean().default(true),
  /** PPO only: tasks of the confirm split (0–48) scored for the activation gate; default per profile. */
  confirmTasks: z.number().int().min(0).max(48).optional(),
});

/**
 * The bundled smoke depth-sweep report shaped like a registry model (what the training Workflow registers
 * for a trained sweep: metrics `bestDepth`/`samples`, curve `testLoss` per depth), so the ML/RL page
 * shows fig 4.5 before any full training run.
 */
function depthSweepAsModel(report: unknown) {
  const r = report as {
    profile?: string;
    samples: number;
    width: number;
    notes?: string[];
    bestDepth?: number;
    rows: { hiddenLayers: number; testLoss: number }[];
  };
  const best = r.rows.reduce(
    (b, x) => (x.testLoss < b.testLoss ? x : b),
    r.rows[0] ?? {
      hiddenLayers: 0,
      testLoss: 0,
    },
  );
  return {
    name: "depth-sweep",
    training: {
      profile: r.profile,
      metrics: { bestDepth: r.bestDepth ?? best.hiddenLayers, samples: r.samples },
      curves: { testLoss: r.rows.map((x) => x.testLoss) },
      hyperparameters: { width: r.width, depths: r.rows.map((x) => x.hiddenLayers) },
      notes: r.notes ?? [],
    },
  };
}

const BUNDLED_KINDS = [
  ["mlp-predictor", "predictor", BUNDLED_MODELS.predictor],
  ["rl-policy", "policy", BUNDLED_MODELS.policy],
  ["scheduler-cost", "cost", BUNDLED_MODELS.cost],
  ["depth-sweep", "depth-sweep", depthSweepAsModel(BUNDLED_MODELS.depthSweep)],
] as const;

function bundledEntry(kind: string, key: string, json: unknown, active: boolean) {
  const m = json as {
    name?: string;
    training?: { metrics?: Record<string, number>; profile?: string };
  };
  return {
    id: `bundled:${key}`,
    kind,
    name: m.name ?? key,
    version: "bundled",
    source: "bundled" as const,
    active,
    status: "ready",
    metrics: m.training?.metrics ?? {},
    createdAt: null,
  };
}

function publicRow(r: ModelRow) {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    version: r.version,
    source: "r2" as const,
    active: r.active,
    status: r.status,
    metrics: r.metrics ?? {},
    trainingRunId: r.trainingRunId,
    createdAt: r.createdAt,
  };
}

export const models = new Hono<App>();

models.get("/", async (c) => {
  const kind = c.req.query("kind");
  const rows = await listModels(c.env, kind);
  const activeKinds = new Set(
    rows.filter((r) => r.active && r.status === "ready").map((r) => r.kind),
  );
  const bundled = BUNDLED_KINDS.filter(([k]) => !kind || k === kind).map(([k, key, json]) =>
    bundledEntry(k, key, json, !activeKinds.has(k)),
  );
  c.header("Cache-Control", "no-store");
  return c.json({ models: [...rows.map(publicRow), ...bundled] });
});

models.get("/active", async (c) => {
  const { info } = await loadActiveModels(c.env);
  c.header("Cache-Control", "no-store");
  return c.json({ active: info });
});

models.post("/train", async (c) => {
  const denied = await adminError(c);
  if (denied) return denied;
  let body: unknown = {};
  try {
    const text = await c.req.text();
    if (text.trim()) body = JSON.parse(text);
  } catch {
    return c.json(errorBody("invalid_json", "Request body must be valid JSON"), 400);
  }
  const parsed = TrainBody.safeParse(body);
  if (!parsed.success) {
    return c.json(
      errorBody(
        "validation_error",
        `${parsed.error.issues.length} validation issue(s)`,
        parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          code: i.code,
          message: i.message,
        })),
      ),
      400,
    );
  }
  const params: TrainingParams = parsed.data;
  const runId = `train-${crypto.randomUUID()}`;
  const workflow = c.env.TRAINING as unknown as Workflow<TrainingParams>;
  const instance = await workflow.create({ id: runId, params });
  return c.json({ runId: instance.id, params, statusUrl: `/api/training/${instance.id}` }, 202);
});

models.post("/predict", async (c) => {
  let body: { spec?: unknown; strategy?: unknown };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json(errorBody("invalid_json", "Request body must be valid JSON"), 400);
  }
  const v = validateProblemSpec(body.spec);
  if (!v.valid) {
    return c.json(
      errorBody("validation_error", `${v.issues.length} validation issue(s)`, v.issues),
      400,
    );
  }
  const spec = v.spec;
  const model = buildProblemModel(spec);
  const request = StrategyRequestSchema.safeParse(body.strategy ?? {});
  if (!request.success) {
    return c.json(
      errorBody(
        "validation_error",
        `${request.error.issues.length} validation issue(s)`,
        request.error.issues.map((i) => ({
          path: i.path.join("."),
          code: i.code,
          message: i.message,
        })),
      ),
      400,
    );
  }
  // The same (strategy, features) construction as dataset generation and `ams predict`.
  const { strategy, features } = resolveStrategy(model, spec.tolerance, request.data);
  const { predictor, info } = await loadActiveModels(c.env);
  c.header("Cache-Control", "no-store");
  return c.json({
    problem: spec.problem,
    strategy,
    features,
    forecast: predictor.predict(features, strategy),
    heuristicForecast: new HeuristicMLPredictor().predict(features, strategy),
    model: info.predictor,
    warnings: [info.predictor.warning, predictor.warning].filter(Boolean),
  });
});

models.get("/:id", async (c) => {
  const id = decodeURIComponent(c.req.param("id"));
  if (id.startsWith("bundled:")) {
    const hit = BUNDLED_KINDS.find(([, key]) => `bundled:${key}` === id);
    if (!hit) return c.json(errorBody("not_found", `No model ${id}`), 404);
    const [kind, key, json] = hit;
    const activeKinds = await activeRow(c.env, kind);
    const f = json as {
      training?: { curves?: Record<string, number[]>; hyperparameters?: unknown; notes?: string[] };
      networks?: Record<string, { sizes: number[] }>;
    };
    return c.json({
      ...bundledEntry(kind, key, json, !activeKinds),
      curves: f.training?.curves ?? {},
      card: {
        hyperparameters: f.training?.hyperparameters ?? {},
        notes: f.training?.notes ?? [],
        networks: f.networks ?? {},
      },
    });
  }
  const row = await getModelRow(c.env, id);
  if (!row) return c.json(errorBody("not_found", `No model ${id}`), 404);
  let curves = row.curves;
  if (!curves && row.blobKey) {
    const blob = await getJsonOrNull<{ training?: { curves?: Record<string, number[]> } }>(
      c.env,
      row.blobKey,
    );
    curves = blob?.training?.curves ?? null;
  }
  c.header("Cache-Control", "no-store");
  return c.json({
    ...publicRow(row),
    card: row.card ?? {},
    curves: curves ?? {},
    blobKey: row.blobKey,
  });
});

models.post("/:id/activate", async (c) => {
  const denied = await adminError(c);
  if (denied) return denied;
  const id = decodeURIComponent(c.req.param("id"));
  let force = false;
  try {
    const text = await c.req.text();
    if (text.trim()) force = (JSON.parse(text) as { force?: unknown }).force === true;
  } catch {
    return c.json(errorBody("invalid_json", "Request body must be valid JSON"), 400);
  }
  const existing = await getModelRow(c.env, id);
  if (existing?.status === "ready" && !force) {
    const refusal = activationRefusal(existing.kind, existing.metrics);
    if (refusal) {
      return c.json(
        errorBody(
          "not_beating_heuristic",
          `${refusal}; send {"force": true} to activate it anyway`,
        ),
        409,
      );
    }
  }
  const row = await activateModel(c.env, id);
  if (!row) return c.json(errorBody("not_found", `No ready model ${id}`), 404);
  invalidateActiveModels();
  return c.json({ id: row.id, kind: row.kind, version: row.version, active: true });
});

/** `/api/training/:runId` — Workflow status plus the progress file written by the steps. */
export const training = new Hono<App>().get("/:runId", async (c) => {
  const runId = c.req.param("runId");
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(runId)) {
    return c.json(errorBody("invalid_run_id", "Malformed run id"), 400);
  }
  const workflow = c.env.TRAINING as unknown as Workflow<TrainingParams>;
  let status: InstanceStatus;
  try {
    status = await (await workflow.get(runId)).status();
  } catch {
    return c.json(errorBody("not_found", `No training run ${runId}`), 404);
  }
  const progress = await getJsonOrNull<Progress>(c.env, `${runPrefix(runId)}/progress.json`);
  c.header("Cache-Control", "no-store");
  return c.json({
    runId,
    status: status.status,
    error: status.error ?? null,
    output: status.output ?? null,
    progress,
  });
});

export { activeModelJson };

/**
 * `POST /api/internal/training/job` — executes one fan-out job of the TrainingWorkflow in its own
 * Worker invocation (admin token required; called by the Workflow through the Worker's own entrypoint).
 */
export const internal = new Hono<App>().post("/training/job", async (c) => {
  const denied = await adminError(c);
  if (denied) return denied;
  const job = (await c.req.json()) as TrainingJob;
  return c.json(await runTrainingJob(c.env, job));
});
