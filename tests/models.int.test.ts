/**
 * Black-box tests of the model registry and the training Workflow through the HTTP API of a running
 * Worker (local `cf dev`, or `E2E_BASE_URL` + `E2E_ADMIN_TOKEN`). The admin token of the local
 * Worker is a random secret written to the git-ignored `apps/web/.dev.vars` by the global setup.
 */
import { describe, expect, inject, it } from "vitest";
import type { Json } from "./helpers.ts";

const base = inject("baseUrl");
const adminToken = inject("adminToken");

async function call(
  method: "GET" | "POST",
  pathname: string,
  opts: { body?: unknown; token?: string } = {},
) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      ...(opts.body === undefined ? {} : { "content-type": "application/json" }),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  return { res, json: (await res.json()) as Json };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The Worker caches the active model for a few seconds: poll until `/api/models/active` shows `id`. */
async function expectActive(
  kind: "predictor" | "policy" | "cost",
  id: string | undefined,
): Promise<void> {
  const deadline = Date.now() + 20_000;
  let seen = "";
  while (Date.now() < deadline) {
    seen = (await call("GET", "/api/models/active")).json.active[kind].id;
    if (seen === id) return;
    await sleep(1000);
  }
  expect(seen).toBe(id);
}

async function waitForRun(runId: string, timeoutMs: number): Promise<Json> {
  const deadline = Date.now() + timeoutMs;
  let last: Json = {};
  while (Date.now() < deadline) {
    last = (await call("GET", `/api/training/${runId}`)).json;
    if (last.status === "complete" || last.status === "errored" || last.status === "terminated") {
      return last;
    }
    await sleep(2000);
  }
  throw new Error(
    `run ${runId} did not finish in ${timeoutMs} ms: ${JSON.stringify(last).slice(0, 600)}`,
  );
}

describe("model registry (public)", () => {
  it("lists the bundled smoke models and reports an active model per kind", async () => {
    const { res, json } = await call("GET", "/api/models");
    expect(res.status).toBe(200);
    const bundled = json.models.filter((m: Json) => m.source === "bundled");
    expect(bundled.map((m: Json) => m.kind).sort()).toEqual([
      "mlp-predictor",
      "rl-policy",
      "scheduler-cost",
    ]);
    const active = (await call("GET", "/api/models/active")).json.active;
    for (const k of ["predictor", "policy", "cost"]) expect(active[k].version).toBeTruthy();
  });

  it("returns metrics and curves of a bundled model, 404 for unknown ids", async () => {
    const { res, json } = await call("GET", "/api/models/bundled:policy");
    expect(res.status).toBe(200);
    expect(json.curves.entropy.length).toBeGreaterThan(0);
    expect(json.metrics.cellDecisions).toBeGreaterThan(0);
    expect((await call("GET", "/api/models/nope")).res.status).toBe(404);
    expect((await call("GET", "/api/training/does-not-exist")).res.status).toBe(404);
  });

  it("runs ML Predictor inference inside the Worker (/api/models/predict)", async () => {
    const { res, json } = await call("POST", "/api/models/predict", {
      body: {
        spec: { problem: "P3", params: { profile: "A" } },
        strategy: { method: "AdaptiveFDM", hMin: 0.0005, hMax: 0.004 },
      },
    });
    expect(res.status).toBe(200);
    expect(json.forecast.source).toBe("ml");
    for (const k of ["timeMs", "error", "nodes"]) {
      expect(Number.isFinite(json.forecast[k]) && json.forecast[k] > 0).toBe(true);
    }
    expect(json.heuristicForecast.source).toBe("heuristic");
    expect(
      (await call("POST", "/api/models/predict", { body: { spec: { problem: "P9" } } })).res.status,
    ).toBe(400);
  });
});

describe("admin endpoints are protected", () => {
  it("POST /api/models/train without a token → 401", async () => {
    const { res, json } = await call("POST", "/api/models/train", { body: { model: "cost" } });
    expect(res.status).toBe(adminToken ? 401 : 503);
    expect(json.error.code).toMatch(/unauthorized|admin_disabled/);
  });

  it("wrong token → 401; activation without a token → 401", async () => {
    if (!adminToken) return;
    expect((await call("POST", "/api/models/train", { body: {}, token: "wrong" })).res.status).toBe(
      401,
    );
    expect((await call("POST", "/api/models/x/activate")).res.status).toBe(401);
  });

  it.skipIf(!adminToken)("validates the training request", async () => {
    const bad = await call("POST", "/api/models/train", {
      body: { model: "gpt" },
      token: adminToken,
    });
    expect(bad.res.status).toBe(400);
    expect(bad.json.error.code).toBe("validation_error");
    expect((await call("POST", "/api/models/x/activate", { token: adminToken })).res.status).toBe(
      404,
    );
  });
});

describe.skipIf(!adminToken)("TrainingWorkflow (smoke)", () => {
  async function train(model: string, extra: Json = {}) {
    const { res, json } = await call("POST", "/api/models/train", {
      body: { model, profile: "smoke", seed: 3, ...extra },
      token: adminToken,
    });
    expect(res.status).toBe(202);
    expect(json.runId).toMatch(/^train-/);
    return json.runId as string;
  }

  async function modelsOf(runId: string): Promise<Json[]> {
    const { json } = await call("GET", "/api/models");
    return json.models.filter((m: Json) => m.trainingRunId === runId);
  }

  it("cost model: runs to completion, registers an R2 version and makes it active; activation switches versions", async () => {
    const first = await train("cost");
    const status = await waitForRun(first, 600_000);
    expect(status.status, JSON.stringify(status)).toBe("complete");
    const [m1] = await modelsOf(first);
    expect(m1?.kind).toBe("scheduler-cost");
    expect(m1?.active).toBe(true);
    expect(m1?.metrics.testR2_workOverEstimate).toBeGreaterThan(0.5);
    const detail = (await call("GET", `/api/models/${m1?.id}`)).json;
    expect(detail.curves.val.length).toBeGreaterThan(3);
    await expectActive("cost", m1?.id);

    // A second run with activate:false is registered but not active; admin activation switches.
    const second = await train("cost", { activate: false, seed: 4 });
    expect((await waitForRun(second, 600_000)).status).toBe("complete");
    const [m2] = await modelsOf(second);
    expect(m2?.active).toBe(false);
    expect(
      (await call("POST", `/api/models/${m2?.id}/activate`, { token: adminToken })).res.status,
    ).toBe(200);
    const all = (await call("GET", "/api/models?kind=scheduler-cost")).json.models;
    expect(all.find((m: Json) => m.id === m2?.id).active).toBe(true);
    expect(all.find((m: Json) => m.id === m1?.id).active).toBe(false);
    await expectActive("cost", m2?.id);
  }, 1_300_000);

  it("predictor + PPO + depth sweep: complete, registered, active, used by the Worker", async () => {
    const runs = {
      predictor: await train("predictor"),
      ppo: await train("ppo"),
      sweep: await train("depth-sweep"),
    };
    for (const [name, id] of Object.entries(runs)) {
      const status = await waitForRun(id, 1_200_000);
      expect(status.status, `${name}: ${JSON.stringify(status).slice(0, 800)}`).toBe("complete");
      expect(status.progress.stage).toBe("done");
      // Fan-out batches (solver-run data, PPO rollouts) run in their own Worker invocations.
      if (name !== "sweep") expect(status.output.dispatch.self).toBeGreaterThan(0);
      expect(status.output.dispatch.inline).toBe(0);
    }
    const [pred] = await modelsOf(runs.predictor);
    expect(pred?.kind).toBe("mlp-predictor");
    expect(pred?.active).toBe(true);
    expect(pred?.metrics.testR2_timeMs).toBeGreaterThan(0.5);

    const [policy] = await modelsOf(runs.ppo);
    expect(policy?.kind).toBe("rl-policy");
    expect(policy?.active).toBe(true);
    const pd = (await call("GET", `/api/models/${policy?.id}`)).json;
    for (const c of ["trainReturn", "entropy", "valueLoss"])
      expect(pd.curves[c].length).toBeGreaterThan(1);

    const [sweep] = await modelsOf(runs.sweep);
    expect(sweep?.kind).toBe("depth-sweep");
    expect(sweep?.metrics.bestDepth).toBeGreaterThanOrEqual(1);

    // The Worker now serves forecasts from the new R2 version (it re-checks the active pointer every few seconds).
    const deadline = Date.now() + 20_000;
    let json: Json = {};
    while (Date.now() < deadline) {
      json = (
        await call("POST", "/api/models/predict", {
          body: {
            spec: { problem: "P3", params: { profile: "B" } },
            strategy: { method: "FDM", hMult: 8 },
          },
        })
      ).json;
      if (json.model?.version === pred?.version) break;
      await sleep(1000);
    }
    expect(json.forecast.source).toBe("ml");
    expect(json.model.source).toBe("r2");
    expect(json.model.version).toBe(pred?.version);
  }, 2_700_000);
});
