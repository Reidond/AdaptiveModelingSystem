/**
 * Black-box tests of the ML/RL surface of the `ams` CLI (M3b): smoke training of every model kind,
 * `ams predict`, the PPO policy on P3 A–D (`ams experiment t4.3 --controller rl`), the learned
 * scheduler cost model (`ams scaling … --cost-model`), the depth sweep and the heuristic fallbacks.
 * The CLI is spawned as a process; nothing imports product code. Budgets are generous: assertions
 * are on work-based quantities (node-steps, simulated speedups, errors), never on wall-clock speed.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ams, amsJson, tmpJson } from "./ams-cli.ts";
import type { Json } from "./helpers.ts";

const out = mkdtempSync(path.join(tmpdir(), "ams-ml-"));
const file = (name: string): string => path.join(out, name);
const readJson = (name: string): Json => JSON.parse(readFileSync(file(name), "utf8"));

/** Wall-clock budgets (generous: shared CI runners are slow and noisy). */
const BUDGET_MS = 240_000;

const trained: Record<string, Json> = {};

/** Reads an `ams-dataset` JSON written by `--dump-dataset`: named float32 columns. */
function readDataset(name: string): {
  n: number;
  x: Record<string, number[]>;
  y: Record<string, number[]>;
} {
  const j = readJson(name);
  const decode = (b64: string): Float32Array =>
    new Float32Array(new Uint8Array(Buffer.from(b64, "base64")).buffer);
  const split = (flat: Float32Array, names: string[]): Record<string, number[]> =>
    Object.fromEntries(
      names.map((c, k) => [
        c,
        Array.from({ length: j.n }, (_, i) => flat[i * names.length + k] as number),
      ]),
    );
  return { n: j.n, x: split(decode(j.x), j.inputNames), y: split(decode(j.y), j.outputNames) };
}

beforeAll(() => {
  for (const kind of ["predictor", "cost", "ppo", "depth-sweep"]) {
    const t0 = Date.now();
    const dump = kind === "predictor" ? ["--dump-dataset", file("predictor-dataset.json")] : [];
    const r = amsJson(["train", kind, "--profile", "smoke", "--seed", "1", "--out", out, ...dump]);
    r.wallMs = Date.now() - t0;
    trained[kind] = r;
  }
}, 600_000);

function expectValidModel(json: Json, kind: string): void {
  expect(json.format).toBe("ams-model");
  expect(json.version).toBe(1);
  expect(json.kind).toBe(kind);
  expect(JSON.stringify(json).length).toBeLessThan(1_000_000);
  for (const net of Object.values(json.networks) as Json[]) {
    expect(net.count).toBeGreaterThan(0);
    // float32 base64 payload: 4 bytes per weight.
    expect(Buffer.from(net.weights, "base64").length).toBe(net.count * 4);
    const w = new Float32Array(new Uint8Array(Buffer.from(net.weights, "base64")).buffer);
    expect(Array.from(w).every(Number.isFinite)).toBe(true);
  }
  expect(Object.keys(json.training.metrics).length).toBeGreaterThan(0);
  for (const v of Object.values(json.training.metrics) as number[]) {
    expect(Number.isFinite(v)).toBe(true);
  }
}

describe("ams train — smoke profile", () => {
  it("predictor: finishes within the budget and writes a valid model with held-out metrics", () => {
    expect(trained.predictor.wallMs).toBeLessThan(BUDGET_MS);
    const m = readJson("predictor.json");
    expectValidModel(m, "mlp-predictor");
    expect(m.networks.main.sizes[0]).toBe(13);
    expect(m.networks.main.sizes.at(-1)).toBe(3);
    expect(m.preprocessing.outputs.names).toEqual(["timeMs", "error", "nodes"]);
    expect(m.training.samples).toBeGreaterThan(300);
    // The learned forecast explains most of the variance of time and nodes on held-out samples.
    expect(m.training.metrics.testR2_timeMs).toBeGreaterThan(0.8);
    expect(m.training.metrics.testR2_nodes).toBeGreaterThan(0.8);
    expect(m.training.curves.val.length).toBeGreaterThan(5);
  });

  it("predictor samples follow the inference convention: every sample carries τ, N is that of the nominal step", () => {
    const d = readDataset("predictor-dataset.json");
    expect(d.n).toBeGreaterThan(300);
    expect(d.x.hasTau?.every((v) => v === 1)).toBe(true);
    // P4's adaptive grid selection starts from the strategy's own grid (h = Lx/g0, g0 ∈ {8, 32}), not a fixed default.
    const p4Starts = new Set(
      (d.x.log10h as number[])
        .filter((_, i) => d.x.isAdaptive?.[i] === 1 && d.x.log2AdaptiveRange?.[i] === 0)
        .map((v) => Math.round(1 / 10 ** v)),
    );
    expect([...p4Starts].sort((a, b) => a - b)).toEqual([8, 32]);
    // Adaptive P1–P3 samples record hMin/hMax (their nominal step is hMax); P4's adaptive grid selection has none.
    const ranges = (d.x.log2AdaptiveRange as number[]).filter((v) => v > 0);
    expect(ranges.length).toBeGreaterThan(50);
  });

  it("predictor labels equal a production subtask run of the recorded strategy (ams subtask)", () => {
    const j = readJson("predictor-dataset.json");
    const runs = j.meta.diagnostics.runs as Array<{
      problem: string;
      spec: Json;
      method: string;
      params: Json;
    }>;
    const d = readDataset("predictor-dataset.json");
    expect(runs.length).toBe(d.n);
    // One uniform and one adaptive sample per problem P1–P4.
    const picked: number[] = [];
    for (const problem of ["P1", "P2", "P3", "P4"]) {
      for (const adaptive of [false, true]) {
        const i = runs.findIndex(
          (r) => r.problem === problem && (r.method === "AdaptiveFDM") === adaptive,
        );
        expect(i, `${problem} ${adaptive ? "adaptive" : "uniform"} sample`).toBeGreaterThanOrEqual(
          0,
        );
        picked.push(i);
      }
    }
    for (const i of picked) {
      const r = runs[i] as (typeof runs)[number];
      const out = amsJson([
        "subtask",
        tmpJson({
          spec: r.spec,
          method: r.method,
          params: r.params,
          subtask: { id: "S-0", method: r.method, params: r.params, cost: 0 },
        }),
      ]);
      // The label is what the production monitor consumes: scalars.nodes and scalars.error of the subtask.
      expect(Math.round(10 ** (d.y.nodes?.[i] as number)), `${r.problem} ${r.method} nodes`).toBe(
        out.scalars.nodes,
      );
      expect(Math.log10(out.scalars.error), `${r.problem} ${r.method} error`).toBeCloseTo(
        d.y.error?.[i] as number,
        4,
      );
    }
  });

  it("cost model: valid, and the correction ratio is learnable", () => {
    expect(trained.cost.wallMs).toBeLessThan(BUDGET_MS);
    const m = readJson("cost.json");
    expectValidModel(m, "scheduler-cost");
    expect(m.training.metrics.testR2_workOverEstimate).toBeGreaterThan(0.8);
  });

  it("ppo: valid actor + critic with logged reward / entropy / value-loss curves", () => {
    expect(trained.ppo.wallMs).toBeLessThan(BUDGET_MS);
    const m = readJson("policy.json");
    expectValidModel(m, "rl-policy");
    expect(Object.keys(m.networks).sort()).toEqual(["actor", "critic"]);
    expect(m.networks.actor.sizes.at(-1)).toBe(3);
    const c = m.training.curves;
    for (const name of ["trainReturn", "entropy", "valueLoss"]) {
      expect(c[name].length).toBe(m.training.iterations);
      expect(c[name].every(Number.isFinite)).toBe(true);
    }
    expect(m.training.metrics.cellDecisions).toBeGreaterThan(100_000);
  });

  it("depth sweep: one row per depth 1–10 with finite test errors", () => {
    expect(trained["depth-sweep"].wallMs).toBeLessThan(BUDGET_MS);
    const r = readJson("depth-sweep.json");
    expect(r.rows.map((x: Json) => x.hiddenLayers)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const row of r.rows) {
      expect(Number.isFinite(row.testLoss)).toBe(true);
      expect(row.params).toBeGreaterThan(0);
      expect(Object.values(row.testRmse as Record<string, number>).every(Number.isFinite)).toBe(
        true,
      );
    }
    expect(r.bestDepth).toBeGreaterThanOrEqual(1);
  });

  it("is deterministic: the same seed gives byte-identical models", () => {
    const a = mkdtempSync(path.join(tmpdir(), "ams-det-a-"));
    const b = mkdtempSync(path.join(tmpdir(), "ams-det-b-"));
    amsJson(["train", "cost", "--profile", "smoke", "--seed", "7", "--out", a]);
    amsJson(["train", "cost", "--profile", "smoke", "--seed", "7", "--out", b]);
    expect(readFileSync(path.join(a, "cost.json"), "utf8")).toBe(
      readFileSync(path.join(b, "cost.json"), "utf8"),
    );
  });

  it("rejects bad input with a usage error", () => {
    expect(ams(["train", "bogus"]).code).toBe(2);
    expect(ams(["train", "cost", "--profile", "huge"]).code).toBe(2);
  });
});

describe("retraining from knowledge-base records (ams train predictor --source kb|both)", () => {
  /** Parallel speed-up convention of the predictor (docs/ML.md): p/(1 + 0.04(p−1)), p = min(units, tasks of level). */
  const speedup = (units: number, tasks: number): number => {
    const p = Math.max(1, Math.min(units, tasks));
    return p / (1 + 0.04 * (p - 1));
  };
  const edge = (capacity: number) => [
    {
      id: "edge-cpu",
      kind: "edge-cpu",
      capacity,
      relativeSpeed: 1,
      available: true,
      simulated: false,
    },
  ];

  /**
   * Hand-built records K = (X, S, Z, E) in the knowledge-base schema (what D1 `kb_records` holds).
   * The sequential time of every task is 0.02/h ms; parallel strategies (8 units, L4) store the
   * *makespan* `sequential / speedup` as `E.timeMs`, exactly as the adaptive loop does.
   */
  const makeRecords = (n: number, parallel: boolean, method = "FDM") =>
    Array.from({ length: n }, (_, i) => {
      const h = 0.002 * 2 ** (i % 5);
      const par = parallel && i % 2 === 1;
      const sequential = 0.02 / h;
      return {
        id: `kb-test-${method}-${i}`,
        problem: "P3",
        createdAt: 1_700_000_000_000 + i,
        // As the adaptive loop stores it: N of the reference mesh, not of the strategy's step h.
        features: { N: 4096, G: 0.1, H: 0.3, nu: 0, R: 8, dimension: 1, accuracyTarget: 1e-3 },
        complexity: 0.2,
        strategy: {
          method,
          params: { h, tau: 1e-3, epsilon: 1e-3, r: 1 },
          level: par ? "L4" : "L3",
          resources: edge(par ? 8 : 1),
          source: "heuristic",
        },
        result: { scalars: { nodes: 1 / h, nodeSteps: 1000 / h } },
        efficiency: {
          timeMs: par ? sequential / speedup(8, 16) : sequential,
          utilization: { "edge-cpu": 0.5 },
          memoryMB: 1,
          error: 5 * h * h,
          converged: true,
          criteria: { error: true, time: true, memory: true },
          admissible: true,
        },
      };
    });

  const kbTrain = (records: unknown[], source: string) => {
    writeFileSync(file("kb.json"), JSON.stringify({ records }));
    const dir = mkdtempSync(path.join(tmpdir(), "ams-kb-"));
    const r = amsJson([
      "train",
      "predictor",
      "--profile",
      "smoke",
      "--source",
      source,
      "--kb-file",
      file("kb.json"),
      "--out",
      dir,
      "--dump-dataset",
      file("kb-dataset.json"),
    ]);
    return { r, model: JSON.parse(readFileSync(path.join(dir, "predictor.json"), "utf8")) as Json };
  };

  it("builds predictor samples from the records and trains a valid model on them", () => {
    const records = makeRecords(48, false);
    const { r, model } = kbTrain(records, "kb");
    expect(r.samples).toBe(records.length);
    expectValidModel(model, "mlp-predictor");
    expect(model.training.source).toBe("kb");
  });

  it("converts parallel makespans back to the sequential convention (no double speed-up reduction)", () => {
    // Same inputs, 1-unit and 8-unit strategies: only consistent sequential labels can be fitted.
    const { model } = kbTrain(makeRecords(160, true), "kb");
    expect(model.training.metrics.testR2_timeMs).toBeGreaterThan(0.9);
    expect(model.training.metrics.testR2_nodes).toBeGreaterThan(0.9);
  });

  it("recomputes N for the strategy's mesh step (same log10N as the synthetic samples and inference)", () => {
    const records = makeRecords(30, false);
    kbTrain(records, "kb");
    const d = readDataset("kb-dataset.json");
    expect(d.n).toBe(records.length);
    records.forEach((r, i) => {
      const expected = Math.log10(Math.floor(1 / r.strategy.params.h + 1e-9) + 1); // N of the mesh with step h
      expect(d.x.log10N?.[i]).toBeCloseTo(expected, 4);
      expect(d.x.log10h?.[i]).toBeCloseTo(Math.log10(r.strategy.params.h), 4);
    });
    // Not the stored reference-mesh N (4096) for every row.
    expect(new Set(d.x.log10N).size).toBeGreaterThan(3);
  });

  it("skips simulated records (demo solver / virtual cluster)", () => {
    const records = makeRecords(40, false);
    const simulated = makeRecords(10, false).map((r) => ({
      ...r,
      id: `${r.id}-sim`,
      result: { ...r.result, simulated: true },
    }));
    expect(kbTrain([...records, ...simulated], "kb").r.samples).toBe(40);
  });

  it("skips records of methods the predictor does not cover", () => {
    const mixed = [...makeRecords(40, false), ...makeRecords(10, false, "TMM")];
    expect(kbTrain(mixed, "kb").r.samples).toBe(40);
  });

  it("source=both adds the records to the synthetic solver-run samples; source=kb without records fails cleanly", () => {
    const records = makeRecords(48, false);
    const { r } = kbTrain(records, "both");
    expect(r.samples).toBeGreaterThan(records.length + 300);
    // Replay traces stay aligned with the rows: one per solver-run sample, `null` for the KB rows.
    const dumped = readJson("kb-dataset.json");
    const runs = dumped.meta.diagnostics.runs as unknown[];
    expect(runs.length).toBe(dumped.n);
    expect(runs.filter((t) => t === null).length).toBe(records.length);
    expect(runs.slice(0, dumped.n - records.length).every((t) => t !== null)).toBe(true);
    const none = ams(["train", "predictor", "--profile", "smoke", "--source", "kb", "--out", out]);
    expect(none.code).not.toBe(0);
    expect(none.stderr).toMatch(/no training samples/);
  });
});

describe("scheduler cost samples", () => {
  it("run the solver with the same time step the cost estimate assumes", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ams-coststeps-"));
    amsJson([
      "train",
      "cost",
      "--profile",
      "smoke",
      "--seed",
      "2",
      "--out",
      dir,
      "--dump-dataset",
      file("cost-dataset-steps.json"),
    ]);
    const j = readJson("cost-dataset-steps.json");
    const { runSteps, estimateSteps } = j.meta.diagnostics as {
      runSteps: number[];
      estimateSteps: number[];
    };
    expect(runSteps.length).toBe(j.n);
    expect(estimateSteps.length).toBe(j.n);
    runSteps.forEach((run, i) => {
      const est = estimateSteps[i] as number;
      expect(Math.abs(run - est)).toBeLessThanOrEqual(Math.max(1, 0.02 * est));
    });
  });

  it("estimate the cost over the sampled subdomain: equal-node subdomains of different extent give the same ratio", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ams-costds-"));
    amsJson([
      "train",
      "cost",
      "--profile",
      "smoke",
      "--out",
      dir,
      "--dump-dataset",
      file("cost-dataset.json"),
    ]);
    const d = readDataset("cost-dataset.json");
    const y = d.y.workOverEstimate as number[];
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const adaptive = d.x.isAdaptive as number[];
    const extentCol = d.x.log10Extent as number[];
    // Non-adaptive P3 sub-domain runs of a given length (extent 1 also contains P2 runs, so it is not used).
    const group = (extent: number) =>
      y.filter(
        (_, i) =>
          adaptive[i] === 0 && Math.abs((extentCol[i] as number) - Math.log10(extent)) < 1e-3,
      );
    const half = group(1 / 2);
    const sixteenth = group(1 / 16);
    expect(half.length).toBeGreaterThan(5);
    expect(sixteenth.length).toBeGreaterThan(5);
    // Before the fix the 1/16-length runs were divided by a 16× too large estimate (a systematic
    // ≈ log10(16/2) ≈ 0.9-decade lower ratio than the 1/2-length runs).
    expect(Math.abs(mean(half) - mean(sixteenth))).toBeLessThan(0.4);
  });
});

describe("learned models in the adaptive loop and the P3 subtask solver", () => {
  const p3Subtask = tmpJson({
    // The training geometry: 256 base cells, 3 refinement levels.
    spec: { problem: "P3", params: { referenceNodes: 1024, coarseNodes: 256, steps: 200 } },
    method: "AdaptiveFDM",
    params: { h: 1 / 256 },
    subtask: {
      id: "S-0",
      subdomain: [[0, 1]],
      method: "AdaptiveFDM",
      params: { h: 1 / 256 },
      cost: 1,
    },
  });

  it("ams subtask --policy steers the P3 adaptive mesh with the PPO policy (default: the heuristic)", () => {
    const heuristic = amsJson(["subtask", p3Subtask]);
    expect(heuristic.meta.grid.controller).toBe("heuristic");
    const policy = amsJson(["subtask", p3Subtask, "--policy", file("policy.json")]);
    expect(policy.meta.grid.controller).toBe("ppo:ppo-smoke");
    // Same numerical task, valid result, adaptive mesh.
    expect(policy.scalars.error).toBeGreaterThan(0);
    expect(policy.scalars.error).toBeLessThan(5 * heuristic.scalars.error);
    expect(policy.scalars.meshHMin).toBeLessThan(policy.scalars.meshHMax);
    // Outside the trained mesh geometry (32 base cells instead of 256) the policy defers to the heuristic.
    const coarseBase = tmpJson({
      spec: { problem: "P3", params: { referenceNodes: 512, coarseNodes: 64, steps: 100 } },
      method: "AdaptiveFDM",
      params: { h: 1 / 32 },
      subtask: {
        id: "S-0",
        subdomain: [[0, 1]],
        method: "AdaptiveFDM",
        params: { h: 1 / 32 },
        cost: 1,
      },
    });
    const ref = amsJson(["subtask", coarseBase]);
    const guarded = amsJson(["subtask", coarseBase, "--policy", file("policy.json")]);
    expect(guarded.scalars.error).toBeCloseTo(ref.scalars.error, 12);
    expect(guarded.scalars.nodes).toBe(ref.scalars.nodes);
    // A corrupted policy degrades to the heuristic controller instead of failing.
    writeFileSync(file("bad-policy2.json"), "{");
    const fallback = amsJson(["subtask", p3Subtask, "--policy", file("bad-policy2.json")]);
    expect(fallback.meta.grid.controller).toMatch(/^heuristic/);
    expect(fallback.scalars.error).toBeCloseTo(heuristic.scalars.error, 12);
  });

  it("ams run records which models drove every iteration; bad models fall back with a warning", () => {
    const spec = tmpJson({
      problem: "P3",
      tolerance: 0.1,
      params: { referenceNodes: 512, coarseNodes: 64, steps: 100 },
    });
    const withModels = ams([
      "run",
      spec,
      "--max-iterations",
      "3",
      "--predictor",
      file("predictor.json"),
      "--cost-model",
      file("cost.json"),
      "--policy",
      file("policy.json"),
    ]);
    const j = JSON.parse(withModels.stdout);
    expect(j.models.predictor).toMatch(/^mlp-predictor@predictor-smoke/);
    expect(j.models.costModel).toMatch(/^ml-cost:cost-smoke/);
    expect(j.models.controller).toBe("ppo:ppo-smoke");
    expect(j.trace.length).toBeGreaterThan(0);
    // A row credits the policy only when it steered an AdaptiveFDM mesh; this base-tier task
    // (C < C₁) has no adaptive rows, so every row records the heuristic controller.
    for (const row of j.trace) {
      expect(row.models).toEqual({ ...j.models, controller: "heuristic" });
      expect(row.methodMix.AdaptiveFDM).toBeUndefined();
    }
    expect(j.trace.some((r: Json) => r.error !== null)).toBe(true);

    const plain = JSON.parse(ams(["run", spec, "--max-iterations", "2"]).stdout);
    expect(plain.models).toEqual({
      predictor: "heuristic",
      costModel: "heuristic",
      controller: "heuristic",
    });

    writeFileSync(file("garbage-predictor.json"), "nope");
    const bad = JSON.parse(
      ams(["run", spec, "--max-iterations", "2", "--predictor", file("garbage-predictor.json")])
        .stdout,
    );
    expect(bad.models.predictor).toBe("heuristic");
    expect(bad.warnings.length).toBeGreaterThan(0);
  });

  it("ams run credits the policy on the rows whose AdaptiveFDM subtasks it steered, and only there", () => {
    // Adaptive / intelligent tiers (C ≥ C₁): iteration 0 is the classic baseline probe, the
    // following ones refine with AdaptiveFDM — alone, or beside FEM subdomains.
    for (const featureOverrides of [
      { nu: 0.5, H: 0.5, coupling: 0.5 },
      { nu: 0.9, H: 0.9, coupling: 0.9 },
    ]) {
      const spec = tmpJson({
        problem: "P3",
        tolerance: 0.01,
        params: { referenceNodes: 512, coarseNodes: 64, steps: 100 },
        featureOverrides,
      });
      const j = JSON.parse(
        ams(["run", spec, "--max-iterations", "3", "--policy", file("policy.json")]).stdout,
      );
      expect(j.models.controller).toBe("ppo:ppo-smoke");
      const ok = j.trace.filter((r: Json) => r.status === "ok");
      const steered = ok.filter((r: Json) => (r.methodMix.AdaptiveFDM ?? 0) > 0);
      expect(steered.length).toBeGreaterThan(0);
      expect(steered.length).toBeLessThan(ok.length);
      for (const row of ok) {
        const usedPolicy = (row.methodMix.AdaptiveFDM ?? 0) > 0;
        expect(row.models.controller).toBe(usedPolicy ? "ppo:ppo-smoke" : "heuristic");
      }
    }
  });
});

describe("ams predict", () => {
  const spec = ["predict", "--fixture", "layered-heat"];

  it("returns finite, positive ML forecasts (trained and bundled models)", () => {
    for (const model of [["--model", file("predictor.json")], []]) {
      const r = amsJson([
        ...spec,
        "--strategy",
        '{"method":"AdaptiveFDM","hMin":0.0005,"hMax":0.004}',
        ...model,
      ]);
      expect(r.forecast.source).toBe("ml");
      for (const k of ["timeMs", "error", "memoryMB", "nodes"]) {
        expect(Number.isFinite(r.forecast[k])).toBe(true);
        expect(r.forecast[k]).toBeGreaterThan(0);
      }
      expect(r.warnings).toEqual([]);
    }
  });

  it("one strategy convention: explicit and derived h / τ give identical forecasts", () => {
    const run = (strategy: unknown) =>
      amsJson([...spec, "--strategy", JSON.stringify(strategy), "--model", file("predictor.json")]);
    // Adaptive request with only hMin/hMax: nominal step = hMax, τ = τ(hMax).
    const derived = run({ method: "AdaptiveFDM", hMin: 0.0005, hMax: 0.004 });
    expect(derived.strategy.params.h).toBe(0.004);
    expect(derived.strategy.params.tau).toBeGreaterThan(0);
    const explicit = run({
      method: "AdaptiveFDM",
      hMin: 0.0005,
      hMax: 0.004,
      h: derived.strategy.params.h,
      tau: derived.strategy.params.tau,
    });
    expect(explicit.forecast).toEqual(derived.forecast);
    expect(explicit.features).toEqual(derived.features);
    // hMult form vs the h it resolves to.
    const byMult = run({ method: "FDM", hMult: 8 });
    const byStep = run({
      method: "FDM",
      h: byMult.strategy.params.h,
      tau: byMult.strategy.params.tau,
    });
    expect(byStep.forecast).toEqual(byMult.forecast);
    // N is that of the nominal mesh step, so a coarser nominal step has fewer nodes in X.
    expect(derived.features.N).toBeLessThan(byMult.features.N);
    // Invalid requests are reported, not guessed.
    expect(ams([...spec, "--strategy", '{"h":-1}']).code).toBe(1);
    expect(ams([...spec, "--strategy", '{"bogus":1}']).code).toBe(1);
  });

  it("predicts more nodes and time for a finer uniform mesh, and a smaller error", () => {
    const f = (hMult: number) =>
      amsJson([
        ...spec,
        "--strategy",
        JSON.stringify({ method: "FDM", hMult }),
        "--model",
        file("predictor.json"),
      ]).forecast;
    const coarse = f(32);
    const fine = f(2);
    expect(fine.nodes).toBeGreaterThan(coarse.nodes);
    expect(fine.timeMs).toBeGreaterThan(coarse.timeMs);
    expect(fine.error).toBeLessThan(coarse.error);
  });

  it("falls back to the heuristic (with a warning, exit 0) for corrupted or missing models", () => {
    writeFileSync(file("garbage.json"), '{"format":"ams-model","version":1,"kind":"mlp-predictor"');
    writeFileSync(
      file("badweights.json"),
      JSON.stringify({
        ...readJson("predictor.json"),
        networks: { main: { ...readJson("predictor.json").networks.main, weights: "AAAA" } },
      }),
    );
    for (const model of [
      file("garbage.json"),
      file("badweights.json"),
      file("does-not-exist.json"),
    ]) {
      const r = ams([...spec, "--model", model]);
      expect(r.code).toBe(0);
      const j = JSON.parse(r.stdout);
      expect(j.forecast.source).toBe("heuristic");
      expect(j.warnings.length).toBeGreaterThan(0);
      expect(Number.isFinite(j.forecast.timeMs)).toBe(true);
    }
  });

  it("uses the heuristic for methods the model was not trained on (TMM)", () => {
    const r = amsJson([
      "predict",
      "--fixture",
      "multilayer-optics",
      "--strategy",
      '{"method":"TMM"}',
    ]);
    expect(r.forecast.source).toBe("heuristic");
  });
});

describe("PPO policy on P3 profiles A–D (ams experiment t4.3 --controller rl)", () => {
  let result: Json;
  beforeAll(() => {
    result = amsJson([
      "experiment",
      "t4.3",
      "--controller",
      "rl",
      "--model",
      file("policy.json"),
      "--repeat",
      "1",
    ]);
  }, BUDGET_MS);

  const rows = (variant: string): Json[] =>
    result.tables[0].rows.filter((r: Json) => r.variant === variant);

  it("has reference, coarse, adaptive-heuristic and adaptive-RL rows for every profile", () => {
    for (const v of ["reference", "coarse", "adaptive", "adaptive-rl"]) {
      expect(rows(v).map((r) => r.profile)).toEqual(["A", "B", "C", "D"]);
    }
    expect(result.extras.controller.active).toBe(true);
    expect(result.summary.meanReward.rl).toBeGreaterThan(result.summary.meanReward.coarse);
  });

  it("gives a lower L2 error than the coarse uniform mesh and fewer nodes/node-steps than the reference", () => {
    for (const p of ["A", "B", "C", "D"]) {
      const rl = rows("adaptive-rl").find((r) => r.profile === p) as Json;
      const coarse = rows("coarse").find((r) => r.profile === p) as Json;
      const ref = rows("reference").find((r) => r.profile === p) as Json;
      expect(rl.l2Percent).toBeLessThan(coarse.l2Percent);
      expect(rl.Nx).toBeLessThan(ref.Nx);
      expect(rl.costRatio).toBeGreaterThan(1);
      expect(rl.meanReward).toBeGreaterThan(coarse.meanReward);
    }
  });

  it("is reported against the heuristic: the smoke policy is not required to beat it", () => {
    // Honest comparison: the policy must stay in the heuristic's league (same order of error and
    // cost); whether it is better is a result to read in the table, not an assertion.
    const s = result.summary;
    expect(s.l2PercentMean.rl).toBeLessThan(5 * s.l2PercentMean.heuristic);
    expect(s.costRatioMean.rl).toBeGreaterThan(0.7 * s.costRatioMean.heuristic);
  });

  it(
    "falls back to the heuristic controller for a corrupted or missing policy",
    () => {
      writeFileSync(file("bad-policy.json"), "not json at all");
      for (const model of [file("bad-policy.json"), file("missing-policy.json")]) {
        const r = amsJson([
          "experiment",
          "t4.3",
          "--controller",
          "rl",
          "--model",
          model,
          "--repeat",
          "1",
        ]);
        expect(r.extras.controller.active).toBe(false);
        expect(String(r.extras.controller.warning)).toMatch(/fallback/);
        const rl = r.tables[0].rows.filter((x: Json) => x.variant === "adaptive-rl");
        const heuristic = r.tables[0].rows.filter((x: Json) => x.variant === "adaptive");
        expect(rl.map((x: Json) => x.l2Percent)).toEqual(heuristic.map((x: Json) => x.l2Percent));
      }
    },
    BUDGET_MS,
  );
});

describe("learned scheduler cost model (ams scaling … --cost-model)", () => {
  const speedups = (j: Json, p: number): Record<string, number> =>
    Object.fromEntries(
      j.rows.filter((r: Json) => r.p === p).map((r: Json) => [r.mode, r.speedup as number]),
    ) as Record<string, number>;

  for (const scenario of ["hotspots", "multilayer", "multiphysics"]) {
    it(`${scenario}: dynamic-ml with the ML cost model is ≥ dynamic at p=16 (simulated)`, () => {
      for (const model of ["ml", file("cost.json")]) {
        const j = amsJson(["scaling", scenario, "--p", "16", "--cost-model", model]);
        expect(j.simulated).toBe(true);
        expect(j.costModel.active).toBe(true);
        const s = speedups(j, 16);
        expect(s["dynamic-ml"] as number).toBeGreaterThanOrEqual(s.dynamic as number);
        expect(s.dynamic as number).toBeGreaterThanOrEqual(s.static as number);
      }
    });
  }

  it("accepts --mode and reports the cost model; corrupted / missing models fall back to the heuristic", () => {
    const base = amsJson(["scaling", "hotspots", "--p", "16", "--mode", "dynamic-ml"]);
    expect(base.costModel.source).toBe("heuristic");
    writeFileSync(file("bad-cost.json"), "{");
    for (const model of [file("bad-cost.json"), file("missing-cost.json")]) {
      const j = amsJson([
        "scaling",
        "hotspots",
        "--p",
        "16",
        "--mode",
        "dynamic-ml",
        "--cost-model",
        model,
      ]);
      expect(j.costModel.active).toBe(false);
      expect(String(j.costModel.warning)).toMatch(/fallback/);
      expect(speedups(j, 16)["dynamic-ml"] as number).toBe(
        speedups(base, 16)["dynamic-ml"] as number,
      );
    }
  });
});

describe("ams experiment depth-sweep", () => {
  it("prints the sweep table from a trained report and from the bundled one", () => {
    for (const args of [["--model", file("depth-sweep.json")], []]) {
      const r = amsJson(["experiment", "depth-sweep", ...args]);
      const rows = r.tables[0].rows;
      expect(rows.map((x: Json) => x.hiddenLayers)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(rows.filter((x: Json) => x.best).length).toBe(1);
      expect(rows[0].reportedInThesis.note).toMatch(/5–6/);
      expect(Number.isFinite(rows[0].trainMacs)).toBe(true);
    }
  });
});
