/**
 * Black-box tests of the model registry and the training Workflow through the HTTP API of a running
 * Worker (local `cf dev`, or `E2E_BASE_URL` + `E2E_ADMIN_TOKEN`). The admin token of the local
 * Worker is a random secret written to the git-ignored `apps/web/.dev.vars` by the global setup.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, inject, it } from "vitest";
import { amsJsonAsync } from "./ams-cli.ts";
import type { Json } from "./helpers.ts";
import { api, createRun, SMALL, waitForRun as waitForPlatformRun } from "./platform-helpers.ts";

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
      "depth-sweep",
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

  it("serves the bundled depth sweep (fig 4.5) like a trained one: bestDepth metric and a testLoss curve", async () => {
    const { res, json } = await call("GET", "/api/models/bundled:depth-sweep");
    expect(res.status).toBe(200);
    expect(json.kind).toBe("depth-sweep");
    expect(json.metrics.bestDepth).toBeGreaterThanOrEqual(1);
    expect(json.curves.testLoss.length).toBeGreaterThanOrEqual(2);
    expect(json.curves.testLoss.every((x: number) => Number.isFinite(x) && x > 0)).toBe(true);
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
    // Activation is gated: `activate: true` activates a policy only if it beat the heuristic on the
    // held-out confirm split (whether it does is a result, not an assertion).
    expect([0, 1]).toContain(policy?.metrics.beatsHeuristic);
    expect(policy?.active).toBe(policy?.metrics.beatsHeuristic === 1);
    const pd = (await call("GET", `/api/models/${policy?.id}`)).json;
    for (const c of ["trainReturn", "entropy", "valueLoss"])
      expect(pd.curves[c].length).toBeGreaterThan(1);
    // M3e: checkpoints scored on the held-out validation split, the shipped one chosen on it, and a
    // paired held-out *test* report with CIs — whether it wins is a result, not an assertion.
    expect(pd.curves.valReward.length).toBeGreaterThan(2);
    const pm = policy?.metrics ?? {};
    expect(pm.heldOutTasks).toBeGreaterThan(1);
    expect(pm.heldOutDeltaCiLo).toBeLessThanOrEqual(pm.heldOutDeltaReward);
    expect(pm.heldOutDeltaCiHi).toBeGreaterThanOrEqual(pm.heldOutDeltaReward);
    expect([0, 1]).toContain(pm.beatsHeuristic);
    expect(pm.validationReward).toBeLessThan(0);
    expect(pm.confirmTasks).toBeGreaterThan(1);
    expect(pm.beatsHeuristic).toBe(pm.confirmDeltaCiLo > 0 ? 1 : 0);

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
    // The Workflow and `ams train ppo` are the same computation: same seed and profile → same model.
    const dir = mkdtempSync(path.join(tmpdir(), "ams-parity-"));
    await amsJsonAsync(["train", "ppo", "--profile", "smoke", "--seed", "3", "--out", dir]);
    const cli = JSON.parse(readFileSync(path.join(dir, "policy.json"), "utf8"));
    for (const k of [
      "bcAccuracy",
      "residualMargin",
      "selectedIteration",
      "validationReward",
      "heldOutPolicyReward",
      "heldOutHeuristicReward",
      "heldOutDeltaReward",
      "confirmPolicyReward",
      "confirmDeltaReward",
      "beatsHeuristic",
      "policyMeanReward",
      "episodes",
      "cellDecisions",
    ]) {
      expect(pm[k], k).toBeCloseTo(cli.training.metrics[k], 8);
    }
    for (const c of ["valReward", "valDelta", "trainReturn", "klRef"]) {
      expect(pd.curves[c].length, c).toBe(cli.training.curves[c].length);
      pd.curves[c].forEach((v: number, i: number) => {
        expect(v, `${c}[${i}]`).toBeCloseTo(cli.training.curves[c][i], 8);
      });
    }
  }, 2_700_000);
});

describe.skipIf(!adminToken)("registry integrity and resilience", () => {
  async function train(model: string, extra: Json = {}) {
    const { res, json } = await call("POST", "/api/models/train", {
      body: { model, profile: "smoke", ...extra },
      token: adminToken,
    });
    expect(res.status).toBe(202);
    return json.runId as string;
  }

  async function registered(runId: string): Promise<Json> {
    const { json } = await call("GET", "/api/models?kind=scheduler-cost");
    const m = json.models.find((x: Json) => x.trainingRunId === runId);
    expect(m, `run ${runId} registered a model`).toBeTruthy();
    return (await call("GET", `/api/models/${m.id}`)).json;
  }

  it("two runs started together get distinct versions and blobs (no overwriting)", async () => {
    const [a, b] = await Promise.all([
      train("cost", { seed: 11, activate: false }),
      train("cost", { seed: 12, activate: false }),
    ]);
    expect((await waitForRun(a, 600_000)).status).toBe("complete");
    expect((await waitForRun(b, 600_000)).status).toBe("complete");
    const [ma, mb] = [await registered(a), await registered(b)];
    expect(ma.version).not.toBe(mb.version);
    expect(ma.blobKey).not.toBe(mb.blobKey);
    // Different seeds → different data → each row keeps its own metrics.
    expect(ma.metrics.bestValLoss).not.toBe(mb.metrics.bestValLoss);
    expect(ma.active).toBe(false);
    expect(mb.active).toBe(false);
  }, 1_300_000);

  // Corrupting an R2 object needs the local simulator state: only against the local `cf dev`.
  it.skipIf(!!process.env.E2E_BASE_URL)(
    "a corrupted active R2 blob falls back to the bundled model with a warning; other kinds keep working",
    async () => {
      const id = await train("cost", { seed: 13, activate: true });
      expect((await waitForRun(id, 600_000)).status).toBe("complete");
      const model = await registered(id);
      // Corrupt the blob before the Worker has loaded this version (blobs are immutable per version, so a
      // loaded version stays cached; the read-failure path is what is under test).

      const bad = path.join(mkdtempSync(path.join(tmpdir(), "ams-bad-")), "bad.json");
      writeFileSync(bad, '{"format":"ams-model","version":1,');
      execFileSync(
        "pnpm",
        [
          "--filter",
          "@ams/web",
          "exec",
          "cf",
          "r2",
          "objects",
          "put",
          model.blobKey,
          "--bucket-name",
          "ams-production",
          "--local",
          "--file",
          bad,
        ],
        { cwd: path.resolve(import.meta.dirname, ".."), stdio: "pipe" },
      );

      const deadline = Date.now() + 20_000;
      let info: Json = {};
      while (Date.now() < deadline) {
        info = (await call("GET", "/api/models/active")).json.active.cost;
        if (info.source === "bundled") break;
        await sleep(1000);
      }
      expect(info.source).toBe("bundled");
      expect(String(info.warning)).toMatch(/bundled/);
      // The healthy kinds are unaffected and inference still works.
      const { res, json } = await call("POST", "/api/models/predict", {
        body: { spec: { problem: "P3", params: { profile: "A" } } },
      });
      expect(res.status).toBe(200);
      expect(json.forecast.source).toBe("ml");
    },
    1_300_000,
  );
});

describe("learned models in the run path (M3a ↔ M3b)", () => {
  const runP3 = async (extra: Json = {}) => {
    // ε = 0.3 is met by the baseline probe (FDM), so the run ends on a method the ML predictor
    // covers: with a looser loop the Decision Engine may switch to FEM (heuristic predictor only,
    // M2c), whose KB record is — by design — not a predictor sample.
    const spec = { ...SMALL.P3?.spec, tolerance: 0.3, ...extra };
    const created = await createRun(spec, { execution: "edge", maxIterations: 3 });
    expect(created.status).toBe(202);
    const id = created.json.id as string;
    const run = await waitForPlatformRun(id, 180_000);
    expect(run.status).toBe("succeeded");
    const rows = (await api("GET", `/api/runs/${id}/iterations`)).json as Json;
    const list: Json[] = Array.isArray(rows) ? rows : rows.iterations;
    expect(list.length).toBeGreaterThan(0);
    return { id, rows: list };
  };

  it("records which learned models (kind@version, or heuristic) drove every iteration and the KB record", async () => {
    const { id, rows } = await runP3();
    const models = rows[0]?.models as Record<string, string>;
    expect(models.predictor).toMatch(/^(mlp-predictor@.+|heuristic)$/);
    expect(models.costModel).toMatch(/^(scheduler-cost@.+|heuristic)$/);
    // The policy never beats the heuristic (docs/ML.md): the controller is the heuristic unless a
    // policy version was activated explicitly.
    expect(models.controller).toMatch(/^(rl-policy@.+|heuristic)$/);
    for (const r of rows)
      expect((r.models as Record<string, string>).predictor).toBe(models.predictor);
    const kb = (await api("GET", `/api/kb/kb-${id}`)).json as Json;
    expect(kb.record.result.models).toEqual(models);
  }, 300_000);

  it.skipIf(!adminToken)(
    "activation is gated on the confirm split (409 unless forced); a forced policy drives P3 adaptive subtasks, and a finished run's KB record feeds a smoke retrain",
    async () => {
      // Train a smoke policy with `activate: true` and one confirm task (no confidence interval, so
      // `beatsHeuristic` is 0 whatever the policy does): the activation gate must hold it back.
      const { json: started } = await call("POST", "/api/models/train", {
        body: { model: "ppo", profile: "smoke", seed: 21, activate: true, confirmTasks: 1 },
        token: adminToken,
      });
      expect((await waitForRun(started.runId, 900_000)).status).toBe("complete");
      const { json: all } = await call("GET", "/api/models?kind=rl-policy");
      const policy = all.models.find((m: Json) => m.trainingRunId === started.runId);
      expect(policy.metrics.confirmTasks).toBe(1);
      expect(policy.metrics.beatsHeuristic).toBe(0);
      // registered and ready, but `activate: true` did not activate it
      expect(policy.active).toBe(false);
      expect(policy.status).toBe("ready");
      const before = (await call("GET", "/api/models/active")).json.active.policy.id;
      expect(before).not.toBe(policy.id);

      // the admin endpoint refuses it with a clear error, also with an explicit `force: false` …
      const refused = await call("POST", `/api/models/${policy.id}/activate`, {
        token: adminToken,
      });
      expect(refused.res.status).toBe(409);
      expect(refused.json.error.code).toBe("not_beating_heuristic");
      expect(refused.json.error.message).toMatch(/force/);
      const no = await call("POST", `/api/models/${policy.id}/activate`, {
        token: adminToken,
        body: { force: false },
      });
      expect(no.res.status).toBe(409);
      expect((await call("GET", "/api/models/active")).json.active.policy.id).toBe(before);
      // … the token is still required, with or without force …
      expect(
        (await call("POST", `/api/models/${policy.id}/activate`, { body: { force: true } })).res
          .status,
      ).toBe(401);
      // … and `force: true` is the explicit override.
      const forced = await call("POST", `/api/models/${policy.id}/activate`, {
        token: adminToken,
        body: { force: true },
      });
      expect(forced.res.status).toBe(200);
      expect(forced.json).toMatchObject({ id: policy.id, kind: "rl-policy", active: true });
      await expectActive("policy", policy.id);

      const { id, rows } = await runP3();
      // The base-tier task (C < C₁) runs no AdaptiveFDM subtask: the active policy steered nothing,
      // so no row credits it.
      for (const r of rows) {
        expect(r.methodMix.AdaptiveFDM).toBeUndefined();
        expect(r.models.controller).toBe("heuristic");
      }
      // On the adaptive tier the AdaptiveFDM rows are steered by the policy and credit it; the
      // classic baseline probe (iteration 0) does not, and the KB record follows its final row.
      const adaptive = await runP3({
        tolerance: 0.1,
        featureOverrides: { nu: 0.5, H: 0.5, coupling: 0.5 },
      });
      const steered = adaptive.rows.filter((r) => (r.methodMix?.AdaptiveFDM ?? 0) > 0);
      expect(steered.length).toBeGreaterThan(0);
      for (const r of adaptive.rows) {
        if (r.status !== "ok") continue;
        const usedPolicy = (r.methodMix.AdaptiveFDM ?? 0) > 0;
        expect(r.models.controller).toBe(usedPolicy ? `rl-policy@${policy.version}` : "heuristic");
      }
      const lastOk = [...adaptive.rows].reverse().find((r) => r.status === "ok");
      const adaptiveKb = (await api("GET", `/api/kb/kb-${adaptive.id}`)).json.record;
      expect(adaptiveKb.result.models).toEqual(lastOk?.models);

      // KB retraining: the run's KB record `kb-<id>` joins the synthetic samples (same seed → +records).
      const train = async (source: string) => {
        const r = await call("POST", "/api/models/train", {
          body: { model: "predictor", profile: "smoke", seed: 22, source, activate: false },
          token: adminToken,
        });
        expect(r.res.status).toBe(202);
        const status = await waitForRun(r.json.runId, 900_000);
        expect(status.status, JSON.stringify(status).slice(0, 600)).toBe("complete");
        const list = (await call("GET", "/api/models?kind=mlp-predictor")).json.models;
        const m = list.find((x: Json) => x.trainingRunId === r.json.runId);
        return (await call("GET", `/api/models/${m.id}`)).json;
      };
      const synthetic = await train("synthetic");
      const both = await train("both");
      expect(both.card.samples).toBeGreaterThan(synthetic.card.samples);
      expect(both.card.source).toBe("both");
      expect(id).toBeTruthy();
      const real = (await api("GET", `/api/kb/kb-${id}`)).json.record;
      expect(real.result.simulated).toBe(false);

      // Demo (simulated) runs are modelled numbers: their KB records are flagged and never train models.
      const demo = await createRun(SMALL.P3?.spec, {
        execution: "edge",
        solver: "demo",
        maxIterations: 2,
      });
      expect(demo.status).toBe(202);
      expect((await waitForPlatformRun(demo.json.id, 180_000)).status).toBe("succeeded");
      const demoRecord = (await api("GET", `/api/kb/kb-${demo.json.id}`)).json.record;
      expect(demoRecord.result.simulated).toBe(true);
      const bothAfter = await train("both");
      expect(bothAfter.card.samples).toBe(both.card.samples);
    },
    2_400_000,
  );
});
